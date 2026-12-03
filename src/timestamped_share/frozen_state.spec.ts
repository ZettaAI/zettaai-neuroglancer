/**
 * @license
 * Copyright 2026 Zetta AI.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, expect, it } from "vitest";

import {
  freezeLayersInState,
  liveLayerNames,
  timestampedShareMessage,
  withoutEditSession,
} from "#src/timestamped_share/frozen_state.js";
import { frozenTimeFooterText } from "#src/timestamped_share/frozen_time_footer.js";

const NOW = Date.UTC(2026, 10, 27, 10, 15, 3);

function viewerState() {
  return {
    position: [1, 2, 3],
    layers: [
      { type: "segmentation", name: "calcada", source: "calcada://x" },
      { type: "segmentation", name: "graphene", source: "graphene://y" },
      { type: "image", name: "img", source: "precomputed://gs://b/img" },
      { type: "image", name: "plain", source: "precomputed://https://h/a" },
    ],
  };
}

describe("the time a link carries", () => {
  it("keeps its milliseconds, for graphs and for buckets", () => {
    const { state } = freezeLayersInState(
      viewerState(),
      [
        { name: "calcada", kind: "graph" },
        { name: "img", kind: "bucket" },
      ],
      NOW + 999,
    );
    const layers = state.layers as Record<string, unknown>[];
    expect(layers[0].timestamp).toBe(NOW + 999);
    expect(layers[2].versionTime).toBe("2026-11-27T10:15:03.999Z");
  });
});

describe("freezeLayersInState", () => {
  it("pins graph layers with `timestamp` and bucket layers with `versionTime`", () => {
    const { state, frozenLayerNames } = freezeLayersInState(
      viewerState(),
      [
        { name: "calcada", kind: "graph" },
        { name: "graphene", kind: "graph" },
        { name: "img", kind: "bucket" },
      ],
      NOW,
    );
    expect(state.layers).toEqual([
      {
        type: "segmentation",
        name: "calcada",
        source: "calcada://x",
        timestamp: NOW,
      },
      {
        type: "segmentation",
        name: "graphene",
        source: "graphene://y",
        timestamp: NOW,
      },
      {
        type: "image",
        name: "img",
        source: "precomputed://gs://b/img",
        versionTime: "2026-11-27T10:15:03Z",
      },
      { type: "image", name: "plain", source: "precomputed://https://h/a" },
    ]);
    expect(state.position).toEqual([1, 2, 3]);
    expect(frozenLayerNames).toEqual(["calcada", "graphene", "img"]);
  });

  it("keeps a time the user already chose", () => {
    const input = viewerState();
    input.layers[0] = { ...input.layers[0], timestamp: 1000 } as never;
    input.layers[2] = {
      ...input.layers[2],
      versionTime: "2026-01-01T00:00:00Z",
    } as never;
    const { state, frozenLayerNames } = freezeLayersInState(
      input,
      [
        { name: "calcada", kind: "graph" },
        { name: "img", kind: "bucket" },
      ],
      NOW,
    );
    const layers = state.layers as Record<string, unknown>[];
    expect(layers[0].timestamp).toBe(1000);
    expect(layers[2].versionTime).toBe("2026-01-01T00:00:00Z");
    expect(frozenLayerNames).toEqual(["calcada", "img"]);
  });

  it("keeps the times in a layer's urls, and adds none", () => {
    const pinned = "gs://b/v/|versioned:@2026-01-01T00:00:00Z/|precomputed:";
    const layers = [
      { name: "pinned", source: pinned },
      {
        name: "with annotations",
        source: [{ url: pinned }, "local://annotations"],
      },
    ];
    const { state, frozenLayerNames } = freezeLayersInState(
      { layers },
      layers.map(({ name }) => ({ name, kind: "bucket" as const })),
      NOW,
    );
    expect(state.layers).toEqual(layers);
    expect(frozenLayerNames).toEqual(["pinned", "with annotations"]);
  });

  it("leaves the viewer's own state untouched", () => {
    const input = viewerState();
    const before = JSON.stringify(input);
    freezeLayersInState(input, [{ name: "calcada", kind: "graph" }], NOW);
    expect(JSON.stringify(input)).toBe(before);
  });

  it("returns the state as is when it has no layer list", () => {
    const input = { position: [0, 0, 0] };
    const result = freezeLayersInState(
      input,
      [{ name: "calcada", kind: "graph" }],
      NOW,
    );
    expect(result.state).toBe(input);
    expect(result.frozenLayerNames).toEqual([]);
  });
});

describe("timestampedShareMessage", () => {
  it("names the frozen layers", () => {
    expect(timestampedShareMessage(["calcada", "img"], NOW)).toMatch(
      /^Timestamped share link copied to clipboard\. Frozen: calcada, img, at /,
    );
  });

  it("says the link is plain when nothing could be frozen", () => {
    expect(timestampedShareMessage([], NOW)).toMatch(/so it is a plain link/);
  });
});

describe("what a timestamped link does not freeze", () => {
  it("lists every layer that will show current data", () => {
    const state = {
      layers: [
        { name: "calcada", source: "calcada://x" },
        {
          name: "linked calcada",
          source: "calcada://y",
          linkedSegmentationGroup: "calcada",
        },
        {
          name: "linked volume",
          source: "precomputed://https://h/v",
          linkedSegmentationGroup: "calcada",
        },
        { name: "still loading", source: "graphene://z" },
        { name: "own time", source: "graphene://z", timestamp: 1000 },
        { name: "annotations", source: { url: "local://annotations" } },
      ],
    };
    const live = liveLayerNames(state, ["calcada"]);
    expect(live).toEqual(["linked volume", "still loading"]);
    expect(timestampedShareMessage(["calcada"], NOW, live)).toContain(
      "Not frozen, will show current data: linked volume, still loading.",
    );
  });

  it("names the layers, and what to do, when nothing was frozen", () => {
    const message = timestampedShareMessage([], NOW, ["calcada", "img"]);
    expect(message).toContain("It will show current data: calcada, img.");
    expect(message).toContain("still loading");
    expect(message).toContain("share again");
    expect(message).not.toContain("No layer can be frozen");
  });

  it("does not list layers whose every source url has a version time", () => {
    const pinned = "gs://b/v/|versioned:@2026-11-10T12:00:00Z/|precomputed:";
    const state = {
      layers: [
        { name: "pinned", source: pinned },
        { name: "pinned object", source: [{ url: pinned }] },
        { name: "partly pinned", source: [pinned, "gs://b/m/|precomputed:"] },
        { name: "current", source: "gs://b/v/|versioned:|precomputed:" },
      ],
    };
    expect(liveLayerNames(state, [])).toEqual(["partly pinned", "current"]);
  });

  it("lists a layer with a version time if one of its sources cannot use it", () => {
    const versionTime = "2026-11-10T12:00:00Z";
    const bucket = "precomputed://gs://b/v";
    const state = {
      layers: [
        { name: "bucket", source: bucket, versionTime },
        { name: "and local", source: [bucket, "local://a"], versionTime },
        {
          name: "and server",
          source: [bucket, { url: "precomputed://https://h/v" }],
          versionTime,
        },
        {
          name: "and other format",
          source: [bucket, "gs://b/i.zarr/|zarr3:"],
          versionTime,
        },
      ],
    };
    expect(liveLayerNames(state, [])).toEqual([
      "and server",
      "and other format",
    ]);
  });

  it("says a layer that had a time keeps it", () => {
    expect(timestampedShareMessage(["calcada"], NOW)).toContain(
      ", or at its own time if a layer already had one.",
    );
  });

  it("warns about no part of a layer, and names no live layers when there are none", () => {
    const message = timestampedShareMessage(["calcada"], NOW);
    expect(message).not.toMatch(/skeleton|graphene|another time/i);
    expect(message).not.toContain("Not frozen");
  });
});

describe("withoutEditSession", () => {
  it("drops the session, keeps preferences and leaves the input alone", () => {
    const state = {
      layers: [],
      editSession: { layers: ["img"] },
      editPreferences: { size: 3 },
    };
    expect(withoutEditSession(state)).toEqual({
      layers: [],
      editPreferences: { size: 3 },
    });
    expect(state.editSession).toEqual({ layers: ["img"] });
  });
});

describe("frozenTimeFooterText", () => {
  it("is hidden while every layer shows current data", () => {
    expect(frozenTimeFooterText([])).toBeUndefined();
  });

  it("shows one time for layers frozen together", () => {
    const text = frozenTimeFooterText([
      { name: "calcada", time: NOW },
      { name: "img", time: NOW },
    ]);
    expect(text).toMatch(
      /^Timestamped at: .+ — not the latest data \(calcada, img\)\.$/,
    );
  });

  it("lists each layer's time when they differ", () => {
    const text = frozenTimeFooterText([
      { name: "calcada", time: NOW },
      { name: "img", time: NOW - 60_000 },
    ]);
    expect(text).toMatch(
      /^Layers at a past time: calcada \(.+\), img \(.+\) — not the latest data\.$/,
    );
  });
});
