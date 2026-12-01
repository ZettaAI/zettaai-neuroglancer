/**
 * @license
 * Copyright 2026 Zetta AI.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * "Timestamped share" (TM-485): a share link whose layers are frozen at the
 * moment the link was made, so it keeps showing what was seen even after
 * segment IDs change (Calcada remerges, graphene splits) or bucket data is
 * rewritten.
 *
 * This file turns a viewer state JSON into its frozen copy; which layers can
 * be frozen is decided by `time_freezable_layers.ts`.
 */

import {
  canChooseVersionTime,
  formatVersionTime,
  hasVersionTimeInUrl,
} from "#src/kvstore/versioned/url.js";
import { VERSION_TIME_JSON_KEY } from "#src/layer/layer_version_time.js";
import {
  LINKED_SEGMENTATION_GROUP_JSON_KEY,
  TIMESTAMP_JSON_KEY,
} from "#src/layer/segmentation/json_keys.js";

/**
 * How a layer is frozen in time:
 * - `graph`: a graphene (PyChunkedGraph) or Calcada segmentation, through its
 *   graph timestamp (layer JSON `timestamp`, epoch milliseconds);
 * - `bucket`: a layer read from a bucket with object versioning, through its
 *   "Version history" time (layer JSON `versionTime`); its `info` file is
 *   read at that time too.
 */
export type TimeFreezeKind = "graph" | "bucket";

export interface TimeFreezableLayer {
  name: string;
  kind: TimeFreezeKind;
}

/** The layer JSON key that holds the layer's time for `kind`. */
function timeJsonKey(kind: TimeFreezeKind): string {
  return kind === "graph" ? TIMESTAMP_JSON_KEY : VERSION_TIME_JSON_KEY;
}

function timeJsonValue(kind: TimeFreezeKind, time: number): number | string {
  return kind === "graph" ? time : formatVersionTime(time);
}

function isLayerJson(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether every source url of the layer passes `test`. */
function everySourceUrl(
  { source }: Record<string, unknown>,
  test: (url: string) => boolean,
): boolean {
  const sources = Array.isArray(source) ? source : [source];
  return sources.every((entry) => {
    const url = isLayerJson(entry) ? entry.url : entry;
    return typeof url === "string" && test(url);
  });
}

/** Whether nothing the layer reads can change: saved in it, or read at a time. */
function isFixedByUrls(layerJson: Record<string, unknown>): boolean {
  return everySourceUrl(
    layerJson,
    (url) => url.startsWith("local://") || hasVersionTimeInUrl(url),
  );
}

/** Whether the layer's own version time applies to everything it reads. */
function isFixedByVersionTime(layerJson: Record<string, unknown>): boolean {
  return (
    layerJson[VERSION_TIME_JSON_KEY] !== undefined &&
    everySourceUrl(
      layerJson,
      (url) => url.startsWith("local://") || canChooseVersionTime(url),
    )
  );
}

/**
 * Names of the layers in `state` that the link will show live: everything but
 * the frozen layers (and Calcada layers linked to one, which share its time),
 * those with a time already (also in their url), and data saved in the link,
 * e.g. annotations.
 */
export function liveLayerNames(
  state: Record<string, unknown>,
  frozenLayerNames: readonly string[],
): string[] {
  if (!Array.isArray(state.layers)) return [];
  return state.layers.flatMap((layerJson: unknown) => {
    if (!isLayerJson(layerJson)) return [];
    const { name } = layerJson;
    const hasTime =
      layerJson[TIMESTAMP_JSON_KEY] !== undefined ||
      isFixedByVersionTime(layerJson);
    const group = layerJson[LINKED_SEGMENTATION_GROUP_JSON_KEY];
    const hasGroupTime =
      typeof group === "string" &&
      frozenLayerNames.includes(group) &&
      everySourceUrl(layerJson, (url) => url.startsWith("calcada://"));
    if (
      typeof name !== "string" ||
      hasTime ||
      hasGroupTime ||
      frozenLayerNames.includes(name) ||
      isFixedByUrls(layerJson)
    ) {
      return [];
    }
    return [name];
  });
}

/**
 * Copy of `state` without its edit session: a session in a frozen link would
 * open over past data. Edit preferences are settings, and stay.
 */
export function withoutEditSession(
  state: Record<string, unknown>,
): Record<string, unknown> {
  const { editSession: _editSession, ...rest } = state;
  return rest;
}

/**
 * Copy of `state` (viewer state JSON) with each of `layers` frozen at `time`.
 * A layer already shown at a chosen time keeps that time, also one in its
 * urls: the link shows what the user saw. `state` itself is left unchanged.
 *
 * Returns the frozen state and the names of the layers it froze or kept at
 * their chosen time.
 */
export function freezeLayersInState(
  state: Record<string, unknown>,
  layers: readonly TimeFreezableLayer[],
  time: number,
): { state: Record<string, unknown>; frozenLayerNames: string[] } {
  const kindByName = new Map(layers.map((layer) => [layer.name, layer.kind]));
  const frozenLayerNames: string[] = [];
  const layerJsons = state.layers;
  if (!Array.isArray(layerJsons)) return { state, frozenLayerNames };
  const frozenLayerJsons = layerJsons.map((layerJson: unknown) => {
    if (!isLayerJson(layerJson)) return layerJson;
    const { name } = layerJson;
    const kind = typeof name === "string" ? kindByName.get(name) : undefined;
    if (kind === undefined) return layerJson;
    frozenLayerNames.push(name as string);
    const key = timeJsonKey(kind);
    if (layerJson[key] !== undefined) return layerJson;
    if (kind === "bucket" && isFixedByUrls(layerJson)) return layerJson;
    return { ...layerJson, [key]: timeJsonValue(kind, time) };
  });
  return { state: { ...state, layers: frozenLayerJsons }, frozenLayerNames };
}

/** A bold first line, then details; which layers froze is said after the click. */
export const TIMESTAMPED_SHARE_TOOLTIP =
  "Copy a link with the current time\nSame as Shift+click on Share.\nSkeletons and graphene 3D may differ.";

/** Local date and time, to the second, for messages and the footer. */
export function formatFrozenTime(time: number): string {
  return new Date(time).toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** Status message after a timestamped link was copied. */
export function timestampedShareMessage(
  frozenLayerNames: readonly string[],
  time: number,
  liveNames: readonly string[] = [],
  segmentNotes: readonly string[] = [],
): string {
  if (frozenLayerNames.length === 0) {
    // A layer still loading may be freezable: its kind is not known yet.
    const shownLive =
      liveNames.length === 0
        ? ""
        : ` It will show current data: ${liveNames.join(", ")}. If a layer was still loading, wait until it loads and share again.`;
    return `Share link copied to clipboard. No layer was frozen in time (graphene, Calcada or versioned bucket), so it is a plain link.${shownLive}`;
  }
  const live =
    liveNames.length === 0
      ? ""
      : ` Not frozen, will show current data: ${liveNames.join(", ")}.`;
  const segments = segmentNotes.map((note) => ` ${note}`).join("");
  return `Timestamped share link copied to clipboard: ${frozenLayerNames.join(", ")} frozen at ${formatFrozenTime(time)}; a layer that already had a time keeps it.${live}${segments} Skeletons and graphene meshes may show another time.`;
}
