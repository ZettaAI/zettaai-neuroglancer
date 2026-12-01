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
 * Answers that arrive after the time, the branch or the LUT changed (TM-485):
 * lookups that would change the selection or the links. Edits still running
 * when the view changes are not covered.
 */

import { describe, expect, test } from "vitest";

import { editedGraphFixture, rootId } from "#tests/fixtures/edited_graph.js";

const T1 = Date.UTC(2026, 9, 1);
const T2 = Date.UTC(2026, 10, 1);
const A = rootId(1n);
const B = rootId(2n);
const C = rootId(3n);
const D = rootId(4n);
const PIECE = 5n;
const OTHER_BRANCH = 7;

const graph = editedGraphFixture();

/** Opens a live layer; its check of the link's roots finds them current. */
async function openLive(...segments: bigint[]) {
  await graph().open({ segments: segments.map(String) });
  if (segments.length > 0) {
    (await graph().latest.next()).answer({
      roots: Object.fromEntries(
        segments.map((id) => [String(id), [String(id)]]),
      ),
    });
    await graph().settle();
  }
  graph().messages.length = 0;
}

function goToPastAndBack() {
  graph().setTime(T1);
  graph().setTime(undefined);
}

describe("/roots of a selected piece", () => {
  const linkMessages = () =>
    graph().workerMessages.filter(
      ({ functionName }) => functionName === "DisjointUint64Sets.add",
    );

  async function selectPiece() {
    graph().group.visibleSegments.add(PIECE);
    return graph().roots.next();
  }

  test("an answer in time replaces the piece with its root", async () => {
    await openLive();
    (await selectPiece()).answer({ root_ids: [String(A)] });
    await graph().settle();
    expect(graph().selected).toEqual([A]);
    expect(graph().rootOf(PIECE)).toBe(A);
  });

  test("after a LUT refresh the piece is resolved again", async () => {
    await openLive();
    const old = await selectPiece();
    graph().connection.refreshChunkSources();
    old.answer({ root_ids: [String(A)] });
    const again = await graph().roots.next();
    expect(graph().selected).toEqual([PIECE]);
    expect(graph().rootOf(PIECE)).toBe(PIECE);
    expect(linkMessages()).toEqual([]);
    again.answer({ root_ids: [String(B)] });
    await graph().settle();
    expect(graph().selected).toEqual([B]);
    expect(graph().rootOf(PIECE)).toBe(B);
  });

  test("a failure for the old view is tried again too", async () => {
    await openLive();
    const old = await selectPiece();
    graph().connection.refreshChunkSources();
    old.fail();
    (await graph().roots.next()).answer({ root_ids: [String(B)] });
    await graph().settle();
    expect(graph().selected).toEqual([B]);
  });

  test("a piece selected again after T1 -> T2 -> T1 gets its root at T1", async () => {
    await graph().open({ timestamp: T1 });
    const old = await selectPiece();
    graph().setTime(T2);
    graph().setTime(T1);
    const current = await selectPiece();
    old.answer({ root_ids: [String(A)] });
    await graph().settle();
    expect(graph().selected).toEqual([PIECE]);
    expect(graph().rootOf(PIECE)).toBe(PIECE);
    expect(linkMessages()).toEqual([]);
    expect(current.url.searchParams.get("timestamp")).toBe(String(T1 / 1000));
    current.answer({ root_ids: [String(B)] });
    await graph().settle();
    expect(graph().selected).toEqual([B]);
    expect(graph().rootOf(PIECE)).toBe(B);
  });

  test("a piece deselected meanwhile does not come back", async () => {
    await openLive();
    const old = await selectPiece();
    graph().connection.refreshChunkSources();
    graph().group.selectedSegments.delete(PIECE);
    old.answer({ root_ids: [String(A)] });
    await graph().settle();
    expect(graph().selected).toEqual([]);
    expect(graph().rootOf(PIECE)).toBe(PIECE);
    expect(graph().roots.received).toHaveLength(1);
  });

  test("after a branch change the piece is not asked about again", async () => {
    await openLive();
    const old = await selectPiece();
    graph().setBranch(OTHER_BRANCH);
    // The carry lookup of the piece brings nothing.
    (await graph().latest.next()).answer({ roots: {} });
    // The same id on the new branch is another piece.
    const current = await selectPiece();
    old.answer({ root_ids: [String(A)] });
    await graph().settle();
    expect(graph().selected).toEqual([PIECE]);
    expect(graph().roots.received).toHaveLength(2);
    current.answer({ root_ids: [String(B)] });
    await graph().settle();
    expect(graph().selected).toEqual([B]);
  });
});

describe("getLeaves of the split mode", () => {
  test("after a LUT refresh the pieces are asked for again", async () => {
    await openLive(A);
    void graph().connection.enterSplitMode(A);
    const old = await graph().leaves.next();
    graph().connection.refreshChunkSources();
    old.answer({ leaf_ids: ["5"] });
    const again = await graph().leaves.next();
    expect(graph().rootOf(5n)).toBe(5n);
    again.answer({ leaf_ids: ["6"] });
    await graph().settle();
    expect(graph().rootOf(5n)).toBe(5n);
    expect(graph().rootOf(6n)).toBe(A);
  });

  test.each([
    { change: "time", apply: () => graph().setTime(T1) },
    { change: "branch", apply: () => graph().setBranch(OTHER_BRANCH) },
    { change: "time and back", apply: goToPastAndBack },
  ])(
    "after a $change change the split mode ends, links nothing",
    async ({ apply }) => {
      await openLive(A);
      void graph().connection.enterSplitMode(A);
      const old = await graph().leaves.next();
      apply();
      old.answer({ leaf_ids: ["5"] });
      await graph().settle();
      expect(graph().rootOf(5n)).toBe(5n);
      expect(graph().leaves.received).toHaveLength(1);
      // Only a split mode that ended can be entered again.
      void graph().connection.enterSplitMode(A);
      expect(await graph().leaves.next()).not.toBe(old);
    },
  );
});

test.each([
  { change: "time", apply: () => graph().setTime(T1) },
  { change: "time and back", apply: goToPastAndBack },
])(
  "followRetiredRoots is ignored after a $change change",
  async ({ apply }) => {
    await graph().open({ segments: [String(A)] });
    const request = await graph().latest.next();
    apply();
    graph().group.visibleSegments.add(A);
    request.answer({ roots: { [String(A)]: [String(B)] } });
    await graph().settle();
    expect(graph().selected).toEqual([A]);
  },
);

describe("root lookups of the trace and split detection", () => {
  async function openOnBranch() {
    await openLive();
    graph().setBranch(OTHER_BRANCH);
  }

  test("a trace's lookup after a branch change", async () => {
    await openOnBranch();
    const { traceSession, state } = graph().connection;
    state.zettaTraceState.active.value = true;
    traceSession.setSeed(A, PIECE);
    graph().setBranch(8);
    const lookup = await graph().root.next();
    graph().setTime(T1);
    lookup.answer({ root_id: String(B) });
    await graph().settle();
    expect(state.zettaTraceState.seedRoot.value).not.toBe(B);
    expect(graph().selected).toEqual([]);
  });

  test("a trace's lookup after an edit", async () => {
    await openOnBranch();
    const { traceSession, state, graphEdited } = graph().connection;
    state.zettaTraceState.active.value = true;
    traceSession.setSeed(A, PIECE);
    expect(graphEdited).toBeDefined();
    void traceSession.refreshFromSeedPiece(new Set([A]), new Set([B]));
    const lookup = await graph().root.next();
    goToPastAndBack();
    lookup.answer({ root_id: String(B) });
    await graph().settle();
    // The past time ended the trace.
    expect(state.zettaTraceState.seedRoot.value).toBeUndefined();
    expect(graph().selected).toEqual([]);
  });

  test("the candidates a trace was loading", async () => {
    await openOnBranch();
    const { traceSession, state } = graph().connection;
    state.zettaTraceState.active.value = true;
    traceSession.setSeed(A, PIECE);
    const loading = await graph().candidates.next();
    goToPastAndBack();
    loading.answer({ candidates: [] });
    await graph().settle();
    expect(graph().selected).toEqual([]);
  });

  test("the selected segment's lookup before a trace starts", async () => {
    await openOnBranch();
    const { segmentSession, traceSession, state } = graph().connection;
    segmentSession.segment.select(PIECE, undefined);
    state.zettaTraceState.scope.value = "segment";
    traceSession.start();
    const lookup = await graph().root.next();
    goToPastAndBack();
    lookup.answer({ root_id: String(A) });
    await graph().settle();
    expect(state.zettaTraceState.active.value).toBe(false);
    expect(graph().selected).toEqual([]);
  });

  test("split detection's lookup", async () => {
    await openOnBranch();
    const { segmentSession, state } = graph().connection;
    segmentSession.segment.select(PIECE, undefined);
    state.overviewState.active.value = true;
    const lookup = await graph().root.next();
    goToPastAndBack();
    lookup.answer({ root_id: String(A) });
    await graph().settle();
    for (const request of graph().candidates.received) {
      request.answer({ pieces: [] });
    }
    await graph().settle();
    expect(graph().visible).toEqual([]);
  });
});

describe("merges on live data", () => {
  test("without a change it is shown as before", async () => {
    await openLive(A, B);
    await graph().finishedMerge(A, B, C, 11);
    expect(graph().selected).toEqual([A, B, C]);
    expect(graph().rootOf(5n)).toBe(C);
    expect(graph().connection.undoTop()).toEqual({
      operationId: 11,
      branchId: 0,
    });
  });

  test("two parallel live merges are both shown", async () => {
    await openLive(A, B);
    const first = graph().merge(A, B);
    const second = graph().merge(rootId(8n), rootId(9n));
    const firstRequest = await graph().merges.next();
    const secondRequest = await graph().merges.next();
    // Without `pieces` the first result also refreshes the LUT.
    firstRequest.answer({ new_root_ids: [String(C)], operation_id: 11 });
    await first;
    secondRequest.answer({
      new_root_ids: [String(D)],
      pieces: ["15"],
      operation_id: 12,
    });
    await second;
    (await graph().leaves.next()).answer({ leaf_ids: ["5"] });
    await graph().settle();
    expect(graph().selected).toEqual(expect.arrayContaining([C, D]));
    expect(graph().rootOf(5n)).toBe(C);
    expect(graph().rootOf(15n)).toBe(D);
  });
});
