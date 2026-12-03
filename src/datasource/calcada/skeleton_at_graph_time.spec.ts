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
 * Skeletons of a Calcada layer at its graph time (TM-485): which source the
 * layer draws, and the requests that source makes in the chunk worker.
 */

import { beforeEach, expect, test, vi } from "vitest";

import { ChunkPriorityTier, ChunkState } from "#src/chunk_manager/base.js";
import type { CalcadaSkeletonSource } from "#src/datasource/calcada/backend.js";
import type { SkeletonChunk } from "#src/skeleton/backend.js";
import { PerspectiveViewSkeletonLayer } from "#src/skeleton/frontend.js";
import { ChunkWorker } from "#tests/fixtures/chunk_worker.js";
import { HeldRequests } from "#tests/fixtures/held_requests.js";
import {
  calcadaInfo,
  calcadaUrl,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

const T1 = Date.UTC(2026, 9, 1, 0, 0, 0, 636);
const T2 = Date.UTC(2026, 10, 1);
const ROOT = (2n << 56n) | 1n;

let worker: ChunkWorker;
let skeletons: HeldRequests;
/** Answers every skeleton request with this status instead of holding it. */
let skeletonStatus: number | undefined;
let skeletonAttempts: URL[];

beforeEach(() => {
  skeletons = new HeldRequests(/\/skeleton\//);
  skeletonStatus = undefined;
  skeletonAttempts = [];
});

const layers = segmentationLayersFixture({
  worker: () => (worker = new ChunkWorker()).pagePort,
  override: (url, init) => {
    if (skeletonStatus !== undefined && url.pathname.includes("/skeleton/")) {
      skeletonAttempts.push(url);
      return Promise.resolve(new Response(null, { status: skeletonStatus }));
    }
    const held = skeletons.hold(url, init);
    if (held !== undefined) return held;
    if (url.pathname.endsWith("/table/traced/info")) {
      return Promise.resolve(
        Response.json({ ...calcadaInfo("traced"), skeletons: "skeletons" }),
      );
    }
    return undefined;
  },
});

function traced(name: string, timestamp?: number) {
  return {
    name,
    source: {
      url: calcadaUrl("traced"),
      subsources: { skeletons: true },
    },
    timestamp,
  };
}

/** A skeleton on the wire: its vertices lie on the x axis, one after another. */
function encodedSkeleton(vertexCount: number) {
  const attributeCount = 2;
  const bytes = new ArrayBuffer(8 + vertexCount * 4 * (3 + attributeCount));
  const view = new DataView(bytes);
  view.setUint32(0, vertexCount, true);
  for (let i = 0; i < vertexCount; ++i) {
    view.setFloat32(8 + i * 12, i, true);
  }
  return bytes;
}

/** The skeleton source the layer draws from. */
function drawnSource(name: string) {
  const drawn = layers()
    .layer(name)
    .renderLayers.filter(
      (renderLayer) => renderLayer instanceof PerspectiveViewSkeletonLayer,
    );
  expect(drawn).toHaveLength(1);
  return (drawn[0] as any).base.source;
}

function workerSource(name: string) {
  const source = drawnSource(name);
  worker.deliverToWorker();
  return worker.counterpart<CalcadaSkeletonSource>(source);
}

/** Starts the worker's download for what the layer draws. */
async function requestSkeleton(name: string) {
  const source = workerSource(name);
  const chunk = source.getChunk(ROOT) as SkeletonChunk;
  const downloaded = source.download(chunk, new AbortController().signal);
  const request = await skeletons.next();
  return { request, chunk, downloaded };
}

async function requestedQuery(name: string) {
  return (await requestSkeleton(name)).request.url.search;
}

/** Has the worker's own queue download a skeleton, as for a shown segment. */
function queueSkeleton(source: CalcadaSkeletonSource) {
  const chunk = source.getChunk(ROOT) as SkeletonChunk;
  const { queueManager } = source.chunkManager;
  chunk.priorityTier = chunk.newPriorityTier = ChunkPriorityTier.VISIBLE;
  queueManager.updateChunkState(chunk, ChunkState.QUEUED);
  queueManager.scheduleUpdate();
  return chunk;
}

function setBranch(name: string, branchId: number) {
  const connection = layers().layer(name).graphConnection.value as any;
  connection.graph.branchId.value = branchId;
  worker.deliverToWorker();
}

test("a live layer asks exactly as before", async () => {
  await layers().open([traced("live")]);
  const { url } = (await requestSkeleton("live")).request;
  expect(url.pathname).toBe(`/meshing/api/v1/table/traced/skeleton/${ROOT}`);
  expect(url.search).toBe("");
});

test("a link with a time reads its first skeleton at that time", async () => {
  await layers().open([traced("frozen", T1)]);
  expect(await requestedQuery("frozen")).toBe(`?timestamp=${T1 / 1000}`);
});

test("layers at different times do not share a source, equal ones do", async () => {
  await layers().open([
    traced("live"),
    traced("first", T1),
    traced("again", T1),
    traced("second", T2),
  ]);
  expect(drawnSource("again")).toBe(drawnSource("first"));
  expect(
    new Set(["live", "first", "second"].map((name) => drawnSource(name))).size,
  ).toBe(3);
  expect(await requestedQuery("second")).toBe(`?timestamp=${T2 / 1000}`);
  expect(await requestedQuery("live")).toBe("");
});

test("the skeletons follow a time change, and go back to live", async () => {
  await layers().open([traced("layer")]);
  const live = drawnSource("layer");

  layers().setTime("layer", T1);
  expect(await requestedQuery("layer")).toBe(`?timestamp=${T1 / 1000}`);
  layers().setTime("layer", T2);
  expect(await requestedQuery("layer")).toBe(`?timestamp=${T2 / 1000}`);

  layers().setTime("layer", undefined);
  expect(drawnSource("layer")).toBe(live);
  expect(await requestedQuery("layer")).toBe("");
});

test("a linked layer draws the skeletons of its group's time", async () => {
  await layers().open([
    traced("group", T1),
    { ...traced("linked"), linkedSegmentationGroup: "group" },
  ]);
  expect(drawnSource("linked")).toBe(drawnSource("group"));
  layers().setTime("group", T2);
  expect(drawnSource("linked")).toBe(drawnSource("group"));
  expect(await requestedQuery("linked")).toBe(`?timestamp=${T2 / 1000}`);
});

test("a late skeleton of one time never reaches another time", async () => {
  await layers().open([traced("layer", T1)]);
  const late = await requestSkeleton("layer");
  layers().setTime("layer", T2);
  const current = await requestSkeleton("layer");
  late.request.answerBytes(encodedSkeleton(1));
  await late.downloaded;
  expect(current.chunk).not.toBe(late.chunk);
  expect(current.chunk.vertexPositions).toBeNull();
  current.request.answerBytes(encodedSkeleton(2));
  await current.downloaded;
  expect(current.chunk.vertexPositions).toHaveLength(6);
});

test("the branch and the time are both sent", async () => {
  await layers().open([traced("layer", T1)]);
  setBranch("layer", 7);
  expect(await requestedQuery("layer")).toBe(
    `?branch_id=7&timestamp=${T1 / 1000}`,
  );
});

test("a past skeleton read on one branch is read again on another", async () => {
  await layers().open([traced("layer", T1)]);
  const chunk = queueSkeleton(workerSource("layer"));
  const onMain = await skeletons.next();
  expect(onMain.url.searchParams.get("branch_id")).toBeNull();
  onMain.answerBytes(encodedSkeleton(1));
  await vi.waitFor(() => {
    expect(chunk.state).toBeLessThan(ChunkState.DOWNLOADING);
  });

  setBranch("layer", 7);
  const onBranch = await skeletons.next();
  expect(onBranch.url.search).toBe(`?branch_id=7&timestamp=${T1 / 1000}`);
});

test("a past skeleton still loading when the branch changes is dropped", async () => {
  await layers().open([traced("layer", T1)]);
  const chunk = queueSkeleton(workerSource("layer"));
  const onMain = await skeletons.next();

  setBranch("layer", 7);
  const onBranch = await skeletons.next();
  onMain.answerBytes(encodedSkeleton(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(chunk.state).toBe(ChunkState.DOWNLOADING);
  expect(chunk.vertexPositions).toBeNull();

  expect(onBranch.url.searchParams.get("branch_id")).toBe("7");
});

test.each([404, 500])(
  "a past skeleton that fails with %i is not replaced by the current one",
  async (status) => {
    await layers().open([traced("layer", T1)]);
    skeletonStatus = status;
    const source = workerSource("layer");
    const chunk = source.getChunk(ROOT) as SkeletonChunk;
    await expect(
      source.download(chunk, new AbortController().signal),
    ).rejects.toMatchObject({ status });
    expect(skeletonAttempts.map((url) => url.search)).toEqual([
      `?timestamp=${T1 / 1000}`,
    ]);
    expect(chunk.vertexPositions).toBeNull();
  },
);

async function attemptsWhileUnavailable(name: string) {
  skeletonStatus = 503;
  const source = workerSource(name);
  const abortController = new AbortController();
  vi.useFakeTimers();
  try {
    const outcome = source
      .download(source.getChunk(ROOT) as SkeletonChunk, abortController.signal)
      .then(
        () => "downloaded",
        (error) => error.status,
      );
    // Longer than the waits between five attempts together.
    await vi.advanceTimersByTimeAsync(60_000);
    const attempts = skeletonAttempts.length;
    abortController.abort();
    await vi.advanceTimersByTimeAsync(0);
    return { attempts, outcome };
  } finally {
    vi.useRealTimers();
  }
}

test("a past skeleton that stays unavailable is tried five times", async () => {
  await layers().open([traced("layer", T1)]);
  const { attempts, outcome } = await attemptsWhileUnavailable("layer");
  expect(attempts).toBe(5);
  expect(await outcome).toBe(503);
  expect(new Set(skeletonAttempts.map((url) => url.search))).toEqual(
    new Set([`?timestamp=${T1 / 1000}`]),
  );
});

test("a live skeleton keeps its longer retries", async () => {
  await layers().open([traced("layer")]);
  const { attempts } = await attemptsWhileUnavailable("layer");
  expect(attempts).toBeGreaterThan(5);
});

async function layerBranch(name: string) {
  return (await requestSkeleton(name)).request.url.searchParams.get(
    "branch_id",
  );
}

test("layers with their own graph state each follow their own branch", async () => {
  const withState = (name: string, state: object) => ({
    name,
    timestamp: T1,
    source: {
      url: calcadaUrl("traced"),
      subsources: { skeletons: true },
      state,
    },
  });
  await layers().open([
    withState("first", {}),
    withState("second", { findPath: {} }),
  ]);
  setBranch("second", 7);
  expect(await layerBranch("second")).toBe("7");
  expect(await layerBranch("first")).toBeNull();
});
