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
 * The chunk worker's own code, run in the test process. Messages in both
 * directions are copied, as between threads, and wait until the test delivers
 * them, so a test chooses which thread sees what first.
 */

import "#src/shared_watchable_value.js";
import "#src/chunk_manager/backend.js";
import "#src/kvstore/backend.js";
import "#src/kvstore/http/register_backend.js";
import "#src/kvstore/middleauth/register_backend.js";
import "#src/sliceview/backend.js";
import "#src/perspective_view/backend.js";
import "#src/annotation/backend.js";
import "#src/datasource/calcada/backend.js";
import "#src/datasource/precomputed/backend.js";

import { RPC } from "#src/worker_rpc.js";

// The worker numbers its own objects downwards from -1; here both threads
// count upwards, so it starts far below the page's numbers.
const FIRST_WORKER_RPC_ID = -1_000_000_000;

interface Port {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

class MessageQueue {
  private waiting: unknown[] = [];

  post(message: unknown) {
    this.waiting.push(structuredClone(message));
  }

  get length() {
    return this.waiting.length;
  }

  /** Delivers the first `count` waiting messages, or all of them. */
  deliver(receiver: Port, count = Number.POSITIVE_INFINITY) {
    while (count-- > 0 && this.waiting.length > 0) {
      const data = this.waiting.shift();
      receiver.onmessage!({ data } as MessageEvent);
    }
  }
}

export class ChunkWorker {
  private readonly toWorker = new MessageQueue();
  private readonly toPage = new MessageQueue();

  /** The page's end of the connection. */
  readonly pagePort: Port = {
    postMessage: (message) => this.toWorker.post(message),
    onmessage: null,
  };

  private readonly workerPort: Port = {
    postMessage: (message) => this.toPage.post(message),
    onmessage: null,
  };

  readonly rpc = new RPC(this.workerPort, /*waitUntilReady=*/ false);

  constructor() {
    Object.assign(this.rpc, { nextId: FIRST_WORKER_RPC_ID });
  }

  /** The page's waiting messages, oldest first, reach the worker. */
  deliverToWorker(count?: number) {
    this.toWorker.deliver(this.workerPort, count);
  }

  get waitingForWorker() {
    return this.toWorker.length;
  }

  /** The worker's waiting messages, oldest first, reach the page. */
  deliverToPage(count?: number) {
    this.toPage.deliver(this.pagePort, count);
  }

  /** The worker's side of an object the page shares with it. */
  counterpart<T>(shared: { rpcId: number | null }): T {
    const found = this.rpc.get(shared.rpcId!);
    if (found === undefined) throw new Error("Not shared with the worker yet");
    return found as T;
  }
}
