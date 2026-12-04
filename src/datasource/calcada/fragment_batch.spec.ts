import { describe, expect, it, vi } from "vitest";
import {
  FRAGMENT_BATCH_MAX_CONCURRENT,
  FRAGMENT_BATCH_MAX_PIECES,
  FRAGMENT_BATCH_MIN_SPLIT,
  FRAGMENT_BATCH_MAX_ATTEMPTS,
  FragmentBatchReader,
  FragmentRecordParser,
} from "#src/datasource/calcada/fragment_batch.js";
import { FragmentSpatialIndex } from "#src/datasource/calcada/fragment_spatial.js";
import { HttpError } from "#src/util/http_request.js";

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 1));
}

function encodeRecord(
  status: number,
  draco: Uint8Array,
  manifest: Uint8Array,
): Uint8Array {
  const dracoLength = status === 0 ? draco.length : 0;
  const manifestLength = status === 0 ? manifest.length : 0;
  const out = new Uint8Array(12 + dracoLength + manifestLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, status, true);
  view.setUint32(4, dracoLength, true);
  view.setUint32(8, manifestLength, true);
  if (status === 0) {
    out.set(draco, 12);
    out.set(manifest, 12 + dracoLength);
  }
  return out;
}

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

describe("FragmentRecordParser", () => {
  it("reassembles records across arbitrary chunk splits", () => {
    const draco1 = new Uint8Array([1, 2, 3]);
    const manifest1 = new Uint8Array([4, 5]);
    const draco2 = new Uint8Array([6]);
    const manifest2 = new Uint8Array([7, 8, 9, 10]);
    const bytes = new Uint8Array([
      ...encodeRecord(0, draco1, manifest1),
      ...encodeRecord(0, draco2, manifest2),
    ]);
    const parser = new FragmentRecordParser();
    const records = [];
    for (let i = 0; i < bytes.length; i++) {
      records.push(...parser.push(bytes.subarray(i, i + 1)));
    }
    expect(records).toHaveLength(2);
    expect(records[0].status).toBe(0);
    expect(records[0].dracoLength).toBe(3);
    expect(records[0].manifestLength).toBe(2);
    expect([...records[0].payload]).toEqual([1, 2, 3, 4, 5]);
    expect(records[1].status).toBe(0);
    expect(records[1].dracoLength).toBe(1);
    expect(records[1].manifestLength).toBe(4);
    expect([...records[1].payload]).toEqual([6, 7, 8, 9, 10]);
  });
});

describe("FragmentBatchReader", () => {
  it("batches two read() calls into one fetch and resolves each with the right split", async () => {
    const calls: string[][] = [];
    const fetchBatch = vi.fn(async (pieceIds: string[]) => {
      calls.push(pieceIds);
      const body = new Uint8Array([
        ...encodeRecord(0, new Uint8Array([1, 2]), new Uint8Array([3])),
        ...encodeRecord(0, new Uint8Array([4]), new Uint8Array([5, 6])),
      ]);
      return new Response(streamOf([body]), { status: 200 });
    });
    const reader = new FragmentBatchReader(fetchBatch);
    const signal = new AbortController().signal;
    const [a, b] = await Promise.all([
      reader.read("piece-a", signal),
      reader.read("piece-b", signal),
    ]);
    expect(calls).toEqual([["piece-a", "piece-b"]]);
    expect([...a!.draco]).toEqual([1, 2]);
    expect([...a!.manifest]).toEqual([3]);
    expect([...b!.draco]).toEqual([4]);
    expect([...b!.manifest]).toEqual([5, 6]);
  });

  it("returns separate buffer copies for draco and manifest", async () => {
    const fetchBatch = vi.fn(async () => {
      const body = encodeRecord(
        0,
        new Uint8Array([1, 2]),
        new Uint8Array([3, 4]),
      );
      return new Response(streamOf([body]), { status: 200 });
    });
    const reader = new FragmentBatchReader(fetchBatch);
    const signal = new AbortController().signal;
    const { draco, manifest } = (await reader.read("piece-a", signal))!;
    expect(draco.buffer).not.toBe(manifest.buffer);
  });

  it("resolves a status=1 record to undefined and warns once per POST", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchBatch = vi.fn(async () => {
      const body = new Uint8Array([
        ...encodeRecord(1, new Uint8Array(), new Uint8Array()),
        ...encodeRecord(1, new Uint8Array(), new Uint8Array()),
        ...encodeRecord(0, new Uint8Array([9]), new Uint8Array([])),
      ]);
      return new Response(streamOf([body]), { status: 200 });
    });
    const reader = new FragmentBatchReader(fetchBatch);
    const signal = new AbortController().signal;
    const [missing1, missing2, ok] = await Promise.all([
      reader.read("piece-missing-1", signal),
      reader.read("piece-missing-2", signal),
      reader.read("piece-ok", signal),
    ]);
    expect(missing1).toBeUndefined();
    expect(missing2).toBeUndefined();
    expect([...ok!.draco]).toEqual([9]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/2 of 3/);
    warn.mockRestore();
  });

  it("retries a failed POST", async () => {
    let call = 0;
    const fetchBatch = vi.fn(async () => {
      call++;
      if (call === 1) throw new Error("network blip");
      const body = encodeRecord(0, new Uint8Array([1]), new Uint8Array([2]));
      return new Response(streamOf([body]), { status: 200 });
    });
    const reader = new FragmentBatchReader(fetchBatch, undefined, 1);
    const result = await reader.read("piece-a", new AbortController().signal);
    expect([...result!.draco]).toEqual([1]);
    expect(fetchBatch).toHaveBeenCalledTimes(2);
  });

  it("rejects after FRAGMENT_BATCH_MAX_ATTEMPTS failed POSTs", async () => {
    const fetchBatch = vi.fn(async () => new Response(null, { status: 503 }));
    const reader = new FragmentBatchReader(fetchBatch, undefined, 1);
    await expect(
      reader.read("piece-a", new AbortController().signal),
    ).rejects.toThrow(/status 503/);
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_ATTEMPTS);
  });

  it.each([400, 403, 404, 405])(
    "rejects a %i response without retrying",
    async (status) => {
      const fetchBatch = vi.fn(async () => new Response(null, { status }));
      const reader = new FragmentBatchReader(fetchBatch, undefined, 1);
      await expect(
        reader.read("piece-a", new AbortController().signal),
      ).rejects.toThrow(new RegExp(`status ${status}`));
      expect(fetchBatch).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects an HttpError 404 thrown by the fetch without retrying", async () => {
    const fetchBatch = vi.fn(async () => {
      throw new HttpError("/fragments_batch", 404, "Not Found");
    });
    const reader = new FragmentBatchReader(fetchBatch, undefined, 1);
    await expect(
      reader.read("piece-a", new AbortController().signal),
    ).rejects.toBeInstanceOf(HttpError);
    expect(fetchBatch).toHaveBeenCalledTimes(1);
  });

  it.each([408, 429, 500])("retries a %i response", async (status) => {
    const fetchBatch = vi.fn(async () => new Response(null, { status }));
    const reader = new FragmentBatchReader(fetchBatch, undefined, 1);
    await expect(
      reader.read("piece-a", new AbortController().signal),
    ).rejects.toThrow(new RegExp(`status ${status}`));
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_ATTEMPTS);
  });

  it("retries an HttpError 503 thrown by the fetch", async () => {
    const fetchBatch = vi.fn(async () => {
      throw new HttpError("/fragments_batch", 503, "Service Unavailable");
    });
    const reader = new FragmentBatchReader(fetchBatch, undefined, 1);
    await expect(
      reader.read("piece-a", new AbortController().signal),
    ).rejects.toBeInstanceOf(HttpError);
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_ATTEMPTS);
  });

  it("re-requests only the pieces a broken stream had not delivered", async () => {
    const fetchBatch = vi.fn(async (pieceIds: string[]) => {
      const body = encodeRecord(
        0,
        new Uint8Array([pieceIds.length]),
        new Uint8Array([]),
      );
      return new Response(streamOf([body]), { status: 200 });
    });
    const reader = new FragmentBatchReader(fetchBatch, undefined, 1);
    const signal = new AbortController().signal;
    const [a, b] = await Promise.all([
      reader.read("piece-a", signal),
      reader.read("piece-b", signal),
    ]);
    expect([...a!.draco]).toEqual([2]);
    expect([...b!.draco]).toEqual([1]);
    expect(fetchBatch.mock.calls.map((c) => c[0])).toEqual([
      ["piece-a", "piece-b"],
      ["piece-b"],
    ]);
  });

  it("never enqueues a read called with a pre-aborted signal", async () => {
    const fetchBatch = vi.fn(
      async () => new Response(streamOf([]), { status: 200 }),
    );
    const reader = new FragmentBatchReader(fetchBatch);
    const controller = new AbortController();
    controller.abort();
    await expect(reader.read("piece-a", controller.signal)).rejects.toThrow();
    expect(reader.pendingCount()).toBe(0);
    await tick();
    expect(fetchBatch).not.toHaveBeenCalled();
  });

  it("excludes an entry aborted before flush from the POST", async () => {
    const fetchBatch = vi.fn(async () => {
      const body = encodeRecord(0, new Uint8Array([1]), new Uint8Array([]));
      return new Response(streamOf([body]), { status: 200 });
    });
    const reader = new FragmentBatchReader(fetchBatch);
    const okSignal = new AbortController().signal;
    const abortController = new AbortController();
    const doomed = reader.read("piece-doomed", abortController.signal);
    const kept = reader.read("piece-kept", okSignal);
    abortController.abort();
    await expect(doomed).rejects.toThrow();
    await kept;
    expect(fetchBatch).toHaveBeenCalledWith(["piece-kept"], expect.anything());
  });

  const answeringFetch = () =>
    vi.fn(async (pieceIds: string[]) => {
      const parts = pieceIds.map(() =>
        encodeRecord(0, new Uint8Array([1]), new Uint8Array([])),
      );
      const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let offset = 0;
      for (const p of parts) {
        body.set(p, offset);
        offset += p.length;
      }
      return new Response(streamOf([body]), { status: 200 });
    });

  it("deals pooled entries round-robin across every free slot", async () => {
    const fetchBatch = answeringFetch();
    const reader = new FragmentBatchReader(fetchBatch);
    const signal = new AbortController().signal;
    const total = FRAGMENT_BATCH_MIN_SPLIT * FRAGMENT_BATCH_MAX_CONCURRENT + 1;
    const promises = [];
    for (let i = 0; i < total; i++) {
      promises.push(reader.read(`piece-${i}`, signal));
    }
    await Promise.all(promises);
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_CONCURRENT);
    const posts = fetchBatch.mock.calls.map((call) => call[0]);
    expect(posts[0].slice(0, 2)).toEqual([
      "piece-0",
      `piece-${FRAGMENT_BATCH_MAX_CONCURRENT}`,
    ]);
    expect(posts[1][0]).toBe("piece-1");
    expect(posts.map((post) => post.length).reduce((a, b) => a + b)).toBe(
      total,
    );
  });

  it("splits a small pool into fewer POSTs of at least FRAGMENT_BATCH_MIN_SPLIT entries", async () => {
    const fetchBatch = answeringFetch();
    const reader = new FragmentBatchReader(fetchBatch);
    const signal = new AbortController().signal;
    const total = FRAGMENT_BATCH_MIN_SPLIT + 1;
    const promises = [];
    for (let i = 0; i < total; i++) {
      promises.push(reader.read(`piece-${i}`, signal));
    }
    await Promise.all(promises);
    expect(fetchBatch).toHaveBeenCalledTimes(2);
  });

  it("caps each POST at FRAGMENT_BATCH_MAX_PIECES and keeps the rest pooled", async () => {
    const fetchBatch = vi.fn(() => new Promise<Response>(() => {}));
    const reader = new FragmentBatchReader(fetchBatch);
    const total = FRAGMENT_BATCH_MAX_PIECES * FRAGMENT_BATCH_MAX_CONCURRENT + 1;
    for (let i = 0; i < total; i++) {
      reader.read(`piece-${i}`, new AbortController().signal).catch(() => {});
    }
    await tick();
    expect(
      fetchBatch.mock.calls.map(
        (call) => (call as unknown as [string[]])[0].length,
      ),
    ).toEqual(
      Array(FRAGMENT_BATCH_MAX_CONCURRENT).fill(FRAGMENT_BATCH_MAX_PIECES),
    );
  });

  it("merges entries from a later tick with earlier undispatched entries into one POST once a slot frees", async () => {
    const posts: string[][] = [];
    const held: ((response: Response) => void)[] = [];
    const fetchBatch = vi.fn((pieceIds: string[]) => {
      posts.push(pieceIds);
      return new Promise<Response>((resolve) => held.push(resolve));
    });
    const reader = new FragmentBatchReader(fetchBatch);
    const signal = new AbortController().signal;

    for (let i = 0; i < FRAGMENT_BATCH_MAX_CONCURRENT; i++) {
      reader.read(`saturate-${i}`, signal).catch(() => {});
      await tick();
    }
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_CONCURRENT);

    const a = reader.read("piece-a", signal);
    await tick();
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_CONCURRENT);

    const b1 = reader.read("piece-b1", signal);
    const b2 = reader.read("piece-b2", signal);
    await tick();
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_CONCURRENT);

    const freedBody = encodeRecord(0, new Uint8Array([9]), new Uint8Array([]));
    held[0](new Response(streamOf([freedBody]), { status: 200 }));
    await tick();

    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_CONCURRENT + 1);
    expect(posts[FRAGMENT_BATCH_MAX_CONCURRENT]).toEqual([
      "piece-a",
      "piece-b1",
      "piece-b2",
    ]);

    const mergedBody = new Uint8Array([
      ...encodeRecord(0, new Uint8Array([1]), new Uint8Array([])),
      ...encodeRecord(0, new Uint8Array([2]), new Uint8Array([])),
      ...encodeRecord(0, new Uint8Array([3]), new Uint8Array([])),
    ]);
    held[FRAGMENT_BATCH_MAX_CONCURRENT](
      new Response(streamOf([mergedBody]), { status: 200 }),
    );
    const [ra, rb1, rb2] = await Promise.all([a, b1, b2]);
    expect([...ra!.draco]).toEqual([1]);
    expect([...rb1!.draco]).toEqual([2]);
    expect([...rb2!.draco]).toEqual([3]);

    for (let i = 1; i < FRAGMENT_BATCH_MAX_CONCURRENT; i++) {
      held[i](new Response(streamOf([]), { status: 200 }));
    }
  });

  it("deals pieces in comparator order, nearest first in every POST", async () => {
    const fetchBatch = answeringFetch();
    const descending = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
    const reader = new FragmentBatchReader(fetchBatch, descending);
    const signal = new AbortController().signal;
    const total = FRAGMENT_BATCH_MIN_SPLIT * 2;
    const pieceId = (i: number) => `piece-${i.toString().padStart(4, "0")}`;
    const promises = [];
    for (let i = 0; i < total; i++) {
      promises.push(reader.read(pieceId(i), signal));
    }
    await Promise.all(promises);
    expect(fetchBatch).toHaveBeenCalledTimes(2);
    const sorted = Array.from({ length: total }, (_, i) =>
      pieceId(total - 1 - i),
    );
    expect(fetchBatch.mock.calls[0][0]).toEqual(
      sorted.filter((_, i) => i % 2 === 0),
    );
    expect(fetchBatch.mock.calls[1][0]).toEqual(
      sorted.filter((_, i) => i % 2 === 1),
    );
  });

  it("deals small pieces after every large piece in every POST, even when nearer", async () => {
    const fetchBatch = answeringFetch();
    const index = new FragmentSpatialIndex();
    const total = FRAGMENT_BATCH_MIN_SPLIT * 2;
    const pieceIds = Array.from({ length: total }, (_, i) => `piece-${i}:0`);
    index.setFromManifest(
      pieceIds,
      pieceIds.flatMap((_, i) => [i, 0, 0]),
      pieceIds.map(() => 1),
      pieceIds.map((_, i) => (i % 2 === 0 ? 10 : 1000)),
    );
    const reader = new FragmentBatchReader(fetchBatch, (a, b) =>
      index.compare(a, b),
    );
    const signal = new AbortController().signal;
    await Promise.all(pieceIds.map((id) => reader.read(id, signal)));
    expect(fetchBatch).toHaveBeenCalledTimes(2);
    for (const [post] of fetchBatch.mock.calls) {
      const rounds = post.map((id: string) => index.loadRound(id));
      expect(rounds).toEqual([...rounds].sort((a, b) => a - b));
      expect(rounds[0]).toBe(0);
      expect(rounds[rounds.length - 1]).toBe(1);
    }
    expect(fetchBatch.mock.calls[0][0].slice(0, 2)).toEqual([
      "piece-1:0",
      "piece-5:0",
    ]);
  });

  it("re-sorts pieces from an earlier pooled wave together with a newly enqueued wave at dispatch time", async () => {
    const posts: string[][] = [];
    const held: ((response: Response) => void)[] = [];
    const fetchBatch = vi.fn((pieceIds: string[]) => {
      posts.push(pieceIds);
      return new Promise<Response>((resolve) => held.push(resolve));
    });
    const descending = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
    const reader = new FragmentBatchReader(fetchBatch, descending);
    const signal = new AbortController().signal;

    for (let i = 0; i < FRAGMENT_BATCH_MAX_CONCURRENT; i++) {
      reader.read(`saturate-${i}`, signal).catch(() => {});
      await tick();
    }
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_CONCURRENT);

    reader.read("piece-b", signal).catch(() => {});
    reader.read("piece-y", signal).catch(() => {});
    await tick();
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_CONCURRENT);

    reader.read("piece-c", signal).catch(() => {});
    reader.read("piece-x", signal).catch(() => {});
    await tick();
    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_CONCURRENT);

    held[0](new Response(streamOf([]), { status: 200 }));
    await tick();

    expect(fetchBatch).toHaveBeenCalledTimes(FRAGMENT_BATCH_MAX_CONCURRENT + 1);
    expect(posts[FRAGMENT_BATCH_MAX_CONCURRENT]).toEqual([
      "piece-y",
      "piece-x",
      "piece-c",
      "piece-b",
    ]);

    for (let i = 1; i < FRAGMENT_BATCH_MAX_CONCURRENT; i++) {
      held[i](new Response(streamOf([]), { status: 200 }));
    }
  });

  it("preserves FIFO dispatch order across pooled waves when no sortPool comparator is given", async () => {
    const posts: string[][] = [];
    const held: ((response: Response) => void)[] = [];
    const fetchBatch = vi.fn((pieceIds: string[]) => {
      posts.push(pieceIds);
      return new Promise<Response>((resolve) => held.push(resolve));
    });
    const reader = new FragmentBatchReader(fetchBatch);
    const signal = new AbortController().signal;

    for (let i = 0; i < FRAGMENT_BATCH_MAX_CONCURRENT; i++) {
      reader.read(`saturate-${i}`, signal).catch(() => {});
      await tick();
    }

    reader.read("piece-m", signal).catch(() => {});
    reader.read("piece-z", signal).catch(() => {});
    await tick();

    reader.read("piece-a", signal).catch(() => {});
    reader.read("piece-k", signal).catch(() => {});
    await tick();

    held[0](new Response(streamOf([]), { status: 200 }));
    await tick();

    expect(posts[FRAGMENT_BATCH_MAX_CONCURRENT]).toEqual([
      "piece-m",
      "piece-z",
      "piece-a",
      "piece-k",
    ]);

    for (let i = 1; i < FRAGMENT_BATCH_MAX_CONCURRENT; i++) {
      held[i](new Response(streamOf([]), { status: 200 }));
    }
  });
});
