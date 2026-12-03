/**
 * @license
 * Copyright 2016 Google Inc.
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

import { decodeDracoMesh } from "#src/async_computation/decode_draco_request.js";
import { requestAsyncComputation } from "#src/async_computation/request.js";
import {
  WithParameters,
  withChunkManager,
  Chunk,
  ChunkSource,
} from "#src/chunk_manager/backend.js";
import { ChunkPriorityTier, ChunkState } from "#src/chunk_manager/base.js";
import type {
  ChunkedGraphChunkSpecification,
  HttpSource,
} from "#src/datasource/calcada/base.js";
import {
  getCalcadaFragmentKey,
  CALCADA_MESH_NEW_SEGMENT_RPC_ID,
  CALCADA_MESH_REFRESH_SEGMENT_RPC_ID,
  CALCADA_MESH_PREFETCH_SEGMENT_RPC_ID,
  CALCADA_BULK_LINK_RPC_ID,
  CALCADA_LUT_VIEW_RPC_ID,
  ChunkedGraphSourceParameters,
  VolumeChunkSourceParameters as CalcadaVolumeChunkSourceParameters,
  VolumeChunkEncoding,
  MeshSourceParameters,
  SkeletonSourceParameters,
  CALCADA_SKELETON_VERTEX_ATTRIBUTES,
  CHUNKED_GRAPH_LAYER_RPC_ID,
  CHUNKED_GRAPH_RENDER_LAYER_UPDATE_SOURCES_RPC_ID,
  RENDER_RATIO_LIMIT,
  isBaseSegmentId,
  parseCalcadaError,
  getHttpSource,
  decodeCalcadaMultilodMesh,
} from "#src/datasource/calcada/base.js";
import { FragmentAdmissionLatch } from "#src/datasource/calcada/fragment_admission.js";
import { FragmentBatchReader } from "#src/datasource/calcada/fragment_batch.js";
import { FragmentSpatialIndex } from "#src/datasource/calcada/fragment_spatial.js";
import type { LutView } from "#src/datasource/calcada/graph_view_match.js";
import { sameLutView } from "#src/datasource/calcada/graph_view_match.js";
import { fetchUntilAvailable } from "#src/datasource/calcada/lut_retry.js";
import { buildManifestPath } from "#src/datasource/calcada/manifest_path.js";
import {
  shouldRetryManifestDownload,
  nextManifestRetryDelayMs,
} from "#src/datasource/calcada/manifest_retry.js";
import { parseMultilodManifest } from "#src/datasource/calcada/multilod_mesh.js";
import { buildSkeletonPath } from "#src/datasource/calcada/skeleton_path.js";
import { decodeManifestChunk } from "#src/datasource/precomputed/backend.js";
import type { ShardedKvStore } from "#src/datasource/precomputed/sharded.js";
import { getShardedKvStoreIfApplicable } from "#src/datasource/precomputed/sharded.js";
import { WithSharedKvStoreContextCounterpart } from "#src/kvstore/backend.js";
import type { KvStoreWithPath, ReadResponse } from "#src/kvstore/index.js";
import { readKvStore } from "#src/kvstore/index.js";
import type {
  FragmentChunk,
  FragmentSpatialHint,
  ManifestChunk,
} from "#src/mesh/backend.js";
import { assignMeshFragmentData, MeshSource } from "#src/mesh/backend.js";
import type { DisplayDimensionRenderInfo } from "#src/navigation_state.js";
import type {
  RenderedViewBackend,
  RenderLayerBackendAttachment,
} from "#src/render_layer_backend.js";
import { RenderLayerBackend } from "#src/render_layer_backend.js";
import { withSegmentationLayerBackendState } from "#src/segmentation_display_state/backend.js";
import { getObjectKey } from "#src/segmentation_display_state/base.js";
import type { SharedWatchableValue } from "#src/shared_watchable_value.js";
import type { SkeletonChunk } from "#src/skeleton/backend.js";
import { SkeletonSource } from "#src/skeleton/backend.js";
import { decodeSkeletonChunk } from "#src/skeleton/decode_precomputed_skeleton.js";
import type { SliceViewChunkSourceBackend } from "#src/sliceview/backend.js";
import { deserializeTransformedSources } from "#src/sliceview/backend.js";
import { decodeCompressedSegmentationChunk } from "#src/sliceview/backend_chunk_decoders/compressed_segmentation.js";
import { decodeRawChunk } from "#src/sliceview/backend_chunk_decoders/raw.js";
import type {
  SliceViewProjectionParameters,
  TransformedSource,
} from "#src/sliceview/base.js";
import type { VolumeChunk } from "#src/sliceview/volume/backend.js";
import {
  VolumeChunkSource,
  computeChunkBounds,
} from "#src/sliceview/volume/backend.js";
import { Uint64Set } from "#src/uint64_set.js";
import { vec3Key } from "#src/util/geom.js";
import type { RetryOptions } from "#src/util/http_request.js";
import { HttpError } from "#src/util/http_request.js";
import { parseUint64, verifyStringArray } from "#src/util/json.js";
import { Signal } from "#src/util/signal.js";
import { withSharedVisibility } from "#src/visibility_priority/backend.js";
import type { RPC } from "#src/worker_rpc.js";
import { registerSharedObject, registerRPC } from "#src/worker_rpc.js";

function downloadFragmentWithSharding(
  fragmentKvStore: KvStoreWithPath,
  fragmentId: string,
  signal: AbortSignal,
): Promise<ReadResponse> {
  if (fragmentId && fragmentId.charAt(0) === "~") {
    const parts = fragmentId.substring(1).split(":");
    const byteRange = { offset: Number(parts[1]), length: Number(parts[2]) };
    return readKvStore(
      fragmentKvStore.store,
      `${fragmentKvStore.path}initial/${parts[0]}`,
      { signal, byteRange, throwIfMissing: true },
    );
  }
  return readKvStore(
    fragmentKvStore.store,
    `${fragmentKvStore.path}dynamic/${fragmentId}`,
    { signal, throwIfMissing: true },
  );
}

function downloadFragment(
  fragmentKvStore: KvStoreWithPath,
  fragmentId: string,
  parameters: MeshSourceParameters,
  signal: AbortSignal,
): Promise<ReadResponse> {
  if (parameters.sharding) {
    return downloadFragmentWithSharding(fragmentKvStore, fragmentId, signal);
  } else {
    return readKvStore(
      fragmentKvStore.store,
      `${fragmentKvStore.path}${fragmentId}`,
      { signal, throwIfMissing: true },
    );
  }
}

async function decodeDracoFragmentChunk(
  chunk: FragmentChunk,
  response: Uint8Array,
  signal: AbortSignal,
) {
  // Decode Draco on the async-computation worker pool rather than inline on the
  // chunk worker: a neuron's many per-piece fragments then decode in parallel
  // across the pool and off the thread that also runs 2D chunk decode and
  // equivalence updates.
  const { data: rawMesh } = await requestAsyncComputation(
    decodeDracoMesh,
    signal,
    [response.buffer],
    response,
  );
  assignMeshFragmentData(chunk, rawMesh);
}

// assignEmptyMesh assigns zero-geometry mesh data to a fragment. A piece with no
// (or an empty/undecodable) mesh must STILL set chunk.meshData; otherwise the base
// FragmentChunk.downloadSucceeded reads chunk.meshData (null) in getMeshDataSize
// and throws "Cannot destructure property 'vertexPositions' of null". This happens
// for pieces whose mesh isn't present (e.g. not yet generated, or moved to a new
// mesh dir) — they simply render nothing in 3D instead of crashing.
function assignEmptyMesh(chunk: FragmentChunk) {
  assignMeshFragmentData(chunk, {
    vertexPositions: new Float32Array(0),
    indices: new Uint32Array(0),
  });
}

// fetchOkImpl throws HttpError (rather than resolving a non-ok Response) on a
// non-2xx status; 404/405 mean the server has no /fragments_batch endpoint.
function isUnsupportedFragmentBatchError(error: unknown): boolean {
  return (
    error instanceof HttpError && (error.status === 404 || error.status === 405)
  );
}

// Module-level reference to active ChunkedGraphLayers — used by
// CalcadaVolumeChunkSource.download to build piece→root equivalences from
// the LUT trailer of each chunk. Tracking the LAYER (not just its
// equivalences) lets us read the view it shows when a LUT arrives and skip
// layers showing another one (see linkEquivalences).
const allActiveChunkedGraphLayers = new Set<ChunkedGraphLayer>();

// Decoder map for calcada chunk formats
const calcadaChunkDecoders = new Map<
  VolumeChunkEncoding,
  (chunk: VolumeChunk, signal: AbortSignal, data: ArrayBuffer) => Promise<void>
>();
calcadaChunkDecoders.set(
  VolumeChunkEncoding.COMPRESSED_SEGMENTATION,
  decodeCompressedSegmentationChunk,
);
calcadaChunkDecoders.set(VolumeChunkEncoding.RAW, decodeRawChunk);

// fetchLutTrailer fetches the standalone piece→root LUT trailer for a chunk
// from calcada (…/precomputed_rp/{scale}/{bounds}?lut_only=true).
async function fetchLutTrailer(
  src: HttpSource,
  chunkPath: string,
  branchQuery: string,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await src.fetchOkImpl(
    `${src.baseUrl}${chunkPath}?lut_only=true${branchQuery}`,
    { signal },
  );
  return response.arrayBuffer();
}

// parseLutTrailer parses the LUT trailer format
// [N × (piece u64 LE, root u64 LE)][N as u32 LE] into parallel arrays.
function parseLutTrailer(buffer: ArrayBuffer): {
  pieces: BigUint64Array;
  roots: BigUint64Array;
} {
  const empty = { pieces: new BigUint64Array(0), roots: new BigUint64Array(0) };
  const byteLen = buffer.byteLength;
  if (byteLen < 4) return empty;
  const view = new DataView(buffer);
  const count = view.getUint32(byteLen - 4, true);
  if (count === 0 || count * 16 + 4 > byteLen) return empty;
  const start = byteLen - (count * 16 + 4);
  const pieces = new BigUint64Array(count);
  const roots = new BigUint64Array(count);
  for (let i = 0; i < count; i++) {
    const offset = start + i * 16;
    pieces[i] = view.getBigUint64(offset, true);
    roots[i] = view.getBigUint64(offset + 8, true);
  }
  return { pieces, roots };
}

// linkEquivalences feeds piece→root pairs into the segmentEquivalences of each
// layer they are meant for, so the whole visible volume colours by root
// without a selection. A layer showing another view (group, branch or time)
// must be left out: the pairs would poison its equivalences, and its own LUT
// would then be silently skipped by the "already in disjoint set" guard,
// leaving it displayed as that other view.
function linkEquivalences(
  pieces: BigUint64Array,
  roots: BigUint64Array,
  meantFor: (layer: ChunkedGraphLayer) => boolean,
) {
  for (const layer of allActiveChunkedGraphLayers) {
    if (!meantFor(layer)) continue;
    const equivs = layer.segmentEquivalences;
    const pairs: bigint[] = [];
    const n = Math.min(pieces.length, roots.length);
    for (let i = 0; i < n; i++) {
      const pieceId = pieces[i];
      const rootId = roots[i];
      if (pieceId === 0n || rootId === 0n) continue;
      if (!equivs.disjointSets.has(pieceId)) {
        equivs.disjointSets.link(rootId, pieceId);
        pairs.push(rootId, pieceId);
      }
    }
    if (pairs.length > 0 && equivs.rpc) {
      const buf = new BigUint64Array(pairs);
      equivs.rpc.invoke(
        CALCADA_BULK_LINK_RPC_ID,
        {
          layer: layer.rpcId,
          lutRevision: layer.lutView.lutRevision,
          pairs: buf.buffer,
        },
        [buf.buffer],
      );
    }
  }
}

// A manifest fills only the layers at the branch and time it was read for.
// Each layer's view is taken before the request: one that has changed by the
// time the manifest arrives must not get its pairs.
function layersShowing(branchId: number, timestampMs: number | undefined) {
  const views = new Map<ChunkedGraphLayer, LutView>();
  for (const layer of allActiveChunkedGraphLayers) {
    const { lutView } = layer;
    if (
      (lutView.timestamp ?? 0) === (timestampMs ?? 0) &&
      lutView.branchId === branchId
    ) {
      views.set(layer, lutView);
    }
  }
  return views;
}

/**
 * Backend volume chunk source for calcada that handles /precomputed_rp/ responses.
 * Downloads chunks, strips the piece→root LUT trailer, feeds LUT to equivalences,
 * and decodes the remaining bytes as standard compressed_segmentation.
 */
@registerSharedObject()
export class CalcadaVolumeChunkSource extends WithParameters(
  WithSharedKvStoreContextCounterpart(VolumeChunkSource),
  CalcadaVolumeChunkSourceParameters,
) {
  chunkDecoder = calcadaChunkDecoders.get(this.parameters.encoding)!;
  kvStore = this.sharedKvStoreContext.kvStoreContext.getKvStore(
    this.parameters.url,
  );
  // HTTP source for the ?lut_only=true trailer fetches — same scale-dir URL
  // as the voxel kvstore, resolved once instead of per download().
  lutSource = getHttpSource(
    this.sharedKvStoreContext.kvStoreContext,
    this.parameters.url,
  );

  async download(chunk: VolumeChunk, signal: AbortSignal): Promise<void> {
    const { kvStore } = this;
    const chunkPosition = this.computeChunkBounds(chunk);
    const chunkDataSize = chunk.chunkDataSize!;
    const chunkPath =
      `${chunkPosition[0]}-${chunkPosition[0] + chunkDataSize[0]}_` +
      `${chunkPosition[1]}-${chunkPosition[1] + chunkDataSize[1]}_` +
      `${chunkPosition[2]}-${chunkPosition[2] + chunkDataSize[2]}`;

    // Voxels: calcada _rp 302-redirects to the public bucket (base / per-branch
    // overlay / time-travel generation); fetchOkImpl follows the redirect to
    // GCS. The mapping comes from a parallel ?lut_only=true trailer.
    const { timestampMs, branchId, generation, lutRevision } = this.parameters;
    const httpStore = kvStore.store as any;
    const q: string[] = [];
    if (timestampMs && timestampMs > 0)
      q.push(`timestamp=${timestampMs / 1000}`);
    if (branchId && branchId > 0) q.push(`branch_id=${branchId}`);
    // Cache-bust: refreshChunkSources() bumps generation after every edit/undo.
    // The redirect target is a specific (immutable, browser-cached) GCS
    // generation, so without varying the request URL the browser reuses the
    // stale redirect and 404s once the branch overlay is rewritten. calcada
    // ignores this param and does not forward it to the bucket, so caching still
    // works within a generation and only busts across edits.
    if (generation > 0) q.push(`_g=${generation}`);
    const voxelUrl = `${httpStore.baseUrl}${kvStore.path}${chunkPath}${q.length ? `?${q.join("&")}` : ""}`;
    const lutQuery = q.length ? `&${q.join("&")}` : "";
    let voxelResp: Response;
    let lutBuffer: ArrayBuffer;
    try {
      [voxelResp, lutBuffer] = await Promise.all([
        // Voxel bytes are browser-cacheable: calcada pins each live branch-overlay
        // redirect to the object's current GCS generation (?generation=N), so a
        // piece-split rewrite yields a fresh URL and the stale cached copy is
        // never served. Base chunks are immutable and cache freely too.
        httpStore.fetchOkImpl(voxelUrl, { signal }),
        // Required, not best-effort: a chunk drawn without its mapping shows
        // raw pieces, and keeps showing them — see lut_retry.ts.
        fetchUntilAvailable(
          () => fetchLutTrailer(this.lutSource, chunkPath, lutQuery, signal),
          signal,
        ),
      ]);
    } catch (e) {
      // 404 => chunk has no data; render empty (matches kvstore read=undefined).
      if (e instanceof HttpError && e.status === 404) return;
      throw e;
    }
    const rawChunk = await voxelResp.arrayBuffer();
    // Link equivalences before decoding so they're ready when the chunk renders.
    const { pieces, roots } = parseLutTrailer(lutBuffer);
    if (pieces.length > 0) {
      // The view this source reads, not the one shown when the LUT arrives.
      const read = { lutRevision, branchId, timestamp: timestampMs };
      linkEquivalences(pieces, roots, ({ lutView }) =>
        sameLutView(read, lutView),
      );
    }
    await this.chunkDecoder(chunk, signal, rawChunk);
  }
}

/**
 * Reads the chunks of a past source again when the branch changes: they are
 * kept by root id alone, and a root can have other pieces on another branch.
 */
function rereadPastChunksOnBranchChange(
  source: CalcadaSkeletonSource | CalcadaMeshSource,
  branchId: SharedWatchableValue<number>,
) {
  if (source.parameters.timestampMs === undefined) return;
  source.registerDisposer(
    branchId.changed.add(() =>
      source.chunkManager.queueManager.invalidateSourceCache(source),
    ),
  );
}

/**
 * A past skeleton the server cannot give yet is asked for this many times,
 * then nothing is shown. Live skeletons keep the default, longer retries.
 */
const PAST_SKELETON_RETRY_OPTIONS: RetryOptions = { maxAttempts: 5 };

@registerSharedObject()
export class CalcadaSkeletonSource extends WithParameters(
  WithSharedKvStoreContextCounterpart(SkeletonSource),
  SkeletonSourceParameters,
) {
  // Follows the layer's branch like CalcadaMeshSource: a branch-only root has
  // no pieces on main.
  branchId: SharedWatchableValue<number> | undefined;
  httpSource = getHttpSource(
    this.sharedKvStoreContext.kvStoreContext,
    this.parameters.url,
  );

  constructor(rpc: RPC, options: any) {
    super(rpc, options);
    if (options.branchId !== undefined) {
      const branchId: SharedWatchableValue<number> = rpc.get(options.branchId);
      this.branchId = branchId;
      rereadPastChunksOnBranchChange(this, branchId);
    }
  }

  async download(chunk: SkeletonChunk, signal: AbortSignal) {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const { timestampMs } = this.parameters;
    const branchId = this.branchId?.value ?? this.parameters.branchId;
    const response = await fetchOkImpl(
      baseUrl + buildSkeletonPath(chunk.objectId, branchId, timestampMs),
      timestampMs === undefined
        ? { signal }
        : { signal, retryOptions: PAST_SKELETON_RETRY_OPTIONS },
    );
    const skeleton = await response.arrayBuffer();
    // A cancelled download must not fill a chunk that is being read again.
    signal.throwIfAborted();
    decodeSkeletonChunk(chunk, skeleton, CALCADA_SKELETON_VERTEX_ATTRIBUTES);
  }
}

@registerSharedObject()
export class CalcadaMeshSource extends WithParameters(
  WithSharedKvStoreContextCounterpart(MeshSource),
  MeshSourceParameters,
) {
  manifestRequestCount = new Map<string, number>();
  manifestAttempts = new WeakMap<ManifestChunk, number>();
  // Pending manifest-retry backoffs. Held so a source torn down mid-backoff
  // (branch switch, layer removal) does not re-queue a chunk on a manager that
  // is already gone.
  private retryTimers = new Set<ReturnType<typeof setTimeout>>();
  newSegments = new Uint64Set();
  // Live branch shared from the frontend. parameters.branchId is frozen at
  // datasource creation; the dropdown branch switch mutates the frontend's
  // CalcadaState.branchId without recreating sources, so manifest requests
  // must read the live value or branch-only roots resolve against main.
  branchId: SharedWatchableValue<number> | undefined;

  manifestHttpSource = getHttpSource(
    this.sharedKvStoreContext.kvStoreContext,
    this.parameters.manifestUrl,
  );
  fragmentKvStore = this.sharedKvStoreContext.kvStoreContext.getKvStore(
    this.parameters.fragmentUrl,
  );
  // Read per-piece multilod-draco meshes straight from the sharded mesh store.
  // The sharded reader issues byte-range reads against {mesh_dir}/{shard}.shard,
  // which calcada 302-redirects to the public bucket — so the mesh bytes never
  // pass through calcada. undefined for legacy unsharded meshes (dynamic path).
  shardedKvStore: ShardedKvStore | undefined = getShardedKvStoreIfApplicable(
    this,
    this.fragmentKvStore,
    this.parameters.sharding,
  );
  // piece id → its combined [Draco][manifest] byte-range, supplied by calcada's
  // /manifest. When present, downloadFragment reads the piece in one range
  // request straight from the bucket instead of resolving the shard client-side.
  fragLocations = new Map<
    string,
    {
      shard: string;
      offset: number;
      dracoLength: number;
      manifestLength: number;
      // Full URL for split-piece meshes stored outside the source bucket
      // (mesh_write_dir), served via calcada's authenticated proxy. When set,
      // the blob is fetched from here instead of resolving shard against the
      // source mesh bucket.
      url?: string;
    }
  >();

  // Scores pieces by proximity to the current view so the batch pool and
  // fragment chunk priorities favor near, on-screen pieces first. Piece
  // centers arrive in nm; meshModelResolution converts them into the mesh's
  // own voxel model space (falls back to treating nm as model units when
  // absent).
  spatialIndex = new FragmentSpatialIndex(this.parameters.meshModelResolution);

  // Streaming batch reader for fragments the manifest resolved into a shard
  // (no split-piece `url`); coalesces many piece reads issued in the same
  // tick into a single POST instead of one range request per piece.
  // Out-of-frustum pieces stay in the pool but sort after every in-view piece.
  fragmentBatch = new FragmentBatchReader(
    async (pieceIds, signal) => {
      const { fetchOkImpl, baseUrl } = this.manifestHttpSource;
      return fetchOkImpl(`${baseUrl}/fragments_batch`, {
        method: "POST",
        body: JSON.stringify({ pieces: pieceIds }),
        signal,
      });
    },
    isUnsupportedFragmentBatchError,
    (a, b) => this.spatialIndex.compare(a, b),
  );

  constructor(rpc: RPC, options: any) {
    super(rpc, options);
    // Move calcada mesh manifest + fragment downloads to their own download
    // pool (sourceQueueLevel 1) so they never contend for the level-0 slots
    // that 2D slice chunks use. Otherwise mesh chunks — which carry a far
    // higher chunk priority than slice chunks — monopolize the shared 100-slot
    // budget after an edit and stall the 2D data the user is looking at.
    // Calcada's own mesh sources are a different class and stay on level 0.
    this.sourceQueueLevel = 1;
    this.fragmentSource.sourceQueueLevel = 1;
    if (options.branchId !== undefined) {
      const branchId: SharedWatchableValue<number> = rpc.get(options.branchId);
      this.branchId = branchId;
      if (this.parameters.timestampMs !== undefined) {
        // First: a retry from the previous branch would start a second
        // download of a chunk that is already being read again.
        this.registerDisposer(
          branchId.changed.add(() => this.cancelManifestRetries()),
        );
      }
      rereadPastChunksOnBranchChange(this, branchId);
    }
  }

  private cancelManifestRetries() {
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
  }

  addNewSegment(segment: bigint) {
    const { newSegments } = this;
    newSegments.add(segment);
    const TEN_MINUTES = 1000 * 60 * 10;
    setTimeout(() => {
      newSegments.delete(segment);
    }, TEN_MINUTES);
  }

  // Fire-and-forget manifest fetch for a root likely to be selected next.
  // Warms calcada's server-side root-pieces/frag-location caches (the cold
  // /manifest cost) and stashes frag_locations for downloadFragment's direct range-read fast path;
  // the chunk system still performs the real fetch when the root turns
  // visible.
  prefetchManifest(segment: bigint) {
    const { parameters } = this;
    if (isBaseSegmentId(segment, parameters.nBitsForLayerId)) return;
    if (this.chunks.has(getObjectKey(segment))) return;
    const { fetchOkImpl, baseUrl } = this.manifestHttpSource;
    const branchId = this.branchId?.value ?? parameters.branchId;
    const manifestPath = buildManifestPath(
      segment,
      parameters.lod,
      branchId,
      parameters.timestampMs,
    );
    void fetchOkImpl(baseUrl + manifestPath, {})
      .then((response) => response.json())
      .then((response) => {
        const fragLocations = response?.frag_locations;
        if (fragLocations && typeof fragLocations === "object") {
          for (const piece of Object.keys(fragLocations)) {
            const l = fragLocations[piece];
            this.fragLocations.set(`${piece}:0`, {
              shard: l.shard,
              offset: l.offset,
              dracoLength: l.draco_length,
              manifestLength: l.manifest_length,
              url: l.url,
            });
          }
        }
        const fragments = response?.fragments;
        if (Array.isArray(fragments)) {
          this.spatialIndex.setFromManifest(
            fragments,
            response?.frag_centers,
            response?.frag_radii,
          );
        }
      })
      .catch(() => undefined);
  }

  // Force a re-download of a root whose manifest is already cached. A keep-whole
  // piece split keeps the root id but changes its leaves, so addNewSegment alone
  // (which only re-fetches manifests the mesh layer requests fresh) never
  // refreshes it. Requeue the cached manifest chunk and mark it new so the
  // backoff loop keeps re-fetching until the async per-piece mesh lands.
  refreshSegment(segment: bigint) {
    this.addNewSegment(segment);
    const chunk = this.chunks.get(getObjectKey(segment)) as
      | ManifestChunk
      | undefined;
    if (chunk !== undefined) {
      this.chunkManager.queueManager.updateChunkState(chunk, ChunkState.QUEUED);
    }
  }

  disposed() {
    this.cancelManifestRetries();
    super.disposed();
  }

  async download(chunk: ManifestChunk, signal: AbortSignal) {
    const { parameters, newSegments, manifestRequestCount } = this;
    if (isBaseSegmentId(chunk.objectId, parameters.nBitsForLayerId)) {
      return decodeManifestChunk(chunk, { fragments: [] });
    }
    const { fetchOkImpl, baseUrl } = this.manifestHttpSource;
    const branchId = this.branchId?.value ?? parameters.branchId;
    const manifestPath = buildManifestPath(
      chunk.objectId,
      parameters.lod,
      branchId,
      parameters.timestampMs,
    );
    const requestedFor = layersShowing(branchId, parameters.timestampMs);
    let response: any;
    try {
      response = await (
        await fetchOkImpl(baseUrl + manifestPath, { signal })
      ).json();
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        this.manifestAttempts.delete(chunk);
        throw error;
      }
      const attemptCount = this.manifestAttempts.get(chunk) ?? 0;
      if (shouldRetryManifestDownload(attemptCount)) {
        this.manifestAttempts.set(chunk, attemptCount + 1);
        const timer = setTimeout(() => {
          this.retryTimers.delete(timer);
          if (this.wasDisposed) return;
          this.chunkManager.queueManager.updateChunkState(
            chunk,
            ChunkState.QUEUED,
          );
        }, nextManifestRetryDelayMs(attemptCount));
        this.retryTimers.add(timer);
        return decodeManifestChunk(chunk, { fragments: [] });
      }
      this.manifestAttempts.delete(chunk);
      throw error;
    }
    // A cancelled download must not fill a chunk that is being read again.
    if (parameters.timestampMs !== undefined) signal.throwIfAborted();
    this.manifestAttempts.delete(chunk);
    // Stash calcada's per-piece byte-ranges (if any) so downloadFragment can
    // read each piece in one direct-from-bucket range request.
    const fragLocations = response?.frag_locations;
    if (fragLocations && typeof fragLocations === "object") {
      for (const piece of Object.keys(fragLocations)) {
        const l = fragLocations[piece];
        this.fragLocations.set(`${piece}:0`, {
          shard: l.shard,
          offset: l.offset,
          dracoLength: l.draco_length,
          manifestLength: l.manifest_length,
          url: l.url,
        });
      }
    }
    // Link every piece the manifest lists to its root (chunk.objectId), so a 3D
    // mesh pick anywhere on the mesh resolves piece->root even over a part with no
    // loaded 2D chunk (whose LUT trailer would otherwise be the only source of the
    // mapping). The manifest is fetched for a currently-visible root, so its
    // piece->root is current; linkEquivalences is link-once, so it never
    // overrides a piece the authoritative LUT already mapped, and
    // refreshChunkSources clears equivalences after every edit. Fragment ids are
    // strings ("{piece}:0", per getFragmentPickId).
    const fragments = (response as { fragments?: unknown })?.fragments;
    const hasFragments = Array.isArray(fragments) && fragments.length > 0;
    if (hasFragments) {
      this.spatialIndex.setFromManifest(
        fragments,
        response?.frag_centers,
        response?.frag_radii,
      );
    }
    const chunkIdentifier = manifestPath;
    // A merge marks its root "new" so we keep polling until calcada's async
    // mesh-generation job actually publishes fragments for it; once a
    // download for this root has returned real fragments, stop polling
    // rather than continuing on the fixed schedule for the full 10-minute
    // newSegments window.
    if (newSegments.has(chunk.objectId) && !hasFragments) {
      const requestCount = (manifestRequestCount.get(chunkIdentifier) ?? 0) + 1;
      manifestRequestCount.set(chunkIdentifier, requestCount);
      setTimeout(
        () => {
          this.chunkManager.queueManager.updateChunkState(
            chunk,
            ChunkState.QUEUED,
          );
        },
        2 ** requestCount * 1000,
      );
    } else {
      manifestRequestCount.delete(chunkIdentifier);
    }
    if (hasFragments) {
      const pieces = new BigUint64Array(fragments.length);
      const roots = new BigUint64Array(fragments.length);
      let count = 0;
      for (const frag of fragments) {
        const fragmentString = String(frag);
        const colon = fragmentString.indexOf(":");
        try {
          pieces[count] = BigInt(
            colon === -1 ? fragmentString : fragmentString.slice(0, colon),
          );
          roots[count] = chunk.objectId;
          count++;
        } catch {
          // skip malformed fragment id
        }
      }
      if (count > 0) {
        linkEquivalences(
          pieces.subarray(0, count),
          roots.subarray(0, count),
          (layer) => {
            const requested = requestedFor.get(layer);
            return (
              requested !== undefined && sameLutView(requested, layer.lutView)
            );
          },
        );
      }
    }
    return decodeManifestChunk(chunk, response);
  }

  async downloadFragment(chunk: FragmentChunk, signal: AbortSignal) {
    // Fast path: calcada resolved this piece's byte-range, so read the combined
    // [Draco][manifest] blob in one range request straight from the bucket — no
    // client-side shard/minishard resolution.
    const loc = this.fragLocations.get(chunk.fragmentId!);
    if (loc !== undefined) {
      if (this.fragmentBatch.supported !== false && loc.url === undefined) {
        try {
          const { draco, manifest } = await this.fragmentBatch.read(
            chunk.fragmentId!,
            signal,
          );
          const { data: rawMesh } = await requestAsyncComputation(
            decodeCalcadaMultilodMesh,
            signal,
            [manifest.buffer, draco.buffer],
            manifest,
            draco,
            this.parameters.vertexQuantizationBits,
            this.parameters.lod,
          );
          if (rawMesh && rawMesh.vertexPositions.length > 0) {
            assignMeshFragmentData(chunk, rawMesh);
          } else {
            assignEmptyMesh(chunk);
          }
          return;
        } catch (error) {
          if (signal.aborted) throw error;
          // Endpoint missing or this piece failed in the batch: fall through
          // to the per-piece direct read below.
        }
      }
      let combined: Uint8Array;
      if (loc.url) {
        // Split-piece mesh lives in mesh_write_dir (a different bucket than the
        // source shards); fetch the whole [Draco][manifest] blob via calcada's
        // authenticated proxy rather than resolving shard against the source.
        const resp = await this.manifestHttpSource.fetchOkImpl(loc.url, {
          signal,
        });
        combined = new Uint8Array(await resp.arrayBuffer());
      } else {
        const combinedResponse = await readKvStore(
          this.fragmentKvStore.store,
          `${this.fragmentKvStore.path}${loc.shard}`,
          {
            signal,
            byteRange: {
              offset: loc.offset,
              length: loc.dracoLength + loc.manifestLength,
            },
            throwIfMissing: true,
            strictByteRange: true,
          },
        );
        combined = new Uint8Array(
          await combinedResponse.response.arrayBuffer(),
        );
      }
      const dracoU8 = combined.slice(0, loc.dracoLength);
      const manifestU8 = combined.slice(loc.dracoLength);
      const { data: rawMesh } = await requestAsyncComputation(
        decodeCalcadaMultilodMesh,
        signal,
        [manifestU8.buffer, dracoU8.buffer],
        manifestU8,
        dracoU8,
        this.parameters.vertexQuantizationBits,
        this.parameters.lod,
      );
      if (rawMesh && rawMesh.vertexPositions.length > 0) {
        assignMeshFragmentData(chunk, rawMesh);
      } else {
        assignEmptyMesh(chunk);
      }
      return;
    }

    const { shardedKvStore } = this;
    if (shardedKvStore === undefined) {
      // Legacy unsharded mesh: fetch the whole per-piece Draco object.
      const { response } = await downloadFragment(
        this.fragmentKvStore,
        chunk.fragmentId!,
        this.parameters,
        signal,
      );
      await decodeDracoFragmentChunk(
        chunk,
        new Uint8Array(await response.arrayBuffer()),
        signal,
      );
      return;
    }

    // Sharded multilod-draco: read the piece's manifest, then the Draco blob
    // that precedes it in the shard, decode + place client-side.
    const pieceId = BigInt(chunk.fragmentId!.replace(/:0$/, ""));
    const readResult = await shardedKvStore.readWithShardInfo(pieceId, {
      signal,
    });
    if (readResult === undefined) {
      // Missing piece (e.g. mesh not generated yet) → render nothing, don't crash.
      assignEmptyMesh(chunk);
      return;
    }
    const { response: manifestResponse, shardInfo } = readResult;
    const manifestU8 = new Uint8Array(
      await manifestResponse.response.arrayBuffer(),
    );
    // Parse here only to size the Draco byte-range; the pool re-parses to decode.
    const manifest = parseMultilodManifest(manifestU8);
    if (manifest.totalDracoSize === 0) {
      assignEmptyMesh(chunk);
      return;
    }

    const dracoResponse = await readKvStore(
      this.fragmentKvStore.store,
      shardInfo.shardPath,
      {
        signal,
        byteRange: {
          offset: shardInfo.offset - manifest.totalDracoSize,
          length: manifest.totalDracoSize,
        },
        throwIfMissing: true,
        strictByteRange: true,
      },
    );
    const dracoU8 = new Uint8Array(await dracoResponse.response.arrayBuffer());
    // Decode + place on the async-computation pool so a neuron's pieces decode
    // in parallel across workers instead of serializing on the chunk thread.
    const { data: rawMesh } = await requestAsyncComputation(
      decodeCalcadaMultilodMesh,
      signal,
      [manifestU8.buffer, dracoU8.buffer],
      manifestU8,
      dracoU8,
      this.parameters.vertexQuantizationBits,
      this.parameters.lod,
    );
    if (rawMesh && rawMesh.vertexPositions.length > 0) {
      assignMeshFragmentData(chunk, rawMesh);
    } else {
      assignEmptyMesh(chunk);
    }
  }

  private fragmentAdmission = new FragmentAdmissionLatch();

  getFragmentDownloadSlots(chunk: FragmentChunk): number | undefined {
    const fragmentId = chunk.fragmentId;
    if (fragmentId === null) return undefined;
    // Latched per download (see FragmentAdmissionLatch): the queue reads this
    // at both the charge and release transitions, and both inputs below can
    // change in between, so an unlatched value would leak queue capacity.
    return this.fragmentAdmission.get(chunk, fragmentId, () => {
      // Free admission only once batch support is CONFIRMED. While support
      // is still unknown (before the first POST resolves), pieces charge
      // normal slots: if the server turns out to lack the endpoint, the
      // first wave falls back to per-piece direct reads and must stay
      // slot-throttled — admission-free chunks would stampede GCS with the
      // whole neuron at once.
      if (this.fragmentBatch.supported !== true) return undefined;
      const loc = this.fragLocations.get(fragmentId);
      if (loc === undefined || loc.url !== undefined) return undefined;
      // Batchable pieces are admission-free so the whole neuron enqueues in
      // one promotion pass and lands in the same batch tick; the batch
      // reader (2000/POST, 4 POSTs in flight) is the effective throttle.
      return 0;
    });
  }

  getFragmentKey(objectKey: string | null, fragmentId: string) {
    objectKey;
    return getCalcadaFragmentKey(fragmentId);
  }

  updateFragmentSpatialHint(hint: FragmentSpatialHint | null) {
    this.spatialIndex.updateHint(hint);
  }

  getFragmentPriorityBias(fragmentId: string): number {
    return this.spatialIndex.priorityBias(fragmentId);
  }
}

class LeavesManyProxy {
  pendingRequests = new Map<
    string,
    [Signal<(response: any) => void>, Uint64Set, AbortController]
  >();

  constructor(private httpSource: HttpSource) {}

  getQueueSizeForBounds(bounds: string) {
    const requestsForBounds = this.pendingRequests.get(bounds);
    return requestsForBounds ? requestsForBounds[1].size : 0;
  }

  async request(
    segment: bigint,
    bounds: string,
    signal: AbortSignal,
  ): Promise<any> {
    const { pendingRequests } = this;
    let pendingRequest = pendingRequests.get(bounds);
    if (!pendingRequest) {
      const requestSignal = new Signal<(request: any) => void>();
      const abortController = new AbortController();
      const segments = new Uint64Set();
      pendingRequest = [requestSignal, segments, abortController];
      pendingRequests.set(bounds, pendingRequest);
      setTimeout(async () => {
        pendingRequests.delete(bounds);
        const { fetchOkImpl, baseUrl } = this.httpSource;
        try {
          const response = await fetchOkImpl(
            `${baseUrl}/leaves_many?int64_as_str=1&bounds=${bounds}`,
            {
              method: "POST",
              body: JSON.stringify({
                node_ids: segments.toJSON(),
              }),
              signal: abortController.signal,
            },
          ).then((res) => res.json());
          requestSignal.dispatch(response);
        } catch (e) {
          requestSignal.dispatch(e);
        }
      }, 0);
    }
    const [requestSignal, segments, abortController] = pendingRequest;
    segments.add(segment);
    signal.addEventListener("abort", () => {
      segments.delete(segment);
      if (segments.size === 0) {
        abortController.abort();
      }
    });
    return new Promise((f, r) => {
      const unregister = requestSignal.add((response) => {
        unregister();
        if (response instanceof Error) {
          r(response);
        } else {
          f(response[segment.toString()]);
        }
      });
    });
  }
}

export class ChunkedGraphChunk extends Chunk {
  chunkGridPosition: Float32Array;
  source: CalcadaChunkedGraphChunkSource | null = null;
  segment: bigint;
  leaves: BigUint64Array = new BigUint64Array(0);
  chunkDataSize: Uint32Array | null;

  initializeVolumeChunk(key: string, chunkGridPosition: Float32Array) {
    super.initialize(key);
    this.chunkGridPosition = Float32Array.from(chunkGridPosition);
  }

  get downloadSlots(): number {
    const { source, bounds } = this;
    if (!source || !bounds) return super.downloadSlots;
    const queueSize = source.leavesManyProxy.getQueueSizeForBounds(bounds);
    // requests that can be bundled with a prior request are considered free
    return queueSize > 0 ? 0 : super.downloadSlots;
  }

  get bounds() {
    const { source } = this;
    if (!source) return undefined;
    const chunkPosition = computeChunkBounds(source, this);
    const chunkDataSize = this.chunkDataSize!;
    return (
      `${chunkPosition[0]}-${chunkPosition[0] + chunkDataSize[0]}_` +
      `${chunkPosition[1]}-${chunkPosition[1] + chunkDataSize[1]}_` +
      `${chunkPosition[2]}-${chunkPosition[2] + chunkDataSize[2]}`
    );
  }

  initializeChunkedGraphChunk(
    key: string,
    chunkGridPosition: Float32Array,
    segment: bigint,
  ) {
    this.initializeVolumeChunk(key, chunkGridPosition);
    this.chunkDataSize = null;
    this.systemMemoryBytes = 16;
    this.gpuMemoryBytes = 0;
    this.segment = segment;
  }

  downloadSucceeded() {
    this.systemMemoryBytes = 16; // this.segment
    this.systemMemoryBytes += this.leaves.byteLength;
    this.queueManager.updateChunkState(this, ChunkState.SYSTEM_MEMORY_WORKER);
    if (this.priorityTier < ChunkPriorityTier.RECENT) {
      this.source!.chunkManager.scheduleUpdateChunkPriorities();
    }
    super.downloadSucceeded();
  }

  freeSystemMemory() {
    this.leaves = new BigUint64Array(0);
  }
}

function decodeChunkedGraphChunk(leaves: string[]) {
  return BigUint64Array.from(leaves, parseUint64);
}

@registerSharedObject()
export class CalcadaChunkedGraphChunkSource extends WithParameters(
  WithSharedKvStoreContextCounterpart(ChunkSource),
  ChunkedGraphSourceParameters,
) {
  spec: ChunkedGraphChunkSpecification;
  declare chunks: Map<string, ChunkedGraphChunk>;
  tempChunkDataSize: Uint32Array;
  tempChunkPosition: Float32Array;
  leavesManyProxy: LeavesManyProxy;

  httpSource = getHttpSource(
    this.sharedKvStoreContext.kvStoreContext,
    this.parameters.url,
  );

  constructor(rpc: RPC, options: any) {
    super(rpc, options);
    this.spec = options.spec;
    const rank = this.spec.rank;
    this.tempChunkDataSize = new Uint32Array(rank);
    this.tempChunkPosition = new Float32Array(rank);
    this.leavesManyProxy = new LeavesManyProxy(this.httpSource);
  }

  async download(chunk: ChunkedGraphChunk, signal: AbortSignal): Promise<void> {
    const { segment, bounds } = chunk;
    if (!bounds) return;
    const request = this.leavesManyProxy.request(segment, bounds, signal);
    await this.withErrorMessage(
      request,
      `Fetching leaves of segment ${chunk.segment} in region ${bounds}: `,
    )
      .then((res) => {
        verifyStringArray(res);
        chunk.leaves = decodeChunkedGraphChunk(res);
      })
      .catch((err) => {
        if (err instanceof Error && err.name === "AbortError") return;
        console.error(err);
      });
  }

  getChunk(chunkGridPosition: Float32Array, segment: bigint) {
    const key = `${vec3Key(chunkGridPosition)}-${segment}`;
    let chunk = <ChunkedGraphChunk>this.chunks.get(key);

    if (chunk === undefined) {
      chunk = this.getNewChunk_(ChunkedGraphChunk);
      chunk.initializeChunkedGraphChunk(key, chunkGridPosition, segment);
      this.addChunk(chunk);
    }
    return chunk;
  }

  async withErrorMessage<T>(
    promise: Promise<T>,
    errorPrefix: string,
  ): Promise<T> {
    return promise.catch(async (e) => {
      if (e instanceof HttpError && e.response) {
        const msg = await parseCalcadaError(e);
        throw new Error(`[${e.response.status}] ${errorPrefix}${msg ?? ""}`);
      }
      throw e;
    });
  }
}

interface ChunkedGraphRenderLayerAttachmentState {
  displayDimensionRenderInfo: DisplayDimensionRenderInfo;
  transformedSource?: TransformedSource<
    ChunkedGraphLayer,
    CalcadaChunkedGraphChunkSource
  >;
}

@registerSharedObject(CHUNKED_GRAPH_LAYER_RPC_ID)
export class ChunkedGraphLayer extends withSegmentationLayerBackendState(
  withSharedVisibility(withChunkManager(RenderLayerBackend)),
) {
  source: CalcadaChunkedGraphChunkSource;
  localPosition: SharedWatchableValue<Float32Array>;
  leafRequestsActive: SharedWatchableValue<boolean>;
  nBitsForLayerId: SharedWatchableValue<number>;
  /** The view whose LUT the layer holds. */
  lutView: LutView;

  constructor(rpc: RPC, options: any) {
    super(rpc, options);
    this.source = this.registerDisposer(
      rpc.getRef<CalcadaChunkedGraphChunkSource>(options.source),
    );
    this.localPosition = rpc.get(options.localPosition);
    this.leafRequestsActive = rpc.get(options.leafRequestsActive);
    this.nBitsForLayerId = rpc.get(options.nBitsForLayerId);
    this.lutView = options.lutView;

    // Register this layer so CalcadaVolumeChunkSource.download can apply
    // the chunk's piece→root LUT trailer to the equivalences of the layers
    // showing the view it was read for.
    allActiveChunkedGraphLayers.add(this);
    this.registerDisposer(() => {
      allActiveChunkedGraphLayers.delete(this);
    });

    this.registerDisposer(
      this.chunkManager.recomputeChunkPriorities.add(() => {
        this.updateChunkPriorities();
      }),
    );
  }

  /**
   * Starts an empty LUT for `lutView`. Always cleared here: the page sends its
   * own clear only when its LUT is not empty, and a pair left behind would
   * keep the new view's root for that piece from ever being linked.
   */
  showLutView(lutView: LutView) {
    this.lutView = lutView;
    const { segmentEquivalences } = this;
    if (segmentEquivalences.disjointSets.clear()) {
      segmentEquivalences.changed.dispatch();
    }
    segmentEquivalences.flushTableMirror();
  }

  attach(
    attachment: RenderLayerBackendAttachment<
      RenderedViewBackend,
      ChunkedGraphRenderLayerAttachmentState
    >,
  ): void {
    const scheduleUpdateChunkPriorities = () =>
      this.chunkManager.scheduleUpdateChunkPriorities();
    const { view } = attachment;
    attachment.registerDisposer(scheduleUpdateChunkPriorities);
    attachment.registerDisposer(
      view.projectionParameters.changed.add(scheduleUpdateChunkPriorities),
    );
    attachment.registerDisposer(
      view.visibility.changed.add(scheduleUpdateChunkPriorities),
    );
    attachment.state = {
      displayDimensionRenderInfo:
        view.projectionParameters.value.displayDimensionRenderInfo,
    };
  }

  // Used for the sliceview to set a limit on when to
  // make get_leaves to the ChunkedGraph
  get renderRatioLimit() {
    return RENDER_RATIO_LIMIT;
  }

  private updateChunkPriorities() {
    const { chunkManager } = this;
    chunkManager.registerLayer(this);
    for (const attachment of this.attachments.values()) {
      const { view } = attachment;
      if (view.visibility.value === Number.NEGATIVE_INFINITY) {
        continue;
      }
      const attachmentState =
        attachment.state! as ChunkedGraphRenderLayerAttachmentState;
      const { transformedSource: tsource } = attachmentState;
      if (!tsource) {
        continue;
      }
      const projectionParameters = view.projectionParameters
        .value as SliceViewProjectionParameters;
      const pixelSize = projectionParameters.pixelSize * 1.1;
      const smallestVoxelSize = tsource.effectiveVoxelSize;
      this.leafRequestsActive.value =
        this.renderRatioLimit >= pixelSize / Math.min(...smallestVoxelSize);
      return;
    }
  }
}

registerRPC(CHUNKED_GRAPH_RENDER_LAYER_UPDATE_SOURCES_RPC_ID, function (x) {
  const view = this.get(x.view) as RenderedViewBackend;
  const layer = this.get(x.layer) as ChunkedGraphLayer;
  const attachment = layer.attachments.get(
    view,
  )! as RenderLayerBackendAttachment<
    RenderedViewBackend,
    ChunkedGraphRenderLayerAttachmentState
  >;
  attachment.state!.transformedSource = deserializeTransformedSources<
    SliceViewChunkSourceBackend,
    ChunkedGraphLayer
  >(this, x.sources, layer)[0][0] as unknown as TransformedSource<
    ChunkedGraphLayer,
    CalcadaChunkedGraphChunkSource
  >;
  attachment.state!.displayDimensionRenderInfo = x.displayDimensionRenderInfo;
  layer.chunkManager.scheduleUpdateChunkPriorities();
});

registerRPC(CALCADA_LUT_VIEW_RPC_ID, function (x) {
  const layer = this.get(x.layer) as ChunkedGraphLayer | undefined;
  // Undefined once the layer is removed.
  layer?.showLutView(x.lutView);
});

registerRPC(CALCADA_MESH_NEW_SEGMENT_RPC_ID, function (x) {
  const obj = <CalcadaMeshSource>this.get(x.rpcId);
  obj.addNewSegment(x.segment);
});

registerRPC(CALCADA_MESH_REFRESH_SEGMENT_RPC_ID, function (x) {
  const obj = <CalcadaMeshSource>this.get(x.rpcId);
  obj.refreshSegment(x.segment);
});

registerRPC(CALCADA_MESH_PREFETCH_SEGMENT_RPC_ID, function (x) {
  const obj = <CalcadaMeshSource>this.get(x.rpcId);
  obj.prefetchManifest(x.segment);
});
