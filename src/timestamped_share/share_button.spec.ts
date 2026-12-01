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
 * The share buttons (TM-485): what a click sends to the state server, and what
 * the person is told. The layers are real; every server is fake.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { StateShare } from "#src/datasource/state_share.js";
import { StatusMessage } from "#src/status.js";
import type { Viewer } from "#src/viewer.js";
import {
  calcadaUrl,
  precomputedUrl,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

vi.hoisted(() => {
  (globalThis as any).STATE_SERVERS = {
    fake: { url: "https://segmentation.test/state" },
  };
});

const CLICKED_AT = Date.UTC(2026, 10, 27, 10, 15, 3) + 900;
const CHOSEN_BEFORE = Date.UTC(2026, 9, 1);

const posted: any[] = [];

const layers = segmentationLayersFixture({
  override: (url, init) => {
    if (url.pathname === "/state") {
      posted.push(JSON.parse(init!.body as string));
      return Promise.resolve(
        Response.json("https://segmentation.test/state/1"),
      );
    }
    // A data source that never finishes loading.
    if (url.pathname.includes("/table/slow/")) return new Promise(() => {});
    return undefined;
  },
});

const writeText = vi.fn<(link: string) => Promise<void>>();
let messages: string[];
let share: StateShare;
let sharedState: () => Record<string, any>;

beforeEach(async () => {
  posted.length = 0;
  messages = [];
  writeText.mockReset().mockResolvedValue(undefined);
  vi.spyOn(Date, "now").mockReturnValue(CLICKED_AT);
  vi.spyOn(StatusMessage, "showTemporaryMessage").mockImplementation(
    (message: string) => {
      messages.push(message);
      return undefined as any;
    },
  );
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  await layers().open([
    { name: "calcada", source: calcadaUrl("graph") },
    {
      name: "linked",
      source: calcadaUrl("other"),
      linkedSegmentationGroup: "calcada",
    },
    {
      name: "earlier",
      source: calcadaUrl("graph"),
      timestamp: CHOSEN_BEFORE,
    },
    { name: "plain", source: precomputedUrl("volume") },
  ]);
  const { list } = layers();
  sharedState = () => ({
    layers: list.toJSON(),
    editSession: { layers: ["plain"] },
    editPreferences: { brushSize: 3 },
  });
  share = new StateShare({
    layerManager: list.layerManager,
    dataSourceProvider: list.dataSourceProviderRegistry,
    state: { toJSON: () => sharedState() },
  } as unknown as Viewer);
});

afterEach(() => {
  share.dispose();
  vi.restoreAllMocks();
  delete (navigator as any).clipboard;
});

function click(button: HTMLElement, shiftKey = false) {
  button.dispatchEvent(new MouseEvent("click", { shiftKey }));
}

async function shared() {
  await vi.waitFor(() => expect(messages).toHaveLength(1));
  expect(posted).toHaveLength(1);
  const [state] = posted;
  return {
    state,
    layer: (name: string) =>
      state.layers.find((layer: { name: string }) => layer.name === name),
  };
}

describe.each([
  { how: "Timestamped share", press: () => click(share.timestampedButton) },
  { how: "Shift+Share", press: () => click(share.button, true) },
])("$how", ({ press }) => {
  test("saves the click's time, to the millisecond", async () => {
    press();
    const { layer } = await shared();
    expect(layer("calcada").timestamp).toBe(CLICKED_AT);
    expect(layer("earlier").timestamp).toBe(CHOSEN_BEFORE);
    expect(layer("plain").timestamp).toBeUndefined();
    expect(layer("plain").versionTime).toBeUndefined();
  });

  test("drops the edit session from the copy only", async () => {
    press();
    const { state } = await shared();
    expect(state.editSession).toBeUndefined();
    expect(state.editPreferences).toEqual({ brushSize: 3 });
    expect(sharedState().editSession).toEqual({ layers: ["plain"] });
  });
});

test("the button's hint is the short styled one, not the browser's own", () => {
  const { timestampedButton } = share;
  expect(timestampedButton.title).toBe("");
  const [summary, ...details] = (
    timestampedButton.getAttribute("data-tooltip") ?? ""
  ).split("\n");
  expect(summary).toBe("Copy a link with the current time");
  expect(details.join(" ")).toContain("Shift+click on Share");
  expect(details.join(" ")).toContain("Skeletons and graphene 3D may differ");
  for (const line of [summary, ...details]) {
    expect(line.length).toBeLessThanOrEqual(45);
  }
});

test("the viewer itself stays live", async () => {
  click(share.timestampedButton);
  await shared();
  const { timestamp } =
    layers().layer("calcada").displayState.segmentationGroupState.value;
  expect(timestamp.value).toBeUndefined();
});

test("the message names what is not frozen, also a layer still loading", async () => {
  layers().list.restoreState([
    { type: "segmentation", name: "calcada", source: calcadaUrl("graph") },
    { type: "segmentation", name: "slow", source: calcadaUrl("slow") },
    { type: "segmentation", name: "plain", source: precomputedUrl("volume") },
  ]);
  await vi.waitFor(() => layers().renderLayer("calcada"));
  click(share.timestampedButton);
  const { layer } = await shared();
  expect(layer("slow").timestamp).toBeUndefined();
  expect(messages[0]).toContain("calcada frozen at");
  expect(messages[0]).toContain(
    "Not frozen, will show current data: slow, plain.",
  );
  expect(messages[0]).toContain("Skeletons and graphene meshes");
});

test("the message names the only layer when it is still loading", async () => {
  layers().list.restoreState([
    { type: "segmentation", name: "slow", source: calcadaUrl("slow") },
  ]);
  click(share.timestampedButton);
  const { layer } = await shared();
  expect(layer("slow").timestamp).toBeUndefined();
  expect(messages[0]).toContain("It will show current data: slow.");
  expect(messages[0]).toContain("share again");
});

test("the message counts a linked layer's time as its group's", async () => {
  click(share.timestampedButton);
  await shared();
  expect(messages[0]).toContain("Not frozen, will show current data: plain.");
});

test("a link that could not be copied is an error, not a success", async () => {
  writeText.mockRejectedValue(new Error("denied"));
  click(share.timestampedButton);
  await shared();
  expect(messages).toEqual([
    "The share link was created but could not be copied to the clipboard. Try again.",
  ]);
});

test("the ordinary Share sends the state as it is", async () => {
  click(share.button);
  const { state } = await shared();
  expect(state).toEqual(JSON.parse(JSON.stringify(sharedState())));
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(messages).toEqual(["Share link copied to clipboard"]);
});
