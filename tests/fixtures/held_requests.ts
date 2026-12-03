/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

import { vi } from "vitest";

/** A request a fake server received and answers when the test says so. */
export class HeldRequest {
  readonly response: Promise<Response>;
  private settle: (response: Response) => void;

  constructor(
    readonly url: URL,
    readonly body: any,
  ) {
    const { promise, resolve } = Promise.withResolvers<Response>();
    this.response = promise;
    this.settle = resolve;
  }

  answer(json: unknown) {
    this.settle(Response.json(json));
  }

  answerBytes(bytes: ArrayBuffer) {
    this.settle(new Response(bytes));
  }

  /** A failure that is not retried. */
  fail() {
    this.settle(Response.json({ message: "refused" }, { status: 400 }));
  }
}

/** Holds back the requests to some endpoints until the test answers them. */
export class HeldRequests {
  /** Every request held, answered or not, oldest first. */
  readonly received: HeldRequest[] = [];
  private taken = 0;

  constructor(private readonly endpoint: RegExp) {}

  /** The response to wait for, if this is one of the held endpoints. */
  hold(url: URL, init: RequestInit | undefined): Promise<Response> | undefined {
    if (!this.endpoint.test(url.href)) return undefined;
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const request = new HeldRequest(url, body);
    this.received.push(request);
    return request.response;
  }

  /** Waits for the next request that no earlier `next` returned. */
  async next(): Promise<HeldRequest> {
    await vi.waitFor(() => {
      if (this.received.length <= this.taken) {
        throw new Error(`No request to ${this.endpoint}`);
      }
    });
    return this.received[this.taken++];
  }
}

/** Lets every response already given reach the code waiting for it. */
export function settleResponses() {
  return new Promise<void>((resolve) => setTimeout(resolve, 20));
}
