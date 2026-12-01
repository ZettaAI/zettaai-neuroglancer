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

import { beforeEach, expect, test } from "vitest";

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
