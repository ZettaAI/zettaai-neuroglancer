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
 * Which voxels and piece -> root tables Calcada layers ask for (TM-485): from
 * the link or the time picker, through the real layers and `getSources`, to
 * the requests the chunk worker's `download` makes.
 */

import { describe, expect, test, vi } from "vitest";

import { CalcadaVolumeChunkSource as WorkerChunkSource } from "#src/datasource/calcada/backend.js";
import type { VolumeChunkSource } from "#src/sliceview/volume/frontend.js";
import {
  calcadaUrl,
  FAKE_SERVER_OTHER_ADDRESS,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

const T1 = Date.UTC(2026, 9, 1);
const T2 = Date.UTC(2026, 10, 1);

const layers = segmentationLayersFixture();

interface ChunkParameters {
  url: string;
  timestampMs: number;
  generation: number;
  lutRevision: number;
}

function parametersOf(source: VolumeChunkSource) {
  return (source as unknown as { parameters: ChunkParameters }).parameters;
}

/** The requests the chunk worker makes for one chunk of `source`. */
async function chunkRequests(source: VolumeChunkSource) {
  const requested: URL[] = [];
  const fetchOkImpl = async (url: string) => {
    requested.push(new URL(url));
    return new Response(new ArrayBuffer(0));
  };
  const { url } = parametersOf(source);
  const workerSource = Object.create(WorkerChunkSource.prototype);
  Object.assign(workerSource, {
    parameters: parametersOf(source),
    kvStore: { store: { baseUrl: url, fetchOkImpl }, path: "" },
    lutSource: { baseUrl: url, fetchOkImpl },
    chunkDecoder: async () => {},
    computeChunkBounds: () => [0, 0, 0],
  });
  await workerSource.download(
    { chunkDataSize: [64, 64, 64] },
    new AbortController().signal,
  );
  const lut = requested.find((request) => request.searchParams.has("lut_only"));
  const voxels = requested.find((request) => request !== lut);
  expect(requested).toHaveLength(2);
  return { voxels: voxels!.searchParams, lut: lut!.searchParams };
}

/** `_g` of the layer's voxel and table requests, which must agree. */
async function refreshNumber(name: string) {
  const { voxels, lut } = await chunkRequests(layers().chunkSource(name));
  expect(lut.get("_g")).toBe(voxels.get("_g"));
  return Number(voxels.get("_g") ?? 0);
}

/** The graph connection of a group's root layer. */
function connection(name: string) {
  return layers().layer(name).graphConnection.value as unknown as {
    refreshChunkSources(): void;
    refetchChunkPixels(): void;
  };
}

async function chooseTime(name: string, timestamp: number | undefined) {
  const updates = layers().countSourceUpdates(name);
  layers().setTime(name, timestamp);
  await vi.waitFor(() => expect(updates()).toBeGreaterThan(0));
  return layers().chunkSource(name);
}

// First in the file: `_g` counts refreshes since the page was opened.
test("a link's first requests carry its time and no _g", async () => {
  await layers().open([
    { name: "frozen", source: calcadaUrl("graph"), timestamp: T1 },
  ]);
  const { voxels, lut } = await chunkRequests(layers().chunkSource("frozen"));
  expect(Object.fromEntries(voxels)).toEqual({ timestamp: String(T1 / 1000) });
  expect(Object.fromEntries(lut)).toEqual({
    lut_only: "true",
    timestamp: String(T1 / 1000),
  });
});

test("a link's milliseconds reach the server", async () => {
  await layers().open([
    { name: "frozen", source: calcadaUrl("graph"), timestamp: T1 + 999 },
  ]);
  const { voxels, lut } = await chunkRequests(layers().chunkSource("frozen"));
  expect(voxels.get("timestamp")).toBe(`${T1 / 1000}.999`);
  expect(lut.get("timestamp")).toBe(`${T1 / 1000}.999`);
});

test("a live layer's requests carry no time, and lutRevision is never sent", async () => {
  await layers().open([{ name: "live", source: calcadaUrl("graph") }]);
  connection("live").refreshChunkSources();
  const { voxels, lut } = await chunkRequests(layers().chunkSource("live"));
  expect([...voxels.keys()]).toEqual(["_g"]);
  expect([...lut.keys()]).toEqual(["lut_only", "_g"]);
});

describe("going back to a time already viewed", () => {
  test.each([
    { path: "T1 -> T2 -> T1", start: T1, between: T2 },
    { path: "live -> T -> live", start: undefined, between: T1 },
  ])(
    "$path: new sources and a new _g each time",
    async ({ start, between }) => {
      await layers().open([
        { name: "layer", source: calcadaUrl("graph"), timestamp: start },
      ]);
      const sources = [layers().chunkSource("layer")];
      sources.push(await chooseTime("layer", between));
      sources.push(await chooseTime("layer", start));

      expect(sources.map((source) => parametersOf(source).timestampMs)).toEqual(
        [start ?? 0, between, start ?? 0],
      );
      expect(new Set(sources).size).toBe(3);
      const numbers = sources.map((source) => parametersOf(source).generation);
      expect(numbers[1]).toBeGreaterThan(numbers[0]);
      expect(numbers[2]).toBeGreaterThan(numbers[1]);
    },
  );
});

test("two groups on one data source each read their own time", async () => {
  await layers().open([
    { name: "live", source: calcadaUrl("graph") },
    { name: "frozen", source: calcadaUrl("graph"), timestamp: T1 },
  ]);
  expect(layers().renderLayer("live").multiscaleSource).toBe(
    layers().renderLayer("frozen").multiscaleSource,
  );

  const live = layers().chunkSource("live");
  const frozen = layers().chunkSource("frozen");
  expect((await chunkRequests(live)).lut.has("timestamp")).toBe(false);
  expect((await chunkRequests(frozen)).lut.get("timestamp")).toBe(
    String(T1 / 1000),
  );

  const later = await chooseTime("live", T2);
  expect(parametersOf(later).timestampMs).toBe(T2);
  expect(parametersOf(layers().chunkSource("frozen")).timestampMs).toBe(T1);
});

test("two groups at the same time do not share chunk sources", async () => {
  await layers().open([
    { name: "first", source: calcadaUrl("graph"), timestamp: T1 },
    { name: "second", source: calcadaUrl("graph"), timestamp: T1 },
  ]);
  const first = layers().chunkSource("first");
  const second = layers().chunkSource("second");
  expect(second).not.toBe(first);
  expect(parametersOf(second).lutRevision).not.toBe(
    parametersOf(first).lutRevision,
  );
});

test("re-reading the pixels changes _g but keeps the LUT revision", async () => {
  await layers().open([{ name: "layer", source: calcadaUrl("graph") }]);
  const before = parametersOf(layers().chunkSource("layer"));
  connection("layer").refetchChunkPixels();
  const refetched = parametersOf(layers().chunkSource("layer"));
  connection("layer").refreshChunkSources();
  const refreshed = parametersOf(layers().chunkSource("layer"));

  expect(before.lutRevision).toBeGreaterThan(0);
  expect(refetched.generation).toBe(before.generation + 1);
  expect(refetched.lutRevision).toBe(before.lutRevision);
  expect(refreshed.generation).toBe(refetched.generation + 1);
  expect(refreshed.lutRevision).toBeGreaterThan(refetched.lutRevision);
});

describe("_g is one number for the whole page", () => {
  test.each([
    { whose: "the root's data source", table: "graph" },
    { whose: "a data source of its own", table: "other" },
  ])(
    "a layer unlinked after a refresh keeps it, on $whose",
    async ({ table }) => {
      await layers().open([
        { name: "root", source: calcadaUrl("graph") },
        {
          name: "linked",
          source: calcadaUrl(table),
          linkedSegmentationGroup: "root",
        },
      ]);
      connection("root").refreshChunkSources();
      const current = await refreshNumber("root");
      expect(current).toBeGreaterThan(0);

      layers().layer("linked").displayState.linkedSegmentationGroup.isolate();
      expect(await refreshNumber("linked")).toBe(current);
    },
  );

  test("groups refreshed in turn never repeat it", async () => {
    await layers().open([
      { name: "first", source: calcadaUrl("graph") },
      { name: "second", source: calcadaUrl("other") },
    ]);
    const numbers: number[] = [];
    for (const name of ["first", "second", "first", "second"]) {
      connection(name).refreshChunkSources();
      numbers.push(await refreshNumber(name));
    }
    const [start] = numbers;
    expect(numbers).toEqual([start, start + 1, start + 2, start + 3]);
  });

  test("a group not refreshed yet uses it, also at another address", async () => {
    await layers().open([
      { name: "refreshed", source: calcadaUrl("graph") },
      {
        name: "other address",
        source: calcadaUrl("graph", FAKE_SERVER_OTHER_ADDRESS),
      },
    ]);
    expect(layers().renderLayer("other address").multiscaleSource).not.toBe(
      layers().renderLayer("refreshed").multiscaleSource,
    );
    connection("refreshed").refreshChunkSources();
    const current = await refreshNumber("refreshed");
    expect(await refreshNumber("other address")).toBe(current);
  });

  test("a layer opened after another group's refresh uses it", async () => {
    await layers().open([{ name: "refreshed", source: calcadaUrl("graph") }]);
    connection("refreshed").refreshChunkSources();
    const current = await refreshNumber("refreshed");

    await layers().add({ name: "new", source: calcadaUrl("other") });
    expect(await refreshNumber("new")).toBe(current);
  });
});
