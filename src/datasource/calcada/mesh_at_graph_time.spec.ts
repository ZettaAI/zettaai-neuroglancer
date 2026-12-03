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
 * Meshes of a Calcada layer at its graph time (TM-485): which source the layer
 * draws, and the manifest requests that source makes in the chunk worker.
 */

import { beforeEach, expect, test, vi } from "vitest";

import { ChunkPriorityTier, ChunkState } from "#src/chunk_manager/base.js";
import type { CalcadaMeshSource } from "#src/datasource/calcada/backend.js";
import { MeshLayer } from "#src/mesh/frontend.js";
import type { SharedDisjointUint64Sets } from "#src/shared_disjoint_sets.js";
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
const PIECE = (1n << 56n) | 5n;

let worker: ChunkWorker;
let manifests: HeldRequests;

beforeEach(() => {
  manifests = new HeldRequests(/\/manifest\//);
});

const layers = segmentationLayersFixture({
  worker: () => (worker = new ChunkWorker()).pagePort,
  override: (url, init) => {
    const held = manifests.hold(url, init);
    if (held !== undefined) return held;
    if (url.pathname.endsWith("/table/meshed/info")) {
      return Promise.resolve(
        Response.json({ ...calcadaInfo("meshed"), mesh: "mesh" }),
      );
    }
    return undefined;
  },
});

function meshed(name: string, timestamp?: number) {
  return { name, source: calcadaUrl("meshed"), timestamp };
}

/** The mesh source the layer draws from. */
function drawnSource(name: string) {
  const drawn = layers()
    .layer(name)
    .renderLayers.filter((renderLayer) => renderLayer instanceof MeshLayer);
  expect(drawn).toHaveLength(1);
  return drawn[0].source;
}

/** Starts the worker's manifest download for what the layer draws. */
async function requestManifest(name: string) {
  const source = drawnSource(name);
  worker.deliverToWorker();
  const workerSource = worker.counterpart<CalcadaMeshSource>(source);
  const downloaded = workerSource.download(
    workerSource.getChunk(ROOT) as any,
    new AbortController().signal,
  );
  const request = await manifests.next();
  return {
    time: request.url.searchParams.get("timestamp"),
    async answer() {
      request.answer({ fragments: [`${PIECE}:0`] });
      await downloaded;
    },
  };
}

function workerLut(name: string) {
  const { segmentEquivalences } =
    layers().layer(name).displayState.segmentationGroupState.value;
  return worker.counterpart<SharedDisjointUint64Sets>(segmentEquivalences);
}

test("a link with a time reads its first manifest at that time", async () => {
  await layers().open([meshed("frozen", T1)]);
  const { time } = await requestManifest("frozen");
  expect(time).toBe(String(T1 / 1000));
});

test("a live layer asks without a time", async () => {
  await layers().open([meshed("live")]);
  expect((await requestManifest("live")).time).toBeNull();
});

test("layers at different times do not share a source, equal ones do", async () => {
  await layers().open([
    meshed("live"),
    meshed("first", T1),
    meshed("again", T1),
    meshed("second", T2),
  ]);
  expect(drawnSource("again")).toBe(drawnSource("first"));
  expect(
    new Set(["live", "first", "second"].map((name) => drawnSource(name))).size,
  ).toBe(3);
  expect((await requestManifest("second")).time).toBe(String(T2 / 1000));
  expect((await requestManifest("live")).time).toBeNull();
});

test("the meshes follow a time change, and go back to live", async () => {
  await layers().open([meshed("layer")]);
  const live = drawnSource("layer");

  layers().setTime("layer", T1);
  expect((await requestManifest("layer")).time).toBe(String(T1 / 1000));
  layers().setTime("layer", T2);
  expect((await requestManifest("layer")).time).toBe(String(T2 / 1000));

  layers().setTime("layer", undefined);
  expect(drawnSource("layer")).toBe(live);
  expect((await requestManifest("layer")).time).toBeNull();
});

test("a past manifest fills only layers at that time", async () => {
  await layers().open([
    meshed("live"),
    meshed("first", T1),
    meshed("second", T2),
  ]);
  const manifest = await requestManifest("first");
  await manifest.answer();
  expect(workerLut("first").get(PIECE)).toBe(ROOT);
  expect(workerLut("live").has(PIECE)).toBe(false);
  expect(workerLut("second").has(PIECE)).toBe(false);
});

test("a past manifest that arrives after a time change fills nothing", async () => {
  await layers().open([meshed("layer", T1)]);
  const late = await requestManifest("layer");
  layers().setTime("layer", T2);
  worker.deliverToWorker();
  await late.answer();
  expect(workerLut("layer").has(PIECE)).toBe(false);
});

/** Has the worker's own queue download a manifest, as for a shown segment. */
function queueManifest(name: string) {
  const source = drawnSource(name);
  worker.deliverToWorker();
  const workerSource = worker.counterpart<CalcadaMeshSource>(source);
  const { queueManager } = workerSource.chunkManager;
  const chunk = workerSource.getChunk(ROOT) as any;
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

test("a past manifest read on one branch is read again on another", async () => {
  await layers().open([meshed("layer", T1)]);
  const chunk = queueManifest("layer");
  (await manifests.next()).answer({ fragments: [] });
  await vi.waitFor(() => {
    expect(chunk.state).toBeLessThan(ChunkState.DOWNLOADING);
  });

  setBranch("layer", 7);
  const { searchParams } = (await manifests.next()).url;
  expect(searchParams.get("branch_id")).toBe("7");
  expect(searchParams.get("timestamp")).toBe(String(T1 / 1000));
});

test("a past manifest still loading when the branch changes is dropped", async () => {
  await layers().open([meshed("layer", T1)]);
  const chunk = queueManifest("layer");
  const onMain = await manifests.next();

  setBranch("layer", 7);
  await manifests.next();
  onMain.answer({ fragments: [`${PIECE}:0`] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(chunk.state).toBe(ChunkState.DOWNLOADING);
  // Unset until a manifest fills it.
  expect(chunk.fragmentIds).toBeUndefined();
});

async function layerBranch(name: string) {
  const source = drawnSource(name);
  worker.deliverToWorker();
  const workerSource = worker.counterpart<CalcadaMeshSource>(source);
  void workerSource.download(
    workerSource.getChunk(ROOT) as any,
    new AbortController().signal,
  );
  return (await manifests.next()).url.searchParams.get("branch_id");
}

test("layers with their own graph state each follow their own branch", async () => {
  const withState = (name: string, state: object) => ({
    name,
    timestamp: T1,
    source: {
      url: calcadaUrl("meshed"),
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

test("a retry from the previous branch does not start a second download", async () => {
  await layers().open([meshed("layer", T1)]);
  const chunk = queueManifest("layer");
  (await manifests.next()).fail();
  await vi.waitFor(() => {
    expect(chunk.state).toBeLessThan(ChunkState.DOWNLOADING);
  });

  setBranch("layer", 7);
  const { searchParams } = (await manifests.next()).url;
  expect(searchParams.get("branch_id")).toBe("7");
  // Longer than the wait before the first retry.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(manifests.received).toHaveLength(2);
  expect(chunk.state).toBe(ChunkState.DOWNLOADING);
});
