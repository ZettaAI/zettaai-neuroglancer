/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Piece -> root pairs (the LUT) on their way from the chunk worker to the page
 * while the view changes (TM-485). Both threads run their own code; the tests
 * choose when each message arrives.
 */

import { beforeEach, describe, expect, test } from "vitest";

import type {
  CalcadaMeshSource,
  CalcadaVolumeChunkSource,
} from "#src/datasource/calcada/backend.js";
import type { SharedDisjointUint64Sets } from "#src/shared_disjoint_sets.js";
import type { VolumeChunkSource } from "#src/sliceview/volume/frontend.js";
import { ChunkWorker } from "#tests/fixtures/chunk_worker.js";
import {
  HeldRequests,
  settleResponses,
} from "#tests/fixtures/held_requests.js";
import {
  calcadaInfo,
  calcadaUrl,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

const T1 = Date.UTC(2026, 9, 1);
const T2 = Date.UTC(2026, 10, 1);
const T3 = Date.UTC(2026, 10, 15);

const rootId = (id: bigint) => (2n << 56n) | id;
const A = rootId(1n);
const B = rootId(2n);
const C = rootId(3n);

type Pair = readonly [piece: bigint, root: bigint];

let worker: ChunkWorker;
let luts: HeldRequests;
let manifests: HeldRequests;

beforeEach(() => {
  luts = new HeldRequests(/lut_only=true/);
  manifests = new HeldRequests(/\/manifest\//);
});

const layers = segmentationLayersFixture({
  worker: () => (worker = new ChunkWorker()).pagePort,
  override: (url, init) => {
    const held = luts.hold(url, init) ?? manifests.hold(url, init);
    if (held !== undefined) return held;
    if (url.pathname.includes("/precomputed_rp/")) {
      return Promise.resolve(new Response(new ArrayBuffer(0)));
    }
    if (url.pathname.endsWith("/table/meshed/info")) {
      return Promise.resolve(
        Response.json({ ...calcadaInfo("meshed"), mesh: "mesh" }),
      );
    }
    return undefined;
  },
});

function lutTrailer(pairs: readonly Pair[]): ArrayBuffer {
  const trailer = new DataView(new ArrayBuffer(pairs.length * 16 + 4));
  pairs.forEach(([piece, root], i) => {
    trailer.setBigUint64(i * 16, piece, true);
    trailer.setBigUint64(i * 16 + 8, root, true);
  });
  trailer.setUint32(pairs.length * 16, pairs.length, true);
  return trailer.buffer;
}

let nextChunk = 0;

/** Starts the worker's download of a chunk; its LUT arrives when told. */
async function startDownload(source: VolumeChunkSource) {
  const workerSource = worker.counterpart<CalcadaVolumeChunkSource>(source);
  workerSource.chunkDecoder = async () => {};
  const chunk = workerSource.getChunk(Float32Array.of(nextChunk++ % 2, 0, 0));
  const downloaded = workerSource.download(
    chunk as any,
    new AbortController().signal,
  );
  const request = await luts.next();
  return async (...pairs: Pair[]) => {
    request.answerBytes(lutTrailer(pairs));
    await downloaded;
  };
}

function group(name: string) {
  return layers().layer(name).displayState.segmentationGroupState.value;
}

function pageLut(name: string) {
  return group(name).segmentEquivalences;
}

function workerLut(name: string) {
  return worker.counterpart<SharedDisjointUint64Sets>(pageLut(name));
}

function connection(name: string) {
  return layers().layer(name).graphConnection.value as any;
}

/** The layer's chunk source, also known to the worker. */
function sharedSource(name: string) {
  const source = layers().chunkSource(name);
  worker.deliverToWorker();
  return source;
}

/** Delivers everything waiting, in both directions. */
function deliverAll() {
  worker.deliverToWorker();
  worker.deliverToPage();
  worker.deliverToWorker();
}

function rootsInBothThreads(name: string, piece: bigint) {
  return [pageLut(name).get(piece), workerLut(name).get(piece)];
}

test("a layer's own pairs reach both threads", async () => {
  await layers().open([
    { name: "layer", source: calcadaUrl("graph"), timestamp: T1 },
  ]);
  const arrive = await startDownload(sharedSource("layer"));
  await arrive([5n, A], [6n, A]);
  deliverAll();
  expect(rootsInBothThreads("layer", 5n)).toEqual([A, A]);
  expect(rootsInBothThreads("layer", 6n)).toEqual([A, A]);
});

describe("pairs of an earlier view are dropped", () => {
  test.each([
    { path: "live -> T1", start: undefined, next: T1 },
    { path: "T1 -> T2", start: T1, next: T2 },
    { path: "T1 -> live", start: T1, next: undefined },
  ])("$path: linked by the worker before it knew", async ({ start, next }) => {
    await layers().open([
      { name: "layer", source: calcadaUrl("graph"), timestamp: start },
    ]);
    const old = await startDownload(sharedSource("layer"));
    layers().setTime("layer", next);
    await settleResponses();
    // The worker has not seen the change; the page has already cleared.
    await old([5n, A]);
    worker.deliverToPage();
    expect(pageLut("layer").has(5n)).toBe(false);

    const current = await startDownload(sharedSource("layer"));
    await current([5n, B]);
    deliverAll();
    expect(rootsInBothThreads("layer", 5n)).toEqual([B, B]);
    expect(rootsInBothThreads("layer", A)).toEqual([A, A]);
  });

  test("arriving in the worker at any point of the change", async () => {
    await layers().open([
      { name: "layer", source: calcadaUrl("graph"), timestamp: T1 },
    ]);
    // Something to clear, so that the page also sends its own clear.
    const first = await startDownload(sharedSource("layer"));
    await first([9n, C]);
    deliverAll();
    const source = sharedSource("layer");
    layers().setTime("layer", T2);
    await settleResponses();

    // One late answer after each message, the last one after all of them.
    const messages = worker.waitingForWorker;
    expect(messages).toBeGreaterThan(0);
    const late: bigint[] = [];
    for (let i = 0; i <= messages; ++i) {
      const arrive = await startDownload(source);
      const piece = 100n + BigInt(i);
      late.push(piece);
      await arrive([piece, A]);
      worker.deliverToWorker(1);
    }
    deliverAll();
    for (const piece of late) {
      expect(pageLut("layer").has(piece)).toBe(false);
      expect(workerLut("layer").has(piece)).toBe(false);
    }
  });

  test("a request that started only after the change", async () => {
    await layers().open([
      { name: "layer", source: calcadaUrl("graph"), timestamp: T1 },
    ]);
    const oldSource = sharedSource("layer");
    layers().setTime("layer", T2);
    await settleResponses();
    deliverAll();
    const queued = await startDownload(oldSource);
    await queued([5n, A]);
    deliverAll();
    expect(rootsInBothThreads("layer", 5n)).toEqual([5n, 5n]);
  });

  test("before and after the new pairs", async () => {
    await layers().open([
      { name: "layer", source: calcadaUrl("graph"), timestamp: T1 },
    ]);
    const oldSource = sharedSource("layer");
    const before = await startDownload(oldSource);
    const after = await startDownload(oldSource);
    layers().setTime("layer", T2);
    await settleResponses();
    const current = await startDownload(sharedSource("layer"));
    await before([5n, A]);
    await current([5n, B], [6n, B]);
    await after([5n, A], [7n, A]);
    deliverAll();
    expect(rootsInBothThreads("layer", 5n)).toEqual([B, B]);
    expect(rootsInBothThreads("layer", 6n)).toEqual([B, B]);
    expect(rootsInBothThreads("layer", 7n)).toEqual([7n, 7n]);
    expect(pageLut("layer").get(A)).toBe(A);
  });

  test.each([
    { path: "T1 -> T2 -> T1", start: T1, between: T2 },
    { path: "live -> T1 -> live", start: undefined, between: T1 },
  ])("$path: back at the same time", async ({ start, between }) => {
    await layers().open([
      { name: "layer", source: calcadaUrl("graph"), timestamp: start },
    ]);
    const old = await startDownload(sharedSource("layer"));
    layers().setTime("layer", between);
    await settleResponses();
    layers().setTime("layer", start);
    await settleResponses();
    const current = await startDownload(sharedSource("layer"));
    await old([5n, A]);
    await current([5n, B]);
    deliverAll();
    expect(rootsInBothThreads("layer", 5n)).toEqual([B, B]);
  });

  test("after a branch change", async () => {
    await layers().open([{ name: "layer", source: calcadaUrl("graph") }]);
    const old = await startDownload(sharedSource("layer"));
    connection("layer").graph.branchId.value = 7;
    await old([5n, A]);
    worker.deliverToPage();
    expect(pageLut("layer").has(5n)).toBe(false);
    const current = await startDownload(sharedSource("layer"));
    await current([5n, B]);
    deliverAll();
    expect(rootsInBothThreads("layer", 5n)).toEqual([B, B]);
  });
});

describe("the worker clears its LUT even when the page's is empty", () => {
  test("T1 -> T2 -> T3", async () => {
    await layers().open([
      { name: "layer", source: calcadaUrl("graph"), timestamp: T1 },
    ]);
    worker.deliverToWorker();
    layers().setTime("layer", T2);
    await settleResponses();
    const second = await startDownload(sharedSource("layer"));
    await second([5n, A]);
    // The page leaves T2 before the pair reaches it, with nothing to clear.
    layers().setTime("layer", T3);
    await settleResponses();
    worker.deliverToPage();
    const third = await startDownload(sharedSource("layer"));
    await third([5n, B]);
    deliverAll();
    expect(rootsInBothThreads("layer", 5n)).toEqual([B, B]);
    expect(rootsInBothThreads("layer", A)).toEqual([A, A]);
  });

  test("two refreshes in a row without a time change", async () => {
    await layers().open([{ name: "layer", source: calcadaUrl("graph") }]);
    connection("layer").refreshChunkSources();
    const first = await startDownload(sharedSource("layer"));
    await first([5n, A]);
    connection("layer").refreshChunkSources();
    worker.deliverToPage();
    const second = await startDownload(sharedSource("layer"));
    await second([5n, B]);
    deliverAll();
    expect(rootsInBothThreads("layer", 5n)).toEqual([B, B]);
  });
});

test("the page's own clear does not remove pairs of the new view", async () => {
  await layers().open([
    { name: "layer", source: calcadaUrl("graph"), timestamp: T1 },
  ]);
  const first = await startDownload(sharedSource("layer"));
  await first([5n, A]);
  deliverAll();
  layers().setTime("layer", T2);
  await settleResponses();
  const current = await startDownload(sharedSource("layer"));
  await current([5n, B]);
  deliverAll();
  expect(rootsInBothThreads("layer", 5n)).toEqual([B, B]);
});

test("groups with the same source, time and branch keep their own pairs", async () => {
  await layers().open([
    { name: "first", source: calcadaUrl("graph"), timestamp: T1 },
    { name: "second", source: calcadaUrl("graph"), timestamp: T1 },
  ]);
  const first = await startDownload(sharedSource("first"));
  const second = await startDownload(sharedSource("second"));
  await first([5n, A]);
  await second([5n, B]);
  deliverAll();
  expect(rootsInBothThreads("first", 5n)).toEqual([A, A]);
  expect(rootsInBothThreads("second", 5n)).toEqual([B, B]);
});

test("a live and a frozen layer side by side do not mix", async () => {
  await layers().open([
    { name: "live", source: calcadaUrl("graph") },
    { name: "frozen", source: calcadaUrl("graph"), timestamp: T1 },
  ]);
  const live = await startDownload(sharedSource("live"));
  const frozen = await startDownload(sharedSource("frozen"));
  await live([5n, B]);
  await frozen([5n, A]);
  deliverAll();
  expect(rootsInBothThreads("live", 5n)).toEqual([B, B]);
  expect(rootsInBothThreads("frozen", 5n)).toEqual([A, A]);
});

test("pairs for a layer removed meanwhile are dropped", async () => {
  await layers().open([{ name: "layer", source: calcadaUrl("graph") }]);
  const arrive = await startDownload(sharedSource("layer"));
  const lut = pageLut("layer");
  await arrive([5n, A]);
  layers().list.layerManager.clear();
  expect(() => worker.deliverToPage()).not.toThrow();
  expect(lut.has(5n)).toBe(false);
});

describe("pairs sent before an edit of the same view", () => {
  test.each([{ view: "live" }, { view: "live -> T1 -> live" }])(
    "$view: do not join what a split separated",
    async ({ view }) => {
      await layers().open([{ name: "layer", source: calcadaUrl("graph") }]);
      worker.deliverToWorker();
      if (view !== "live") {
        layers().setTime("layer", T1);
        layers().setTime("layer", undefined);
        await settleResponses();
      }
      const arrive = await startDownload(sharedSource("layer"));
      await arrive([5n, A], [6n, A], [7n, C]);
      // The page applies the split before those pairs arrive.
      pageLut("layer").applyEquivalenceDelta(
        [
          { root: B, pieces: [5n] },
          { root: C, pieces: [6n] },
        ],
        [A],
      );
      worker.deliverToPage();
      expect(pageLut("layer").get(5n)).toBe(B);
      expect(pageLut("layer").get(6n)).toBe(C);
      expect(pageLut("layer").get(7n)).toBe(C);
    },
  );
});

describe("a manifest's pairs", () => {
  async function startManifest(name: string) {
    worker.deliverToWorker();
    const meshSource = worker.counterpart<CalcadaMeshSource>(
      connection(name).getMeshSource(),
    );
    const downloaded = meshSource.download(
      { objectId: A } as any,
      new AbortController().signal,
    );
    const request = await manifests.next();
    return async (...pieces: bigint[]) => {
      request.answer({ fragments: pieces.map((piece) => `${piece}:0`) });
      await downloaded;
    };
  }

  test("link a live layer's pieces", async () => {
    await layers().open([{ name: "layer", source: calcadaUrl("meshed") }]);
    const arrive = await startManifest("layer");
    await arrive(5n);
    deliverAll();
    expect(rootsInBothThreads("layer", 5n)).toEqual([A, A]);
  });

  test("never link a frozen layer's pieces", async () => {
    await layers().open([
      { name: "live", source: calcadaUrl("meshed") },
      { name: "frozen", source: calcadaUrl("meshed"), timestamp: T1 },
    ]);
    const arrive = await startManifest("live");
    await arrive(5n);
    deliverAll();
    expect(rootsInBothThreads("live", 5n)).toEqual([A, A]);
    expect(rootsInBothThreads("frozen", 5n)).toEqual([5n, 5n]);
  });

  test.each([{ answered: "before" }, { answered: "after" }])(
    "are dropped when the LUT was cleared after the request, $answered the worker knew",
    async ({ answered }) => {
      await layers().open([{ name: "layer", source: calcadaUrl("meshed") }]);
      const arrive = await startManifest("layer");
      connection("layer").refreshChunkSources();
      if (answered === "after") worker.deliverToWorker();
      await arrive(5n);
      worker.deliverToPage();
      worker.deliverToWorker();
      expect(rootsInBothThreads("layer", 5n)).toEqual([5n, 5n]);
    },
  );
});

describe("the worker's colour table", () => {
  /** What the slice view draws from: the last table the worker sent. */
  function shownTable(name: string) {
    const lut = pageLut(name);
    const { tableMirrorSnapshot } = lut;
    lut.ackTableMirrorSnapshot();
    worker.deliverToWorker();
    return tableMirrorSnapshot;
  }

  test.each([{ nextLut: "empty" }, { nextLut: "filled" }])(
    "an old table is replaced without any action, new LUT $nextLut",
    async ({ nextLut }) => {
      await layers().open([
        { name: "layer", source: calcadaUrl("graph"), timestamp: T1 },
      ]);
      const first = await startDownload(sharedSource("layer"));
      await first([5n, A], [6n, A], [7n, A]);
      deliverAll();
      pageLut("layer").requestTableMirror();
      worker.deliverToWorker();
      // The table for T1 is on its way, so the worker waits for its ack.
      layers().setTime("layer", T2);
      await settleResponses();
      const source = sharedSource("layer");
      if (nextLut === "filled") {
        const current = await startDownload(source);
        await current([5n, B]);
      }
      worker.deliverToPage();
      const old = shownTable("layer");
      expect(old).toBeDefined();

      await new Promise((resolve) => setTimeout(resolve, 400));
      worker.deliverToPage();
      const shown = shownTable("layer")!;
      expect(shown).not.toBe(old);
      expect(shown.size).toBe(workerLut("layer").size);
      expect(shown.size).toBe(nextLut === "filled" ? 2 : 0);
      expect(workerLut("layer").get(5n)).toBe(nextLut === "filled" ? B : 5n);
    },
  );
});
