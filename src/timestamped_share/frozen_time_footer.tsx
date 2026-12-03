/** @jsxImportSource react */
/**
 * @license
 * Copyright 2026 Zetta AI.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Grey footer "Timestamped at: {time}" (TM-485), shown while any layer is
 * viewed at a past time — e.g. after opening a timestamped share link — so
 * nobody is confused when the viewer does not show the latest data.
 */

import { mountComponent } from "#src/editing/ui/interop/react/component_mount.js";
import { useWatchable } from "#src/editing/ui/interop/react/use_watchable.js";
import type { LayerManager } from "#src/layer/index.js";
import { SegmentationUserLayer } from "#src/layer/segmentation/index.js";
import { formatFrozenTime } from "#src/timestamped_share/frozen_state.js";
import type { WatchableValueInterface } from "#src/trackable_value.js";
import { WatchableValue } from "#src/trackable_value.js";
import type { RefCounted } from "#src/util/disposable.js";
import type { NullarySignal } from "#src/util/signal.js";

export interface LayerFrozenTime {
  name: string;
  time: number;
}

/**
 * Layers viewed at a chosen time: a segmentation's graph timestamp (graphene,
 * Calcada; only the layer that owns its segmentation group) or a layer's
 * "Version history" time.
 */
export function findLayerFrozenTimes(
  layerManager: LayerManager,
): LayerFrozenTime[] {
  const frozen: LayerFrozenTime[] = [];
  for (const managedLayer of layerManager.managedLayers) {
    const { layer } = managedLayer;
    if (layer === null || managedLayer.archived) continue;
    let time = layer.versionTime.value;
    if (time === undefined && layer instanceof SegmentationUserLayer) {
      const { displayState } = layer;
      if (displayState.linkedSegmentationGroup.root.value === layer) {
        time = displayState.segmentationGroupState.value.timestamp.value;
      }
    }
    if (time !== undefined) frozen.push({ name: managedLayer.name, time });
  }
  return frozen;
}

/** Footer text, or `undefined` (no footer) when every layer is live. */
export function frozenTimeFooterText(
  frozen: readonly LayerFrozenTime[],
): string | undefined {
  if (frozen.length === 0) return undefined;
  const times = new Set(frozen.map((layer) => layer.time));
  if (times.size === 1) {
    const names = frozen.map((layer) => layer.name).join(", ");
    return `Timestamped at: ${formatFrozenTime(frozen[0].time)} — not the latest data (${names}).`;
  }
  const layers = frozen
    .map((layer) => `${layer.name} (${formatFrozenTime(layer.time)})`)
    .join(", ");
  return `Layers at a past time: ${layers} — not the latest data.`;
}

export function FrozenTimeFooter({
  text,
}: {
  text: WatchableValueInterface<string | undefined>;
}) {
  const footerText = useWatchable(text);
  if (footerText === undefined) return null;
  return (
    <div
      className="px-2 py-0.5 text-xs text-neutral-400 bg-neutral-900 border-t border-neutral-800 truncate"
      title={footerText}
      data-testid="frozen-time-footer"
    >
      {footerText}
    </div>
  );
}

/** Read by `status.css`. */
const FOOTER_HEIGHT_PROPERTY = "--neuroglancer-time-footer-height";

/**
 * Status messages and tool panels lie over the bottom of the page: tells them
 * how high the footer is, so that they end above it.
 */
function keepInView(element: HTMLElement, owner: RefCounted) {
  const { style } = document.documentElement;
  const observer = new ResizeObserver(() => {
    const { height } = element.getBoundingClientRect();
    style.setProperty(FOOTER_HEIGHT_PROPERTY, `${height}px`);
  });
  observer.observe(element);
  owner.registerDisposer(() => {
    observer.disconnect();
    style.removeProperty(FOOTER_HEIGHT_PROPERTY);
  });
}

/**
 * Mounts the footer into `element`, refreshed on `changed` (any change to the
 * layers' state; the text is only re-rendered when it differs).
 */
export function mountFrozenTimeFooter(
  element: HTMLElement,
  layerManager: LayerManager,
  changed: NullarySignal,
  owner: RefCounted,
) {
  const text = new WatchableValue<string | undefined>(undefined);
  const update = () => {
    text.value = frozenTimeFooterText(findLayerFrozenTimes(layerManager));
  };
  update();
  owner.registerDisposer(changed.add(update));
  owner.registerDisposer(mountComponent(element, FrozenTimeFooter, { text }));
  keepInView(element, owner);
}
