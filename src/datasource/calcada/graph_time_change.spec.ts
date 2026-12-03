/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/** What a time change does to the selection and the chunks (TM-485). */

import { afterEach, describe, expect, test, vi } from "vitest";

import { makeGuardedTimestampState } from "#src/datasource/calcada/frontend.js";
import { RefCounted } from "#src/util/disposable.js";
import { editedGraphFixture, rootId } from "#tests/fixtures/edited_graph.js";

const T1 = Date.UTC(2026, 9, 1);
const T2 = Date.UTC(2026, 10, 1);
const A = rootId(1n);
const B = rootId(2n);
const C = rootId(3n);

const graph = editedGraphFixture();

/** A visible, B hidden. */
const TWO_SEGMENTS = [String(A), `!${B}`];

describe("choosing a time in the picker", () => {
  const context = new RefCounted();
  const confirm = vi.fn<(message?: string) => boolean>();

  function choose(timestamp: number | undefined) {
    vi.stubGlobal("confirm", confirm);
    const { intermediateTimestamp } = makeGuardedTimestampState(
      graph().layer,
      context,
    );
    intermediateTimestamp.value = timestamp;
    return intermediateTimestamp;
  }

  afterEach(() => {
    confirm.mockReset();
  });

  describe.each([
    { path: "live -> T1", start: undefined, next: T1 },
    { path: "T1 -> T2", start: T1, next: T2 },
  ])("$path", ({ start, next }) => {
    test("clears hidden segments too once confirmed", async () => {
      confirm.mockReturnValue(true);
      await graph().open({ timestamp: start, segments: TWO_SEGMENTS });
      choose(next);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.lastCall![0]).toContain("2 segment(s)");
      expect(graph().group.timestamp.value).toBe(next);
      expect(graph().selected).toEqual([]);
      expect(graph().visible).toEqual([]);
      await graph().settle();
      expect(graph().isLatest.received).toHaveLength(0);
    });

    test("changes nothing when declined", async () => {
      confirm.mockReturnValue(false);
      await graph().open({ timestamp: start, segments: TWO_SEGMENTS });
      const updates = graph().countSourceUpdates();
      const intermediate = choose(next);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(graph().group.timestamp.value).toBe(start);
      expect(intermediate.value).toBe(start);
      expect(graph().selected).toEqual([A, B]);
      expect(graph().visible).toEqual([A]);
      await graph().settle();
      expect(updates()).toBe(0);
      expect(graph().isLatest.received).toHaveLength(0);
    });

    test("does not ask with nothing selected", async () => {
      await graph().open({ timestamp: start });
      choose(next);
      expect(graph().group.timestamp.value).toBe(next);
      expect(confirm).not.toHaveBeenCalled();
      await graph().settle();
      expect(graph().isLatest.received).toHaveLength(0);
    });
  });
});

test("neither the merged root nor its parts stay selected at an earlier time", async () => {
  // A and B were merged into C after T1; A is still listed, hidden.
  await graph().open({ segments: [String(C), `!${A}`] });
  graph().setTime(T1);
  expect(graph().selected).toEqual([]);
  await graph().settle();
  expect(graph().isLatest.received).toHaveLength(0);
  expect(graph().selected).toEqual([]);
});

test("a time set by code clears the selection at once and says so", async () => {
  await graph().open({ segments: TWO_SEGMENTS });
  graph().setTime(T1);
  expect(graph().selected).toEqual([]);
  expect(graph().visible).toEqual([]);
  graph().expectMessage(/2 segment\(s\) were deselected/);
});

describe("going back to live data", () => {
  test("asks without a time, after the chunks were refreshed", async () => {
    await graph().open({ timestamp: T1, segments: TWO_SEGMENTS });
    const updates = graph().countSourceUpdates();
    graph().setTime(undefined);
    expect(updates()).toBeGreaterThan(0);
    const request = await graph().isLatest.next();
    expect(request.url.searchParams.has("timestamp")).toBe(false);
    expect(request.body.node_ids).toEqual([String(A), String(B)]);
    request.answer({ is_latest: [false, true] });
    await graph().settle();
    expect(graph().selected).toEqual([B]);
  });

  test("keeps the selection and says so when the check fails", async () => {
    await graph().open({ timestamp: T1, segments: TWO_SEGMENTS });
    const updates = graph().countSourceUpdates();
    graph().setTime(undefined);
    expect(updates()).toBeGreaterThan(0);
    (await graph().isLatest.next()).fail();
    await graph().settle();
    expect(graph().selected).toEqual([A, B]);
    graph().expectMessage(/Could not check/);
  });

  test("a late check does not change the next view", async () => {
    await graph().open({ timestamp: T1, segments: [String(A)] });
    graph().setTime(undefined);
    const request = await graph().isLatest.next();
    graph().setTime(T2);
    graph().setTime(undefined);
    graph().group.selectedSegments.add(A);
    request.answer({ is_latest: [false] });
    await graph().settle();
    expect(graph().selected).toEqual([A]);
  });
});

test("opening a link keeps its selection", async () => {
  await graph().open({ timestamp: T1, segments: TWO_SEGMENTS });
  await graph().settle();
  expect(graph().selected).toEqual([A, B]);
  expect(graph().visible).toEqual([A]);
  expect(graph().isLatest.received).toHaveLength(0);
  expect(graph().latest.received).toHaveLength(0);
});
