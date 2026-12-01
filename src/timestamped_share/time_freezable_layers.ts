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
 * Which of the viewer's layers a timestamped share link can freeze in time
 * (TM-485): graphene (PyChunkedGraph) and Calcada segmentations, and layers
 * read only from buckets whose file versions can be listed.
 */

import type { LayerManager, UserLayer } from "#src/layer/index.js";
import { SegmentationUserLayer } from "#src/layer/segmentation/index.js";
import { canViewLayerAtVersionTime } from "#src/layer/version_time_control.js";
import type { TimeFreezableLayer } from "#src/timestamped_share/frozen_state.js";
import { raceWithAbort } from "#src/util/abort.js";

/**
 * Segmentation graphs that can be viewed at a chosen time (graphene,
 * Calcada) expose `timestampLimit`: the earliest time they can show. Local
 * and nggraph graphs have no time.
 */
function graphHasTime(graph: object | undefined): boolean {
  return graph !== undefined && "timestampLimit" in graph;
}

/**
 * True for a graphene or Calcada segmentation layer that holds its own graph
 * state. A layer linked to another layer's segmentation group shares that
 * layer's time and does not save it, so only the group's root is frozen.
 */
export function isGraphLayerWithOwnTime(
  layer: UserLayer,
): layer is SegmentationUserLayer {
  if (!(layer instanceof SegmentationUserLayer)) return false;
  const { displayState } = layer;
  if (displayState.linkedSegmentationGroup.root.value !== layer) return false;
  return graphHasTime(displayState.segmentationGroupState.value.graph.value);
}

async function canFreezeBucket(
  layer: UserLayer,
  limit: AbortSignal,
): Promise<boolean> {
  try {
    return await raceWithAbort(canViewLayerAtVersionTime(layer), limit);
  } catch {
    // No answer in time: the layer stays live, and the message names it.
    return false;
  }
}

async function freezeKindOf(
  layer: UserLayer,
  limit: AbortSignal,
): Promise<TimeFreezableLayer["kind"] | undefined> {
  if (isGraphLayerWithOwnTime(layer)) return "graph";
  // A bucket layer is frozen only when its history can be read: a frozen
  // link to a bucket we may not list would not load at all.
  if (await canFreezeBucket(layer, limit)) return "bucket";
  return undefined;
}

/**
 * The layers a timestamped link freezes. Bucket layers are checked in
 * parallel (one version listing of each source's `info` file), until `limit`
 * aborts.
 */
export async function findTimeFreezableLayers(
  layerManager: LayerManager,
  limit: AbortSignal,
): Promise<TimeFreezableLayer[]> {
  const found = await Promise.all(
    layerManager.managedLayers.map(async (managedLayer) => {
      const { layer } = managedLayer;
      if (layer === null) return undefined;
      const kind = await freezeKindOf(layer, limit);
      return kind === undefined ? undefined : { name: managedLayer.name, kind };
    }),
  );
  return found.filter((layer) => layer !== undefined);
}
