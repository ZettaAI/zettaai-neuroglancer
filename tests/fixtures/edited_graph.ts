/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/** A real Calcada layer whose graph server answers when the test says so. */

import { afterEach, beforeEach, expect, vi } from "vitest";

import { StatusMessage } from "#src/status.js";
import { bigintCompare } from "#src/util/bigint.js";
import {
  HeldRequests,
  settleResponses,
} from "#tests/fixtures/held_requests.js";
import {
  calcadaInfo,
  calcadaUrl,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

/** A root (layer byte 2), as opposed to a raw piece id. */
export const rootId = (id: bigint) => (2n << 56n) | id;

const LAYER = "layer";

export class EditedGraph {
  readonly roots = new HeldRequests(/\/roots\?/);
  readonly root = new HeldRequests(/\/node\/\d+\/root/);
  readonly leaves = new HeldRequests(/\/leaves/);
  readonly isLatest = new HeldRequests(/\/is_latest_roots/);
  readonly latest = new HeldRequests(/\/latest_roots\?/);
  readonly merges = new HeldRequests(/\/merge\?/);
  readonly splits = new HeldRequests(/\/split(\/general)?\?/);
  readonly splitPoints = new HeldRequests(/\/split\/general\/points\?/);
  readonly reverts = new HeldRequests(/\/revert/);
  readonly candidates = new HeldRequests(/candidate/);
  /** The text of every message shown to the person. */
  readonly messages: string[] = [];
  /** Every message sent to the chunk worker. */
  readonly workerMessages: any[] = [];

  constructor(
    private readonly layers: ReturnType<typeof segmentationLayersFixture>,
  ) {}

  hold(url: URL, init: RequestInit | undefined) {
    for (const held of [
      this.roots,
      this.root,
      this.leaves,
      this.isLatest,
      this.latest,
      this.merges,
      this.splits,
      this.splitPoints,
      this.reverts,
      this.candidates,
    ]) {
      const response = held.hold(url, init);
      if (response !== undefined) return response;
    }
    return undefined;
  }

  async open(specification: Record<string, unknown> = {}) {
    await this.layers().open([
      { name: LAYER, source: calcadaUrl("meshed"), ...specification },
    ]);
  }

  clearLayers() {
    this.layers().list.layerManager.clear();
  }

  get layer() {
    return this.layers().layer(LAYER);
  }

  get group() {
    return this.layer.displayState.segmentationGroupState.value;
  }

  /** The layer's graph connection, whose class is private to Calcada. */
  get connection() {
    return this.layer.graphConnection.value as any;
  }

  get selected() {
    return [...this.group.selectedSegments];
  }

  get visible() {
    // A hash set: its own order is random.
    return [...this.group.visibleSegments].sort(bigintCompare);
  }

  rootOf(piece: bigint) {
    return this.group.segmentEquivalences.get(piece);
  }

  setTime(timestamp: number | undefined) {
    this.group.timestamp.value = timestamp;
  }

  setBranch(branchId: number) {
    this.connection.graph.branchId.value = branchId;
  }

  countSourceUpdates() {
    return this.layers().countSourceUpdates(LAYER);
  }

  /** Starts a merge of two segments, as the trace and the merge tool do. */
  merge(first: bigint, second: bigint) {
    const at = (root: bigint, segmentId: bigint) => ({
      rootId: root,
      segmentId,
      position: Float32Array.of(1, 1, 1),
    });
    return this.connection.mergeSelections(at(first, 5n), at(second, 6n));
  }

  /** Makes a finished edit that Ctrl+Z can take back. */
  async finishedMerge(
    first: bigint,
    second: bigint,
    merged: bigint,
    operationId: number,
  ) {
    const done = this.merge(first, second);
    (await this.merges.next()).answer({
      new_root_ids: [String(merged)],
      pieces: ["5", "6"],
      operation_id: operationId,
    });
    await done;
  }

  async settle() {
    await settleResponses();
  }

  expectMessage(text: RegExp) {
    expect(this.messages.some((message) => text.test(message))).toBe(true);
  }
}

export function editedGraphFixture(): () => EditedGraph {
  let graph: EditedGraph;
  // Before the layers' own setup: opening them already makes requests.
  beforeEach(() => {
    graph = new EditedGraph(layers);
    vi.spyOn(StatusMessage, "showTemporaryMessage").mockImplementation(
      (message: string) => {
        graph.messages.push(message);
        return undefined as any;
      },
    );
  });
  const layers = segmentationLayersFixture({
    worker: () => {
      // Bound to this test's list: timers of an earlier test may still post.
      const { workerMessages } = graph;
      return {
        postMessage: (message: any) => workerMessages.push(message),
        onmessage: null,
      };
    },
    override: (url, init) => {
      if (url.pathname.endsWith("/table/meshed/info")) {
        return Promise.resolve(
          Response.json({ ...calcadaInfo("meshed"), mesh: "mesh" }),
        );
      }
      return graph.hold(url, init);
    },
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  return () => graph;
}
