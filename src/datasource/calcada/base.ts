/**
 * @license
 * Copyright 2019 The Neuroglancer Authors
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

import { asyncComputation } from "#src/async_computation/index.js";
import type { ShardingParameters } from "#src/datasource/precomputed/base.js";
import type { KvStoreContext } from "#src/kvstore/context.js";
import { ReadableHttpKvStore } from "#src/kvstore/http/common.js";
import { joinBaseUrlAndPath } from "#src/kvstore/url.js";
import type { RawMeshData } from "#src/mesh/backend.js";
import type { VertexAttributeInfo } from "#src/skeleton/base.js";
import type {
  ChunkLayoutOptions,
  SliceViewChunkSource,
  SliceViewChunkSpecification,
  SliceViewChunkSpecificationBaseOptions,
  SliceViewChunkSpecificationOptions,
} from "#src/sliceview/base.js";
import { makeSliceViewChunkSpecification } from "#src/sliceview/base.js";
import { DataType } from "#src/util/data_type.js";
import type { mat4 } from "#src/util/geom.js";
import type { FetchOk, HttpError } from "#src/util/http_request.js";
import { parseUint64 } from "#src/util/json.js";

export const PYCG_APP_VERSION = 1;
// NOTE: every RPC_ID / shared-object identifier below MUST be calcada-specific.
// `registerSharedObject`/`registerRPC` keep a single global id->class map with
// last-write-wins semantics, and both graphene and calcada backend modules are
// always loaded together (see enabled_backend_modules.ts). Reusing graphene's
// ids (e.g. "ChunkedGraphLayer", "graphene/VolumeChunkSource") makes calcada's
// classes silently shadow graphene's for ALL layers — which broke graphene
// segmentation slice coloring (calcada's leaves-less ChunkedGraphLayer stub
// replaced graphene's real leaves-fetching one, so equivalences never loaded).
export const CALCADA_MESH_NEW_SEGMENT_RPC_ID = "CalcadaMeshSource:NewSegment";
// Force an already-cached root manifest to re-download so a keep-whole piece
// split (root id unchanged, but its leaves changed) refreshes its 3D mesh.
export const CALCADA_MESH_REFRESH_SEGMENT_RPC_ID =
  "CalcadaMeshSource:RefreshSegment";
// Fire the manifest HTTP request for a root likely to be selected next, to
// warm calcada's server-side root-pieces/frag-location caches ahead of time.
export const CALCADA_MESH_PREFETCH_SEGMENT_RPC_ID =
  "CalcadaMeshSource:PrefetchSegment";
export const CALCADA_BULK_LINK_RPC_ID = "CalcadaChunkedGraphLayer:BulkLink";
// The group's LUT was cleared: carries its new LutView. The worker clears its
// own LUT on this message, whatever the page's LUT holds (TM-485).
export const CALCADA_LUT_VIEW_RPC_ID = "CalcadaChunkedGraphLayer:LutView";

// Off-thread decode of a per-piece multilod-draco mesh: parse the manifest,
// decode + place the LOD-0 fragments, and merge into one mesh. Runs on the
// async-computation pool so a neuron's many pieces decode in parallel instead
// of serializing on the chunk worker. Registered in ./async_computation.ts.
export const decodeCalcadaMultilodMesh = asyncComputation<
  (
    manifest: Uint8Array,
    draco: Uint8Array,
    vertexQuantizationBits: number,
    targetLod: number,
  ) => { data: RawMeshData; size: number }
>("calcada/decodeMultilodMesh");

export enum VolumeChunkEncoding {
  RAW = 0,
  JPEG = 1,
  COMPRESSED_SEGMENTATION = 2,
}

export class VolumeChunkSourceParameters {
  url: string;
  encoding: VolumeChunkEncoding;
  sharding: ShardingParameters | undefined;
  // Time-travel chunk URL parameters. timestampMs in Unix ms (0 = live state,
  // omitted from URL). branchId is the Calcada graph branch (0 = main,
  // omitted from URL). Including these in the parameters object makes
  // chunkManager memoize different (ts, branch) tuples as different chunk
  // sources, so switching them automatically invalidates cached chunks.
  timestampMs: number;
  branchId: number;
  // Page-wide refresh number, sent as `_g` (see chunk_refresh_number.ts).
  generation: number;
  // `GraphView.lutRevision` of the layer's group (0 without a group); never
  // sent to the server. Including it in the parameters hash forces a fresh
  // chunk source instance (and therefore a fresh download + LUT
  // re-processing) after each LUT clear, so the cleared segmentEquivalences
  // get repopulated from the actual LUT for the new state — instead of being
  // reused from a previously-cached chunk that would skip the LUT-link step
  // (it only runs for pieces not already in the disjoint set).
  lutRevision: number;

  static RPC_ID = "calcada/VolumeChunkSource";
}

export class ChunkedGraphSourceParameters {
  url: string;

  static RPC_ID = "calcada/ChunkedGraphSource";
}

export class MeshSourceParameters {
  manifestUrl: string;
  fragmentUrl: string;
  lod: number;
  sharding: ShardingParameters | undefined;
  vertexQuantizationBits: number;
  nBitsForLayerId: number;
  branchId: number;
  // Graph time (epoch milliseconds) the manifests are read at; unset = latest.
  // A parameter, so each time has its own source and its own manifest chunks.
  timestampMs?: number;
  // The mesh's own voxel model-space resolution (nm/voxel per axis) — the
  // mesh metadata transform's diagonal alone (see meshModelResolution), NOT
  // the graph's base resolution or any product with it, since a mesh can be
  // generated at a coarser mip and its transform already carries that grid
  // in nm. Used to convert manifest piece centers (nm) into model space for
  // view-priority scoring. Undefined for datasources that can't determine it
  // (FragmentSpatialIndex then falls back to treating nm as model units).
  meshModelResolution: [number, number, number] | undefined;

  static RPC_ID = "calcada/MeshSource";
}

export class SkeletonSourceParameters {
  // The meshing URL; segment skeletons are served below it at /skeleton/{id}.
  url: string;
  branchId: number;
  // Graph time (epoch milliseconds) the skeletons are read at; unset = latest.
  // A parameter, so each time has its own source and its own chunks.
  timestampMs?: number;

  static RPC_ID = "calcada/SkeletonSource";
}

// Calcada stitches a segment's piece skeletons and marks where the segment
// really ends; both attributes are float32, in this order on the wire.
export const CALCADA_SKELETON_VERTEX_ATTRIBUTES = new Map<
  string,
  VertexAttributeInfo
>([
  ["radius", { dataType: DataType.FLOAT32, numComponents: 1 }],
  ["endpoint", { dataType: DataType.FLOAT32, numComponents: 1 }],
]);

export class MultiscaleMeshMetadata {
  transform: mat4;
  lodScaleMultiplier: number;
  vertexQuantizationBits: number;
  sharding: ShardingParameters | undefined;
}

export function isBaseSegmentId(segmentId: bigint, nBitsForLayerId: number) {
  const layerId = segmentId >> BigInt(64 - nBitsForLayerId);
  return layerId == 1n;
}

export function getCalcadaFragmentKey(fragmentId: string) {
  const sharded = fragmentId.charAt(0) === "~";

  if (sharded) {
    const parts = fragmentId.substring(1).split(/:(.+)/);
    return { key: parts[0], fragmentId: parts[1] };
  }
  return { key: fragmentId, fragmentId: fragmentId };
}

// A calcada fragment id is "{piece_id}:{lod}": each fragment is one piece.
export function pieceIdOfFragment(fragmentId: string): bigint {
  const colon = fragmentId.indexOf(":");
  return parseUint64(colon === -1 ? fragmentId : fragmentId.slice(0, colon));
}

export const CHUNKED_GRAPH_LAYER_RPC_ID = "CalcadaChunkedGraphLayer";
export const CHUNKED_GRAPH_RENDER_LAYER_UPDATE_SOURCES_RPC_ID =
  "CalcadaChunkedGraphLayer:updateSources";
export const RENDER_RATIO_LIMIT = 5.0;

export interface ChunkedGraphChunkSpecificationBaseOptions
  extends SliceViewChunkSpecificationBaseOptions {
  /**
   * Specifies offset for use by backend.ts:GenericVolumeChunkSource.computeChunkBounds in
   * calculating chunk voxel coordinates.  The calculated chunk coordinates will be equal to the
   * voxel position (in chunkLayout coordinates) plus this value.
   *
   * Defaults to kZeroVec if not specified.
   */
  baseVoxelOffset?: Float32Array;
  dataType: DataType;
}

export interface ChunkedGraphChunkSpecificationOptions
  extends ChunkedGraphChunkSpecificationBaseOptions,
    SliceViewChunkSpecificationOptions<Uint32Array> {}

/**
 * Specifies parameters for ChunkedGraphChunkSpecification.getDefaults.
 */
export interface ChunkedGraphChunkSpecificationGetDefaultsOptions
  extends ChunkedGraphChunkSpecificationBaseOptions,
    ChunkLayoutOptions {}

/**
 * Specifies a chunk layout and voxel size.
 */
export interface ChunkedGraphChunkSpecification
  extends SliceViewChunkSpecification<Uint32Array> {
  baseVoxelOffset: Float32Array;
  dataType: DataType;
}

export function makeChunkedGraphChunkSpecification(
  options: ChunkedGraphChunkSpecificationOptions,
): ChunkedGraphChunkSpecification {
  const { rank, dataType } = options;
  const { baseVoxelOffset = new Float32Array(rank) } = options;

  return {
    ...makeSliceViewChunkSpecification(options),
    baseVoxelOffset,
    dataType,
  };
}

export interface ChunkedGraphChunkSource extends SliceViewChunkSource {
  spec: ChunkedGraphChunkSpecification;
}

export async function parseCalcadaError(e: HttpError) {
  if (e.response) {
    let msg: string;
    if (e.response.headers.get("content-type") === "application/json") {
      msg = (await e.response.json()).message;
    } else {
      msg = await e.response.text();
    }
    return msg;
  }
  return undefined;
}

export interface HttpSource {
  fetchOkImpl: FetchOk;
  baseUrl: string;
}

export function getHttpSource(
  kvStoreContext: KvStoreContext,
  url: string,
): HttpSource {
  const { store, path } = kvStoreContext.getKvStore(url);
  if (!(store instanceof ReadableHttpKvStore)) {
    throw new Error(`Non-HTTP URL ${JSON.stringify(url)} not supported`);
  }
  const { fetchOkImpl, baseUrl } = store;
  if (baseUrl.includes("?")) {
    throw new Error(`Invalid URL ${baseUrl}: query parameters not supported`);
  }
  return { fetchOkImpl, baseUrl: joinBaseUrlAndPath(baseUrl, path) };
}
