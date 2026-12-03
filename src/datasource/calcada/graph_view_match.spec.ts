/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

import { expect, test } from "vitest";

import type { LutView } from "#src/datasource/calcada/graph_view_match.js";
import {
  isLiveView,
  sameLutView,
} from "#src/datasource/calcada/graph_view_match.js";

const VIEW: LutView = { lutRevision: 3, branchId: 7, timestamp: 1000 };

test.each<{ other: string; change: Partial<LutView>; same: boolean }>([
  { other: "the same view", change: {}, same: true },
  { other: "another LUT revision", change: { lutRevision: 4 }, same: false },
  { other: "another branch", change: { branchId: 0 }, same: false },
  { other: "another time", change: { timestamp: 2000 }, same: false },
  { other: "no time", change: { timestamp: undefined }, same: false },
])("$other matches: $same", ({ change, same }) => {
  expect(sameLutView(VIEW, { ...VIEW, ...change })).toBe(same);
  expect(sameLutView({ ...VIEW, ...change }, VIEW)).toBe(same);
});

test("no time is the same as 0: both are live", () => {
  const unset = { ...VIEW, timestamp: undefined };
  const zero = { ...VIEW, timestamp: 0 };
  expect(sameLutView(unset, zero)).toBe(true);
  expect(sameLutView(zero, unset)).toBe(true);
  expect([unset, zero, VIEW].map(isLiveView)).toEqual([true, true, false]);
});
