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
 * At a past time nothing may change the graph (TM-485): an edit has no time of
 * its own, so the server would make it on the live graph.
 */

import { afterEach, describe, expect, test } from "vitest";

import { restoreTool, ToolActivation } from "#src/ui/tool.js";
import { editedGraphFixture, rootId } from "#tests/fixtures/edited_graph.js";

const T1 = Date.UTC(2026, 9, 1);
const A = rootId(1n);
const B = rootId(2n);
const C = rootId(3n);
const PIECE = 5n;
const BRANCH = 7;

const graph = editedGraphFixture();

function expectNoEditRequests() {
  expect(graph().merges.received).toHaveLength(0);
  expect(graph().splits.received).toHaveLength(0);
  expect(graph().reverts.received).toHaveLength(0);
}

function selection(root: bigint, segmentId: bigint) {
  return { rootId: root, segmentId, position: Float32Array.of(1, 1, 1) };
}

test("a merge is refused", async () => {
  await graph().open({ timestamp: T1 });
  await expect(graph().merge(A, B)).rejects.toThrow(/past time/);
  expectNoEditRequests();
});

test("a merge is not retried once a time is chosen", async () => {
  await graph().open();
  const submission = {
    id: "line",
    locked: false,
    sink: selection(A, 5n),
    source: selection(B, 6n),
  };
  const merging = graph().connection.bulkMerge([submission]);
  const request = await graph().merges.next();
  graph().setTime(T1);
  request.fail();
  await merging;
  expect(graph().merges.received).toHaveLength(1);
});

test("a multicut is refused", async () => {
  await graph().open({ timestamp: T1 });
  const { multicutState } = graph().connection.state;
  multicutState.sinks.add(selection(A, 5n));
  multicutState.sources.add(selection(A, 6n));
  multicutState.focusSegment.value = A;
  const submitted = await graph().connection.submitMulticut(
    Float64Array.of(8, 8, 40),
  );
  expect(submitted).toBe(false);
  expectNoEditRequests();
  graph().expectMessage(/past time/);
});

test("an undo is refused and stays on the stack, also when queued", async () => {
  await graph().open();
  await graph().finishedMerge(A, B, C, 11);
  await graph().finishedMerge(C, rootId(8n), rootId(9n), 12);
  const first = graph().connection.undo();
  const queued = graph().connection.undo();
  const request = await graph().reverts.next();
  graph().setTime(T1);
  request.answer({
    operation_id: 13,
    restored_root_ids: [],
    superseded_root_ids: [],
  });
  await first;
  await graph().settle();
  expect(graph().reverts.received).toHaveLength(1);
  expect(await queued).toBeUndefined();
  expect(graph().connection.undoTop().operationId).toBe(11);
});

describe("the cut tool, already open when a time is chosen", () => {
  let activation: ToolActivation | undefined;
  afterEach(() => {
    activation?.dispose();
    activation = undefined;
  });

  function pressButton(text: string) {
    const button = [...document.querySelectorAll(".neuroglancer-icon")].find(
      (element) => element.textContent === text,
    );
    if (button === undefined) throw new Error(`No button ${text}`);
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }

  async function openTool(advanced: boolean) {
    await graph().open();
    graph().connection.state.pieceSplitState.advanced.value = advanced;
    const tool = restoreTool(graph().layer, "calcadaPieceSplit")!;
    activation = new ToolActivation(tool, () => {});
    tool.activate(activation);
    placePoints();
  }

  function placePoints() {
    const { bluePoints, redPoints } = graph().connection.state.pieceSplitState;
    const point = (pieceId: bigint) => ({
      voxel: [1, 1, 1],
      layer: [1, 1, 1],
      pieceId,
      origin: "2d",
    });
    bluePoints.value = [point(5n)];
    redPoints.value = [point(6n)];
  }

  test("sends no split", async () => {
    await openTool(false);
    graph().setTime(T1);
    placePoints();
    pressButton("Apply");
    await graph().settle();
    expectNoEditRequests();
    graph().expectMessage(/past time/);
  });

  test("sends no carve", async () => {
    await openTool(true);
    pressButton("1. Points");
    (await graph().splitPoints.next()).answer({});
    await graph().settle();
    graph().setTime(T1);
    pressButton("2. Carve");
    await graph().settle();
    expectNoEditRequests();
    graph().expectMessage(/past time/);
  });

  test("sends no cut after its carve", async () => {
    await openTool(true);
    pressButton("1. Points");
    (await graph().splitPoints.next()).answer({});
    await graph().settle();
    pressButton("2. Carve");
    (await graph().splits.next()).answer({
      new_root_ids: [String(A)],
      components: [["15", "16"]],
      operation_id: 31,
      split_pieces: [{ old: "5", blue: "15", red: "16" }],
    });
    await graph().settle();
    graph().setTime(T1);
    pressButton("3. Cut");
    await graph().settle();
    expect(graph().splits.received).toHaveLength(1);
    graph().expectMessage(/past time/);
  });
});

describe("the trace and split detection", () => {
  /** A link to a branch, with both modes as given. */
  function link(timestamp: number | undefined, state: Record<string, unknown>) {
    return {
      timestamp,
      segments: [String(A)],
      source: {
        url: "calcada://https://segmentation.test/segmentation/table/meshed",
        state: { branchId: BRANCH, ...state },
      },
    };
  }

  /** The saved state of both modes, taken from a live layer where they run. */
  async function runningModes(mode: "zettaTraceState" | "overviewState") {
    await graph().open(link(undefined, {}));
    const { state } = graph().connection;
    state.branchId.value = BRANCH;
    state[mode].active.value = true;
    expect(state[mode].active.value).toBe(true);
    return state.toJSON();
  }

  test.each(["zettaTraceState", "overviewState"] as const)(
    "%s does not resume from a link with a time",
    async (mode) => {
      const saved = await runningModes(mode);
      graph().clearLayers();
      await graph().open({
        ...link(T1, {}),
        source: { url: link(T1, {}).source.url, state: saved },
      });
      const { connection } = graph();
      expect(connection.graph.branchId.value).toBe(BRANCH);
      expect(connection.state[mode].active.value).toBe(false);
      expect(graph().selected).toEqual([A]);
    },
  );

  test.each(["zettaTraceState", "overviewState"] as const)(
    "%s ends when a time is chosen and cannot start again",
    async (mode) => {
      await runningModes(mode);
      const { state } = graph().connection;
      graph().setTime(T1);
      expect(state[mode].active.value).toBe(false);
      expect(graph().selected).toEqual([]);
      state[mode].active.value = true;
      expect(state[mode].active.value).toBe(false);
      graph().connection.traceSession.start();
      expect(state.zettaTraceState.aiming.value).toBe(false);
    },
  );

  test("a trace's decisions and merges send nothing", async () => {
    await runningModes("zettaTraceState");
    const { traceSession } = graph().connection;
    traceSession.setSeed(A, PIECE);
    const candidate = {
      lineId: 1n,
      score: 1,
      selfPieceId: PIECE,
      partnerPieceId: 6n,
      partnerRootId: B,
      pointA: Float32Array.of(1, 1, 1),
      pointB: Float32Array.of(2, 2, 2),
    };
    graph().setTime(T1);
    const before = graph().candidates.received.length;
    traceSession.current = candidate;
    traceSession.reject();
    traceSession.skip();
    traceSession.markAmbiguous();
    traceSession.state.seedRoot.value = A;
    await traceSession.accept();
    await graph().settle();
    const sent = graph().candidates.received.slice(before);
    expect(sent.filter(({ body }) => body?.decision)).toEqual([]);
    expectNoEditRequests();
    expect(graph().connection.acceptedCandidates).toBeDefined();
  });
});

test("the same edits still work on live data", async () => {
  await graph().open();
  await graph().finishedMerge(A, B, C, 11);
  expect(graph().selected).toContain(C);
  const undone = graph().connection.undo();
  (await graph().reverts.next()).answer({
    operation_id: 12,
    restored_root_ids: [String(A)],
    superseded_root_ids: [String(C)],
  });
  expect((await undone).operationId).toBe(11);
  expect(graph().selected).toContain(A);
});
