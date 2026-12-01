/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/** The footer with the time stays in view under messages and tool panels. */

import "#src/status.css";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { LayerManager } from "#src/layer/index.js";
import { StatusMessage } from "#src/status.js";
import { mountFrozenTimeFooter } from "#src/timestamped_share/frozen_time_footer.js";
import { RefCounted } from "#src/util/disposable.js";
import { NullarySignal } from "#src/util/signal.js";

let page: HTMLElement;
let footer: HTMLElement;
let owner: RefCounted;
let message: StatusMessage;
let changed: NullarySignal;
let time: number | undefined;

beforeEach(() => {
  // The viewer's layout: it fills the window, the footer is its last row.
  page = document.createElement("div");
  page.style.cssText =
    "position:fixed;inset:0;display:flex;flex-direction:column";
  const panels = document.createElement("div");
  panels.style.flex = "1";
  footer = document.createElement("div");
  footer.style.flex = "none";
  page.append(panels, footer);
  document.body.appendChild(page);

  time = Date.UTC(2026, 9, 1);
  const layerManager = {
    get managedLayers() {
      return [
        {
          name: "img",
          archived: false,
          layer: { versionTime: { value: time } },
        },
      ];
    },
  } as unknown as LayerManager;
  owner = new RefCounted();
  changed = new NullarySignal();
  mountFrozenTimeFooter(footer, layerManager, changed, owner);
  message = new StatusMessage();
  message.setText("A message");
});

afterEach(() => {
  message.dispose();
  if (!owner.wasDisposed) owner.dispose();
  page.remove();
});

const messageBottom = () => message.element.getBoundingClientRect().bottom;

it("a message ends where the footer starts", async () => {
  await vi.waitFor(() =>
    expect(footer.getBoundingClientRect().height).toBeGreaterThan(0),
  );
  await vi.waitFor(() =>
    expect(messageBottom()).toBeLessThanOrEqual(
      footer.getBoundingClientRect().top + 1,
    ),
  );
  const { left, top, height } = footer.getBoundingClientRect();
  const seen = document.elementFromPoint(left + 20, top + height / 2);
  expect(footer.contains(seen)).toBe(true);
});

it("messages go back to the bottom when the footer goes", async () => {
  time = undefined;
  changed.dispatch();
  await vi.waitFor(() => expect(footer.getBoundingClientRect().height).toBe(0));
  await vi.waitFor(() =>
    expect(Math.round(messageBottom())).toBe(window.innerHeight),
  );
});

it("messages go back to the bottom when the viewer goes", async () => {
  await vi.waitFor(() =>
    expect(messageBottom()).toBeLessThan(window.innerHeight - 5),
  );
  owner.dispose();
  expect(Math.round(messageBottom())).toBe(window.innerHeight);
});
