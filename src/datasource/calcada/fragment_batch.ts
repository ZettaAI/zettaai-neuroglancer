/**
 * Streaming batch reader for calcada mesh fragments (draco geometry +
 * manifest, per piece). A ~4500-piece neuron otherwise issues ~4500 GET
 * requests; this batches many piece ids into one POST whose response is a
 * stream of fixed-header records, read incrementally as they arrive.
 *
 * Wire format, one record per requested piece, in request order:
 *   uint32 status (0 ok, 1 unavailable), little-endian
 *   uint32 dracoLength, little-endian
 *   uint32 manifestLength, little-endian
 *   dracoLength + manifestLength payload bytes (absent when status=1)
 */

import { HttpError } from "#src/util/http_request.js";

const RECORD_HEADER_BYTES = 12;

export interface FragmentRecord {
  status: number;
  dracoLength: number;
  manifestLength: number;
  payload: Uint8Array<ArrayBuffer>;
}

function concat(
  a: Uint8Array<ArrayBuffer>,
  b: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export class FragmentRecordParser {
  private buffer: Uint8Array<ArrayBuffer> = new Uint8Array(0);

  push(chunk: Uint8Array<ArrayBuffer>): FragmentRecord[] {
    this.buffer = concat(this.buffer, chunk);
    const records: FragmentRecord[] = [];
    let offset = 0;
    while (this.buffer.length - offset >= RECORD_HEADER_BYTES) {
      const header = new DataView(
        this.buffer.buffer,
        this.buffer.byteOffset + offset,
        RECORD_HEADER_BYTES,
      );
      const status = header.getUint32(0, true);
      const dracoLength = header.getUint32(4, true);
      const manifestLength = header.getUint32(8, true);
      const payloadLength = dracoLength + manifestLength;
      if (this.buffer.length - offset < RECORD_HEADER_BYTES + payloadLength) {
        break;
      }
      const payloadStart = offset + RECORD_HEADER_BYTES;
      records.push({
        status,
        dracoLength,
        manifestLength,
        payload: this.buffer.slice(payloadStart, payloadStart + payloadLength),
      });
      offset = payloadStart + payloadLength;
    }
    this.buffer = this.buffer.slice(offset);
    return records;
  }
}

export type FragmentBatchFetch = (
  pieceIds: string[],
  signal: AbortSignal,
) => Promise<Response>;

// Calcada's request cap. Large POSTs keep its read slots busy: a small one idles them while it waits on its slowest read.
export const FRAGMENT_BATCH_MAX_PIECES = 10000;
// More POSTs would exceed calcada's per-instance request limit.
export const FRAGMENT_BATCH_MAX_CONCURRENT = 4;
export const FRAGMENT_BATCH_MIN_SPLIT = 500;
// A POST whose stream breaks is retried for the pieces it had not delivered yet.
export const FRAGMENT_BATCH_MAX_ATTEMPTS = 4;
export const FRAGMENT_BATCH_RETRY_BASE_MS = 500;

function isTerminalStatus(status: number | undefined): boolean {
  return (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  );
}

export interface Fragment {
  draco: Uint8Array;
  manifest: Uint8Array;
}

interface PendingEntry {
  pieceId: string;
  signal: AbortSignal;
  aborted: boolean;
  attempts: number;
  notifyAbort?: () => void;
  abortHandler?: () => void;
  resolve: (value: Fragment | undefined) => void;
  reject: (error: unknown) => void;
}

/**
 * Batches read(pieceId, signal) calls into POSTs of up to
 * FRAGMENT_BATCH_MAX_PIECES piece ids, with at most
 * FRAGMENT_BATCH_MAX_CONCURRENT POSTs in flight.
 *
 * Entries accumulate in a shared, order-preserving pool: each tick's
 * setTimeout(0) flush moves that tick's live entries into the pool, then
 * deals up to FRAGMENT_BATCH_MAX_PIECES of them per free concurrency slot
 * round-robin across that many POSTs, each with at least
 * FRAGMENT_BATCH_MIN_SPLIT entries. Entries that arrive while all slots are busy simply wait
 * in the pool and get swept into the next POST alongside whatever else is
 * still undispatched when a slot frees up — so a steady stream of read()
 * calls coalesces into large POSTs instead of one tiny POST per tick.
 *
 * A POST that fails or whose stream ends early is retried with backoff for
 * the entries it had not settled yet, up to FRAGMENT_BATCH_MAX_ATTEMPTS POSTs
 * per entry; then those entries reject. A 4xx other than 408 and 429 rejects
 * them at once. A piece the server has no mesh for
 * resolves to undefined, and each POST with such pieces logs one warning.
 *
 * `sortPool` (default: none), if given, reorders the pool by piece id right
 * before each pump's dispatch, so pieces are no longer strictly FIFO.
 */
export class FragmentBatchReader {
  private pendingEntries: PendingEntry[] = [];
  private flushScheduled = false;
  private pool: PendingEntry[] = [];
  private inFlightCount = 0;

  constructor(
    private fetchBatch: FragmentBatchFetch,
    private sortPool?: (a: string, b: string) => number,
    private retryBaseMs = FRAGMENT_BATCH_RETRY_BASE_MS,
  ) {}

  pendingCount(): number {
    return this.pendingEntries.length;
  }

  read(pieceId: string, signal: AbortSignal): Promise<Fragment | undefined> {
    if (signal.aborted) {
      return Promise.reject(new DOMException("aborted", "AbortError"));
    }
    return new Promise((resolve, reject) => {
      const entry: PendingEntry = {
        pieceId,
        signal,
        aborted: false,
        attempts: 0,
        resolve: (value) => {
          if (entry.abortHandler) {
            signal.removeEventListener("abort", entry.abortHandler);
          }
          resolve(value);
        },
        reject: (error) => {
          if (entry.abortHandler) {
            signal.removeEventListener("abort", entry.abortHandler);
          }
          reject(error);
        },
      };
      entry.abortHandler = () => {
        entry.aborted = true;
        if (entry.notifyAbort !== undefined) {
          entry.notifyAbort();
          return;
        }
        queueMicrotask(() => this.rejectAbortedPoolEntries());
      };
      signal.addEventListener("abort", entry.abortHandler);
      this.pendingEntries.push(entry);
      if (!this.flushScheduled) {
        this.flushScheduled = true;
        setTimeout(() => this.flush(), 0);
      }
    });
  }

  private flush() {
    this.flushScheduled = false;
    this.pool.push(...this.pendingEntries);
    this.pendingEntries = [];
    this.pumpQueue();
  }

  private pumpQueue() {
    this.rejectAbortedPoolEntries();
    const canDispatch =
      this.inFlightCount < FRAGMENT_BATCH_MAX_CONCURRENT &&
      this.pool.length > 0;
    if (this.sortPool && canDispatch) {
      const cmp = this.sortPool;
      this.pool.sort((x, y) => cmp(x.pieceId, y.pieceId));
    }
    const free = FRAGMENT_BATCH_MAX_CONCURRENT - this.inFlightCount;
    if (free <= 0 || this.pool.length === 0) return;
    for (const batch of this.takeInterleavedBatches(free)) {
      this.inFlightCount++;
      void this.runBatch(batch).finally(() => {
        this.inFlightCount--;
        this.pumpQueue();
      });
    }
  }

  // Dealing the sorted pool round-robin gives every POST a share of the nearest pieces,
  // so the closest ones arrive first on all streams at once.
  private takeInterleavedBatches(free: number): PendingEntry[][] {
    const head = this.pool.splice(0, free * FRAGMENT_BATCH_MAX_PIECES);
    const count = Math.min(
      free,
      Math.ceil(head.length / FRAGMENT_BATCH_MIN_SPLIT),
    );
    const batches: PendingEntry[][] = Array.from({ length: count }, () => []);
    head.forEach((entry, i) => batches[i % count].push(entry));
    return batches;
  }

  // Pooled entries can abort while they wait (e.g. their chunk got evicted).
  private rejectAbortedPoolEntries() {
    if (!this.pool.some((entry) => entry.aborted)) return;
    const alive: PendingEntry[] = [];
    for (const entry of this.pool) {
      if (entry.aborted) {
        entry.reject(new DOMException("aborted", "AbortError"));
      } else {
        alive.push(entry);
      }
    }
    this.pool = alive;
  }

  private async runBatch(batch: PendingEntry[]) {
    const controller = new AbortController();
    let liveMembers = batch.length;
    for (const entry of batch) {
      entry.attempts++;
      entry.notifyAbort = () => {
        if (--liveMembers === 0) controller.abort();
      };
    }
    let settledCount = 0;
    let unavailable = 0;
    let status: number | undefined;
    try {
      const response = await this.fetchBatch(
        batch.map((entry) => entry.pieceId),
        controller.signal,
      );
      if (!response.ok) {
        status = response.status;
        throw new Error(
          `calcada batch mesh fragment request failed with status ${response.status}`,
        );
      }
      const reader = response.body!.getReader();
      const parser = new FragmentRecordParser();
      while (settledCount < batch.length) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const record of parser.push(value as Uint8Array<ArrayBuffer>)) {
          if (record.status !== 0) unavailable++;
          this.settleEntry(batch[settledCount++], record);
        }
      }
      if (settledCount < batch.length) {
        throw new Error(
          `calcada fragment batch stream ended after ${settledCount} of ${batch.length} records`,
        );
      }
    } catch (error) {
      if (error instanceof HttpError) status = error.status;
      this.retryRemaining(
        batch.slice(settledCount),
        error,
        isTerminalStatus(status),
      );
    } finally {
      for (const entry of batch) entry.notifyAbort = undefined;
      if (unavailable > 0) {
        console.warn(
          `calcada: ${unavailable} of ${batch.length} mesh fragments have no mesh on the server`,
        );
      }
    }
  }

  // Entries a failed POST did not settle go back to the front of the pool
  // after a backoff, unless they used up their attempts.
  private retryRemaining(
    remaining: PendingEntry[],
    error: unknown,
    terminal: boolean,
  ) {
    const retry: PendingEntry[] = [];
    for (const entry of remaining) {
      if (entry.aborted) {
        entry.reject(new DOMException("aborted", "AbortError"));
      } else if (terminal || entry.attempts >= FRAGMENT_BATCH_MAX_ATTEMPTS) {
        entry.reject(error);
      } else {
        retry.push(entry);
      }
    }
    if (retry.length === 0) return;
    const attempts = Math.max(...retry.map((entry) => entry.attempts));
    setTimeout(
      () => {
        this.pool.unshift(...retry);
        this.pumpQueue();
      },
      this.retryBaseMs * 2 ** (attempts - 1),
    );
  }

  private settleEntry(entry: PendingEntry, record: FragmentRecord) {
    if (entry.aborted) {
      entry.reject(new DOMException("aborted", "AbortError"));
      return;
    }
    if (record.status !== 0) {
      entry.resolve(undefined);
      return;
    }
    entry.resolve({
      draco: record.payload.slice(0, record.dracoLength),
      manifest: record.payload.slice(record.dracoLength),
    });
  }
}
