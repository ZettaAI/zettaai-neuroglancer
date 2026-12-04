/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/** The clock on the tab of a layer viewed at a past bucket version. */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { NgSessionLockAdapter } from "#src/editing/adapters/ng_session_lock.js";
import { StatusMessage } from "#src/status.js";
import { makeLayerVersionTimeIcon } from "#src/ui/layer_version_time_icon.js";
import { RefCounted } from "#src/util/disposable.js";
import {
  calcadaUrl,
  precomputedUrl,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

const T1 = Date.UTC(2026, 9, 1);

const layers = segmentationLayersFixture();
let owner: RefCounted;

beforeEach(() => {
  owner = new RefCounted();
});

afterEach(() => {
  owner.dispose();
  vi.restoreAllMocks();
});

async function open(specification: Record<string, unknown> = {}) {
  await layers().open([
    { name: "bucket", source: precomputedUrl("volume"), ...specification },
  ]);
  const layer = layers().layer("bucket");
  const icon = makeLayerVersionTimeIcon(layer.managedLayer, owner);
  return { layer, icon, shown: () => icon.style.display !== "none" };
}

test("is hidden on current data", async () => {
  const { shown } = await open();
  expect(shown()).toBe(false);
});

test("is shown for a layer opened at a past version, with its time", async () => {
  const { icon, shown } = await open({ versionTime: "2026-10-01T00:00:00Z" });
  expect(shown()).toBe(true);
  expect(icon.textContent).toBe("🕘");
  expect(icon.title).toContain(String(new Date(T1)));
  expect(icon.title).toContain("Click to return to current data");
});

test("follows the time chosen in Version history", async () => {
  const { layer, icon, shown } = await open();
  layer.versionTime.value = T1;
  expect(shown()).toBe(true);
  layer.versionTime.value = T1 + 60_000;
  expect(icon.title).toContain(String(new Date(T1 + 60_000)));
  layer.versionTime.value = undefined;
  expect(shown()).toBe(false);
});

test("a graph time alone leaves it hidden: the graph has its own clock", async () => {
  await layers().open([
    { name: "graph", source: calcadaUrl("graph"), timestamp: T1 },
  ]);
  const icon = makeLayerVersionTimeIcon(
    layers().layer("graph").managedLayer,
    owner,
  );
  expect(icon.style.display).toBe("none");
});

describe("a click", () => {
  function click(icon: HTMLElement) {
    const tab = document.createElement("div");
    const toggleVisibility = vi.fn();
    tab.addEventListener("click", toggleVisibility);
    tab.appendChild(icon);
    icon.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    return toggleVisibility;
  }

  test("returns the layer to current data, and does not hide it", async () => {
    const { layer, icon, shown } = await open({
      versionTime: "2026-10-01T00:00:00Z",
    });
    expect(click(icon)).not.toHaveBeenCalled();
    expect(layer.versionTime.value).toBeUndefined();
    expect(shown()).toBe(false);
  });

  test("changes nothing while an edit session holds the layer", async () => {
    const message = vi
      .spyOn(StatusMessage, "showTemporaryMessage")
      .mockReturnValue(undefined as any);
    const { layer, icon, shown } = await open({
      versionTime: "2026-10-01T00:00:00Z",
    });
    const sessionLock = new NgSessionLockAdapter();
    sessionLock.setActiveSession({
      sessionId: "session" as any,
      sessionLayerIds: new Set(["bucket"]) as any,
    });
    layers().list.editSessionHost = { sessionLock };
    click(icon);
    expect(layer.versionTime.value).toBe(T1);
    expect(shown()).toBe(true);
    expect(message.mock.calls[0][0]).toMatch(/locked by the active edit/);
  });
});

test("stops following the layer once its tab is gone", async () => {
  const { layer, shown } = await open();
  owner.dispose();
  layer.versionTime.value = T1;
  expect(shown()).toBe(false);
  owner = new RefCounted();
});
