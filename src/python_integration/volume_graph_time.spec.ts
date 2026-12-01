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
 * Volumes read from Python (`viewer.volume(...)`) come from the graph view the
 * layer shows (TM-485).
 */

import { expect, test, vi } from "vitest";

import { VolumeRequestHandler } from "#src/python_integration/volume.js";
import type { SliceViewSingleResolutionSource } from "#src/sliceview/frontend.js";
import type { VolumeChunkSource } from "#src/sliceview/volume/frontend.js";
import type { Viewer } from "#src/viewer.js";
import {
  calcadaUrl,
  precomputedUrl,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

const T1 = Date.UTC(2026, 9, 1);

const layers = segmentationLayersFixture();

/** The chunk source a Python volume request for the layer reads from. */
async function sourceReadFromPython(name: string): Promise<VolumeChunkSource> {
  const { multiscaleSource } = layers().renderLayer(name);
  const getSources = vi.spyOn(multiscaleSource, "getSources");
  const handler = new VolumeRequestHandler({
    layerManager: layers().list.layerManager,
  } as unknown as Viewer);
  const answered = vi.fn();
  handler.sendVolumeInfoResponseRequested.add(answered);
  handler.requestState.restoreState([
    { id: "request", layer: name, kind: "volume_info" },
  ]);
  await vi.waitFor(() => expect(answered).toHaveBeenCalledOnce());
  expect(answered.mock.lastCall![1]).not.toHaveProperty("error");
  handler.dispose();
  const [orientations] = getSources.mock.results.map(
    (result) =>
      result.value as SliceViewSingleResolutionSource<VolumeChunkSource>[][],
  );
  getSources.mockRestore();
  return orientations[0][0].chunkSource;
}

function parametersOf(source: VolumeChunkSource) {
  return (source as unknown as { parameters: Record<string, unknown> })
    .parameters;
}

test("a frozen layer is read at its time, with the view it shows", async () => {
  await layers().open([
    { name: "frozen", source: calcadaUrl("graph"), timestamp: T1 },
    {
      name: "linked",
      source: calcadaUrl("other"),
      linkedSegmentationGroup: "frozen",
    },
  ]);
  for (const name of ["frozen", "linked"]) {
    const read = parametersOf(await sourceReadFromPython(name));
    expect(read.timestampMs).toBe(T1);
    expect(read).toEqual(parametersOf(layers().chunkSource(name)));
  }
});

test("an ordinary segmentation layer is read as before", async () => {
  await layers().open([{ name: "layer", source: precomputedUrl("volume") }]);
  expect(parametersOf(await sourceReadFromPython("layer"))).toEqual(
    parametersOf(layers().chunkSource("layer")),
  );
});
