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
 * Makes the segments of a timestamped link (TM-485) match its time.
 *
 * A page does not learn of other users' edits, so it may still select a root
 * that a merge or split has replaced. Saved with the time of the click, at
 * which it no longer exists, it would show nothing. So the graph servers are
 * asked first. Only the link's copy of the state changes, never the viewer.
 */

import type { LayerManager } from "#src/layer/index.js";
import {
  SEGMENTS_JSON_KEY,
  TIMESTAMP_JSON_KEY,
} from "#src/layer/segmentation/json_keys.js";
import { isGraphLayerWithOwnTime } from "#src/timestamped_share/time_freezable_layers.js";
import { raceWithAbort } from "#src/util/abort.js";
import { parseUint64 } from "#src/util/json.js";

/** A graph that knows what replaced a root (Calcada). */
interface GraphWithSuccessors {
  branchId: { value: number };
  latestRoots(
    roots: readonly bigint[],
    branchId: number,
  ): Promise<Map<bigint, bigint[]>>;
}

/** A graph that only knows whether a root is current (graphene). */
interface GraphWithoutSuccessors {
  graphServer: {
    filterLatestRoots(
      roots: bigint[],
      timestamp: number,
      flipResult: boolean,
    ): Promise<bigint[]>;
  };
}

interface RootsAnswer {
  /**
   * What each root is now. Empty when the server does not find the root: it
   * may not exist, or be too new for the server to see yet.
   */
  successors?: Map<bigint, bigint[]>;
  /** Roots that were replaced, when it is not known by what. */
  outOfDate?: readonly bigint[];
}

type AskAboutRoots = (roots: bigint[]) => Promise<RootsAnswer>;

/**
 * - `confirmed`: an answer asked for after the link's time agrees with the ids,
 *   except those in `notFound`;
 * - `unconfirmed`: answered, but not again after the link's time last changed;
 * - `unchecked`: never answered, so the ids are those of the page.
 */
type CheckOutcome = "confirmed" | "unconfirmed" | "unchecked";

/** The selected segments of one live graph layer. */
export interface LayerSegments {
  name: string;
  ask: AskAboutRoots;
  /** What each segment of the page is in the link. */
  inLink: Map<bigint, readonly bigint[]>;
  outOfDate: Set<bigint>;
  /** Roots the last answer did not find. They stay in the link. */
  notFound: Set<bigint>;
  outcome: CheckOutcome;
}

function askGraph(graph: object): AskAboutRoots | undefined {
  if ("latestRoots" in graph) {
    const calcada = graph as GraphWithSuccessors;
    const branchId = calcada.branchId.value;
    return async (roots) => {
      const successors = await calcada.latestRoots(roots, branchId);
      if (roots.some((root) => !successors.has(root))) {
        throw new Error("The server did not answer about every segment");
      }
      return { successors };
    };
  }
  if ("graphServer" in graph) {
    const { graphServer } = graph as GraphWithoutSuccessors;
    return async (roots) => ({
      outOfDate: await graphServer.filterLatestRoots(roots, 0, true),
    });
  }
  return undefined;
}

function isHidden(segment: string): boolean {
  return segment.startsWith("!");
}

function segmentId(segment: string): bigint {
  return parseUint64(isHidden(segment) ? segment.substring(1) : segment);
}

/**
 * The segments in `state` of the graph layers that show current data. Call it
 * together with making `state`: it also takes each layer's branch.
 */
export function findLiveSegments(
  layerManager: LayerManager,
  state: Record<string, unknown>,
): LayerSegments[] {
  if (!Array.isArray(state.layers)) return [];
  return state.layers.flatMap((layerJson): LayerSegments[] => {
    const {
      name,
      [TIMESTAMP_JSON_KEY]: time,
      [SEGMENTS_JSON_KEY]: segments,
    } = layerJson;
    if (time !== undefined || !Array.isArray(segments)) return [];
    const layer = layerManager.getLayerByName(name)?.layer;
    if (!layer || !isGraphLayerWithOwnTime(layer)) return [];
    const graph = layer.displayState.segmentationGroupState.value.graph.value!;
    const ask = askGraph(graph);
    if (segments.length === 0 || ask === undefined) return [];
    const ids = segments.map(segmentId);
    return [
      {
        name,
        ask,
        inLink: new Map(ids.map((id) => [id, [id]])),
        outOfDate: new Set(),
        notFound: new Set(),
        outcome: "unchecked",
      },
    ];
  });
}

/** Applies a server's answer; returns whether it replaced any segment. */
function applyAnswer(
  layer: LayerSegments,
  { successors, outOfDate = [] }: RootsAnswer,
): boolean {
  for (const root of outOfDate) layer.outOfDate.add(root);
  if (successors === undefined) return false;
  layer.notFound.clear();
  const follow = (root: bigint): bigint[] => {
    const current = successors.get(root)!;
    if (current.length > 0) return current;
    layer.notFound.add(root);
    return [root];
  };
  let replaced = false;
  for (const [segment, roots] of layer.inLink) {
    const current = new Set(roots.flatMap(follow));
    replaced ||= [...current].some((root) => !roots.includes(root));
    layer.inLink.set(segment, [...current]);
  }
  return replaced;
}

/**
 * Asks what `layers`' segments are now, updates `layers`, and returns the
 * time for the link.
 *
 * Segments that are all still current existed at the click too, so its time
 * stays. A replacement may be newer than the click: the time is then taken
 * after the answer, and as it is shared by all layers, every layer is asked
 * again, until nothing was replaced or `limit` aborts.
 */
export async function checkSegments(
  layers: readonly LayerSegments[],
  clickTime: number,
  limit: AbortSignal,
): Promise<number> {
  let time = clickTime;
  let waiting = [...layers];
  while (waiting.length > 0 && !limit.aborted) {
    let timeChanged = false;
    const askAgain = async (layer: LayerSegments): Promise<boolean> => {
      const roots = new Set([...layer.inLink.values()].flat());
      try {
        const answer = await raceWithAbort(layer.ask([...roots]), limit);
        if (applyAnswer(layer, answer)) {
          time = Date.now();
          timeChanged = true;
        }
        layer.outcome = "confirmed";
        return true;
      } catch {
        // No answer now, so none later either: the message says so.
        return false;
      }
    };
    const answered = await Promise.all(waiting.map(askAgain));
    if (!timeChanged) break;
    // What was known is about an earlier time than the link's.
    for (const layer of layers) {
      if (layer.outcome === "confirmed") layer.outcome = "unconfirmed";
    }
    waiting = waiting.filter((_layer, i) => answered[i]);
  }
  return time;
}

/** Copy of `state` in which `layers` select the segments found for the link. */
export function withSegmentsInLink(
  state: Record<string, unknown>,
  layers: readonly LayerSegments[],
): Record<string, unknown> {
  if (!Array.isArray(state.layers)) return state;
  const layersByName = new Map(layers.map((layer) => [layer.name, layer]));
  const layerJsons = state.layers.map((layerJson) => {
    const layer = layersByName.get(layerJson.name);
    if (layer === undefined) return layerJson;
    // A segment found for both a visible and a hidden one is visible.
    const visibleById = new Map<bigint, boolean>();
    for (const segment of layerJson[SEGMENTS_JSON_KEY] as string[]) {
      for (const id of layer.inLink.get(segmentId(segment))!) {
        visibleById.set(id, visibleById.get(id) || !isHidden(segment));
      }
    }
    const segments = Array.from(visibleById, ([id, visible]) =>
      visible ? `${id}` : `!${id}`,
    );
    return { ...layerJson, [SEGMENTS_JSON_KEY]: segments };
  });
  return { ...state, layers: layerJsons };
}

const MAX_IDS_IN_MESSAGE = 10;

function describeIds(ids: ReadonlySet<bigint>): string {
  const shown = [...ids].slice(0, MAX_IDS_IN_MESSAGE).join(", ");
  const more = ids.size - MAX_IDS_IN_MESSAGE;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

/** What to tell the person about the link's segments; empty when all is well. */
export function describeSegmentChecks(
  layers: readonly LayerSegments[],
): string[] {
  const notes: string[] = [];
  let updated = 0;
  for (const { inLink } of layers) {
    for (const [segment, roots] of inLink) {
      if (roots.length > 1 || roots[0] !== segment) updated++;
    }
  }
  if (updated > 0) {
    notes.push(
      `Updated in the link: ${updated} segment(s).`,
      "This page shows older data: reload it to see current data.",
    );
  }
  for (const { name, notFound } of layers) {
    if (notFound.size === 0) continue;
    notes.push(
      `The server did not find these segments in ${name}: ${describeIds(notFound)}. They stay in the link but may not show; if they were just edited, wait a moment and share again.`,
    );
  }
  for (const { name, outOfDate } of layers) {
    if (outOfDate.size === 0) continue;
    notes.push(
      `Out-of-date segments in ${name}: ${describeIds(outOfDate)}. The link may show their old shape or not show them; select the current segments and share again.`,
    );
  }
  const namesWith = (outcome: CheckOutcome) =>
    layers
      .filter((layer) => layer.outcome === outcome)
      .map(({ name }) => name)
      .join(", ");
  const unconfirmed = namesWith("unconfirmed");
  if (unconfirmed !== "") {
    notes.push(
      `Segments could not be confirmed in ${unconfirmed}: the link may show them wrong.`,
    );
  }
  const unchecked = namesWith("unchecked");
  if (unchecked !== "") {
    notes.push(
      `Could not check segments in ${unchecked}: if they were edited recently, the link may show them wrong.`,
    );
  }
  return notes;
}
