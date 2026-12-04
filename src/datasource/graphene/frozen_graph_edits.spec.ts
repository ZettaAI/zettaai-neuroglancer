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
 * At a past time nothing may change a graphene graph (TM-485): an edit has no
 * time of its own, so the server would make it on the live graph. The tools
 * check the time only when they are opened; a time can be chosen after that.
 */

import "#src/datasource/graphene/register_default.js";

import { beforeEach, describe, expect, test, vi } from "vitest";

import { StatusMessage } from "#src/status.js";
import { HeldRequests } from "#tests/fixtures/held_requests.js";
import {
  calcadaInfo,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

const T1 = Date.UTC(2026, 9, 1);
const A = (2n << 56n) | 1n;
const B = (2n << 56n) | 2n;
const SOURCE = "graphene://https://segmentation.test/segmentation/table/graph";

let edits: HeldRequests;
let messages: string[];

beforeEach(() => {
  edits = new HeldRequests(/\/(merge|split)\?/);
  messages = [];
  vi.spyOn(StatusMessage, "showTemporaryMessage").mockImplementation(
    (message: string) => {
      messages.push(message);
      return undefined as any;
    },
  );
});

const layers = segmentationLayersFixture({
  override: (url, init) =>
    edits.hold(url, init) ??
    (url.pathname.endsWith("/table/graph/info")
      ? Promise.resolve(Response.json(calcadaInfo("graph")))
      : undefined),
});

function connection() {
  return layers().layer("graphene").graphConnection.value as any;
}

function selection(rootId: bigint, segmentId: bigint) {
  return { rootId, segmentId, position: Float32Array.of(1, 1, 1) };
}

function mergeLine() {
  return {
    id: "line",
    locked: false,
    sink: selection(A, 5n),
    source: selection(B, 6n),
  };
}

function submitMulticut() {
  const { multicutState } = connection().state;
  multicutState.sinks.add(selection(A, 5n));
  multicutState.sources.add(selection(A, 6n));
  multicutState.focusSegment.value = A;
  return connection().submitMulticut(Float64Array.of(8, 8, 40));
}

describe("with a time chosen after the tool was opened", () => {
  beforeEach(async () => {
    await layers().open([{ name: "graphene", source: SOURCE }]);
    layers().setTime("graphene", T1);
  });

  test("a merge sends nothing and says why", async () => {
    const line = mergeLine() as ReturnType<typeof mergeLine> & {
      error?: string;
    };
    // To its end: a request made after the test would leave the fake servers.
    await connection().bulkMerge([line]);
    expect(line.error).toMatch(/past time/);
    expect(edits.received).toHaveLength(0);
  });

  test("a multicut sends nothing and says why", async () => {
    const submitted = submitMulticut();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(edits.received).toHaveLength(0);
    expect(await submitted).toBe(false);
    expect(messages.join(" ")).toMatch(/past time/);
  });
});

test("a merge is not retried once a time is chosen", async () => {
  await layers().open([{ name: "graphene", source: SOURCE }]);
  const merging = connection().bulkMerge([mergeLine()]);
  const request = await edits.next();
  layers().setTime("graphene", T1);
  request.fail();
  await merging;
  expect(edits.received).toHaveLength(1);
});

test("on live data both are sent", async () => {
  await layers().open([{ name: "graphene", source: SOURCE }]);
  void connection().bulkMerge([mergeLine()]);
  expect((await edits.next()).url.pathname).toMatch(/\/merge$/);
  void submitMulticut().catch(() => {});
  expect((await edits.next()).url.pathname).toMatch(/\/split$/);
});
