/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/** What a branch change carries over to the new branch (TM-485). */

import { expect, test } from "vitest";

import { editedGraphFixture, rootId } from "#tests/fixtures/edited_graph.js";

const T1 = Date.UTC(2026, 9, 1);
const A = rootId(1n);
const B = rootId(2n);

const graph = editedGraphFixture();

/** Opens a live layer with A selected; its own link check finds A current. */
async function openLive() {
  await graph().open({ segments: [String(A)] });
  (await graph().latest.next()).answer({
    roots: { [String(A)]: [String(A)] },
  });
  await graph().settle();
}

test("at a past time nothing is looked up or carried, and it says so", async () => {
  await graph().open({ timestamp: T1, segments: [String(A)] });
  graph().setBranch(7);
  expect(graph().selected).toEqual([]);
  await graph().settle();
  expect(graph().latest.received).toHaveLength(0);
  expect(graph().selected).toEqual([]);
  expect(graph().messages).toContain(
    "Segments were deselected: they can't be carried to another branch at a past time.",
  );
});

test("at a past time with nothing selected there is no message", async () => {
  await graph().open({ timestamp: T1 });
  graph().setBranch(7);
  await graph().settle();
  expect(graph().latest.received).toHaveLength(0);
  expect(graph().messages).toEqual([]);
});

test("on live data the selection is carried over", async () => {
  await openLive();
  graph().setBranch(7);
  const request = await graph().latest.next();
  expect(request.url.searchParams.get("branch_id")).toBe("7");
  request.answer({ roots: { [String(A)]: [String(B)] } });
  await graph().settle();
  expect(graph().selected).toEqual([B]);
  expect(graph().visible).toEqual([B]);
});

test.each([
  { outcome: "kept", clear: false },
  { outcome: "cleared again", clear: true },
])(
  "a time chosen during the lookup, then $outcome, stops the carry",
  async ({ clear }) => {
    await openLive();
    graph().setBranch(7);
    const request = await graph().latest.next();
    graph().setTime(T1);
    if (clear) graph().setTime(undefined);
    request.answer({ roots: { [String(A)]: [String(B)] } });
    await graph().settle();
    expect(graph().selected).toEqual([]);
    expect(graph().visible).toEqual([]);
  },
);

test("A -> B -> A: the first lookup's answer is ignored", async () => {
  await openLive();
  graph().setBranch(7);
  const first = await graph().latest.next();
  graph().setBranch(8);
  graph().setBranch(7);
  first.answer({ roots: { [String(A)]: [String(B)] } });
  await graph().settle();
  expect(graph().selected).toEqual([]);
});
