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
 * Each segmentation layer asks its data source for the graph view of its own
 * group (TM-485): real layers, groups, links and `getSources`.
 */

import { describe, expect, test, vi } from "vitest";

import type { VolumeSourceOptions } from "#src/sliceview/volume/base.js";
import type { VolumeChunkSource } from "#src/sliceview/volume/frontend.js";
import {
  calcadaUrl,
  precomputedUrl,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

const T1 = Date.UTC(2026, 9, 1);
const T2 = Date.UTC(2026, 10, 1);

const layers = segmentationLayersFixture();

/** The graph view the layer's render layer passes to its data source. */
function passedGraphView(name: string) {
  const { multiscaleSource } = layers().renderLayer(name);
  const getSources = vi.spyOn(multiscaleSource, "getSources");
  layers().chunkSource(name);
  const [options] = getSources.mock.lastCall as [VolumeSourceOptions];
  getSources.mockRestore();
  return options.graphView;
}

function timeOf(source: VolumeChunkSource) {
  return (source as unknown as { parameters: { timestampMs: number } })
    .parameters.timestampMs;
}

async function chooseTime(
  root: string,
  timestamp: number | undefined,
  shownBy = root,
) {
  const updates = layers().countSourceUpdates(shownBy);
  layers().setTime(root, timestamp);
  await vi.waitFor(() => expect(updates()).toBeGreaterThan(0));
}

function linkedGroup(name: string) {
  return layers().layer(name).displayState.linkedSegmentationGroup;
}

describe("linked layers", () => {
  test("pass the same graph view as their root", async () => {
    await layers().open([
      { name: "root", source: calcadaUrl("graph"), timestamp: T1 },
      {
        name: "linked",
        source: calcadaUrl("graph"),
        linkedSegmentationGroup: "root",
      },
    ]);
    expect(passedGraphView("root")?.timestamp).toBe(T1);
    expect(passedGraphView("linked")).toEqual(passedGraphView("root"));
  });

  test("with a data source of their own follow T1 -> T2 -> T1", async () => {
    await layers().open([
      { name: "root", source: calcadaUrl("graph"), timestamp: T1 },
      {
        name: "linked",
        source: calcadaUrl("other"),
        linkedSegmentationGroup: "root",
      },
    ]);
    const sources = [layers().chunkSource("linked")];
    for (const time of [T2, T1]) {
      await chooseTime("root", time, "linked");
      sources.push(layers().chunkSource("linked"));
    }
    expect(sources.map(timeOf)).toEqual([T1, T2, T1]);
    expect(new Set(sources).size).toBe(3);
  });

  test("with a data source of their own re-read their pixels", async () => {
    await layers().open([
      { name: "root", source: calcadaUrl("graph") },
      {
        name: "linked",
        source: calcadaUrl("other"),
        linkedSegmentationGroup: "root",
      },
    ]);
    const before = layers().chunkSource("linked");
    const updates = layers().countSourceUpdates("linked");
    (
      layers().layer("root").graphConnection.value as unknown as {
        refetchChunkPixels(): void;
      }
    ).refetchChunkPixels();
    expect(updates()).toBe(1);
    expect(layers().chunkSource("linked") === before).toBe(false);
  });

  test("take the view of the group they join, and their own when unlinked", async () => {
    await layers().open([
      { name: "frozen", source: calcadaUrl("graph"), timestamp: T1 },
      { name: "other", source: calcadaUrl("graph"), timestamp: T2 },
      { name: "moving", source: calcadaUrl("graph") },
    ]);
    expect(passedGraphView("moving")?.timestamp).toBe(undefined);

    linkedGroup("moving").linkByName("frozen");
    expect(passedGraphView("moving")).toEqual(passedGraphView("frozen"));
    expect(timeOf(layers().chunkSource("moving"))).toBe(T1);

    linkedGroup("moving").linkByName("other");
    expect(passedGraphView("moving")).toEqual(passedGraphView("other"));
    expect(timeOf(layers().chunkSource("moving"))).toBe(T2);

    linkedGroup("moving").isolate();
    expect(passedGraphView("moving")?.timestamp).toBe(T2);
    expect(passedGraphView("moving")?.lutRevision).not.toBe(
      passedGraphView("other")?.lutRevision,
    );
    await chooseTime("other", T1);
    expect(timeOf(layers().chunkSource("moving"))).toBe(T2);
  });

  // Unlinking replaces the layer's own LUT with a copy of the group's, so
  // sources cached from before must not be used again.
  test("get a new LUT revision every time they are unlinked", async () => {
    await layers().open([
      { name: "root", source: calcadaUrl("graph"), timestamp: T1 },
      { name: "layer", source: calcadaUrl("graph"), timestamp: T1 },
    ]);
    const revisions = [passedGraphView("layer")?.lutRevision];
    for (let i = 0; i < 2; ++i) {
      linkedGroup("layer").linkByName("root");
      linkedGroup("layer").isolate();
      revisions.push(passedGraphView("layer")?.lutRevision);
    }
    expect(new Set(revisions).size).toBe(3);
  });
});

describe("the parts of a graph view", () => {
  test("a LUT clear changes lutRevision only", async () => {
    await layers().open([{ name: "layer", source: calcadaUrl("graph") }]);
    const before = passedGraphView("layer")!;
    (
      layers().layer("layer").graphConnection.value as unknown as {
        refreshChunkSources(): void;
      }
    ).refreshChunkSources();
    const after = passedGraphView("layer")!;
    expect(after.lutRevision).toBeGreaterThan(before.lutRevision);
    expect(after.viewChange).toBe(before.viewChange);
  });

  test("choosing a time or a branch changes viewChange", async () => {
    await layers().open([{ name: "layer", source: calcadaUrl("graph") }]);
    const changes = [passedGraphView("layer")!.viewChange];
    await chooseTime("layer", T1);
    changes.push(passedGraphView("layer")!.viewChange);
    const graph = layers().layer("layer").graphConnection.value!
      .graph as unknown as { branchId: { value: number } };
    graph.branchId.value = 7;
    changes.push(passedGraphView("layer")!.viewChange);
    expect(new Set(changes).size).toBe(3);
  });

  test("only the timestamp is saved", async () => {
    const group = () =>
      layers().layer("layer").displayState.segmentationGroupState.value;
    await layers().open([
      { name: "layer", source: calcadaUrl("graph"), timestamp: T1 },
    ]);
    const saved = () => JSON.parse(JSON.stringify(group().toJSON()));
    expect(saved()).toEqual({ segments: [], timestamp: T1 });
    await chooseTime("layer", T2);
    expect(saved()).toEqual({ segments: [], timestamp: T2 });
  });
});

describe("ordinary segmentation layers", () => {
  test("keep their chunk source, whatever the group's time", async () => {
    await layers().open([
      { name: "ordinary", source: precomputedUrl("volume") },
      { name: "root", source: calcadaUrl("graph") },
      {
        name: "linked ordinary",
        source: precomputedUrl("volume"),
        linkedSegmentationGroup: "root",
      },
    ]);
    const before = layers().chunkSource("ordinary");
    expect(layers().chunkSource("linked ordinary") === before).toBe(true);

    layers().setTime("ordinary", T1);
    await chooseTime("root", T1);
    expect(layers().chunkSource("ordinary") === before).toBe(true);
    expect(layers().chunkSource("linked ordinary") === before).toBe(true);
  });
});
