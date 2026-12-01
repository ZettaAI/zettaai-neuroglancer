/**
 * @license
 * Copyright 2026 Calcada AI / Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * @file Phase-1 host wrapper around the `@zettaai/edit-session` library.
 *
 * Owns: the active `EditSession` instance, per-session adapter wiring, the
 * per-layer `LocalPatchStore` + `PatchedSegmentationRenderLayer` +
 * `PatchMirror` lifecycle, and the URL-restored session intent.
 *
 * Per `docs/edit-session-integration/architecture/02-module-layout.md`, this is
 * the single integration point — every other neuroglancer module that touches
 * the active session reads it through this host.
 */

import type {
  BoundingBoxVoxels,
  ChunkSubregion,
  ChunkVoxelBuffer,
  CommitResult,
  EditSessionAdapters,
  EditSessionConfig,
  HistoryPolicy,
  LayerId,
  LayerMetadata,
  LayerSelection,
  ReadonlyChunkVoxelBuffer,
  Resolution as ResolutionType,
  SaveResult,
  SavePayload,
  SaveLayerOutcome,
  SavedChunk,
} from "@zettaai/edit-session";
import {
  ChunkId as ChunkIdFactory,
  collectDirtyChunks,
  DEFAULT_HISTORY_POLICY,
  EditSession,
  InvalidSessionConfigError,
  OverlayKey,
  Resolution,
  scaleFor,
  SessionPhaseViolationError,
  layerId as toLayerId,
  sessionId as toSessionId,
} from "@zettaai/edit-session";
import { debounce } from "lodash-es";

import {
  type CoordinateSpace,
  coordinateSpaceFromJson,
  coordinateSpaceToJson,
} from "#src/coordinate_transform.js";
import { deferContentHashing } from "#src/editing/adapters/deferred_content_hash.js";
import { boundHistoryReplayScans } from "#src/editing/adapters/history_replay_hints.js";
import { createChunkBufferAllocator } from "#src/editing/adapters/ng_chunk_buffer_allocator.js";
import { NgChunkSource } from "#src/editing/adapters/ng_chunk_source.js";
import { NgClock } from "#src/editing/adapters/ng_clock.js";
import { NgCommitTarget } from "#src/editing/adapters/ng_commit_target.js";
import { NgLayerMetadataSource } from "#src/editing/adapters/ng_layer_metadata_source.js";
import { NgLogger } from "#src/editing/adapters/ng_logger.js";
import {
  NgSaveTarget,
  resolveDataSourceUrl,
} from "#src/editing/adapters/ng_save_target.js";
import { NgSessionLockAdapter } from "#src/editing/adapters/ng_session_lock.js";
import {
  hasAnySaveBackend,
  registerDefaultSaveBackend,
  saveBackendRegistryChanged,
} from "#src/editing/adapters/save_backend.js";
import { HttpSaveBackend } from "#src/editing/adapters/save_backends/http_save_backend.js";
import { mountSegmentListWidget } from "#src/editing/adapters/segment_list_widget.js";
import type { ChunkLoadProgressState } from "#src/editing/adapters/session_chunk_preloader.js";
import { BackendClient } from "#src/editing/backend/backend_client.js";
import type { BackendEndpoint } from "#src/editing/backend/backend_endpoint.js";
import {
  backendAuthExpiredChanged,
  backendEndpointChanged,
  clearBackendEndpoint,
  hasBackendEndpoint,
  isBackendAuthExpired,
  registerBackendEndpoint,
} from "#src/editing/backend/backend_endpoint.js";
import {
  buildTimeBackendEndpoint,
  logoutBuildTimeBackendAuth,
} from "#src/editing/backend/build_time_endpoint.js";
import {
  BRUSH_SIZE_PRESETS,
  nearestPresetSize,
  sizeToRadius,
} from "#src/editing/brush_size_presets.js";
import { BrushCursorPerspectiveOverlay } from "#src/editing/cursor/brush_cursor_perspective_overlay.js";
import { BrushCursorSliceOverlay } from "#src/editing/cursor/brush_cursor_slice_overlay.js";
import { BrushCursorState } from "#src/editing/cursor/brush_cursor_state.js";
import {
  FillCursorProgress,
  type FillProgressState,
} from "#src/editing/cursor/fill_cursor_progress.js";
import type { DraftReason, EditDraft } from "#src/editing/draft/edit_draft.js";
import { draftIdForRegion } from "#src/editing/draft/edit_draft.js";
import { EditDraftStore } from "#src/editing/draft/edit_draft_store.js";
import {
  editHistoryPolicy,
  maxFillHistoryBytes,
} from "#src/editing/edit_history_budget.js";
import { IdleEditHotkeyBinder } from "#src/editing/idle_edit_hotkey_binder.js";
import { LocalPatchStore } from "#src/editing/local_patch_store.js";
// PatchMirror is created by step 9 of Phase 1; this file's runtime import
// resolves once that step lands. Assumed constructor signature:
//   new PatchMirror(session, layerId, store, logger)
// where the mirror subscribes to `session.dirty` chunk events for `layerId`
// and writes the resulting overlay bytes into `store.writeFullChunk(...)`.
import { PatchMirror } from "#src/editing/overlay/patch_mirror.js";
import { sessionChunkDataSize } from "#src/editing/overlay/session_chunk_data_size.js";
import { sessionEditBaselineReader } from "#src/editing/overlay/session_edit_baseline.js";
import {
  PaintedVolumeGpuLossGuard,
  reachableSessionStorage,
} from "#src/editing/painted_volume/painted_volume_gpu_loss_guard.js";
import type { PaintedVolumeHostPort } from "#src/editing/painted_volume/painted_volume_host_binding.js";
import { PaintedVolumeHostBinding } from "#src/editing/painted_volume/painted_volume_host_binding.js";
import type { LockedLayerRegion } from "#src/editing/painted_volume/painted_volume_memory_budget.js";
import type { BaselineVoxelView } from "#src/editing/painted_volume/painted_volume_occupancy.js";
import type { PaintedVolumePreviewSummary } from "#src/editing/painted_volume/painted_volume_preview_summary.js";
import type { PaintedVolumeSessionInputs } from "#src/editing/painted_volume/painted_volume_session_preview.js";
import { createSessionPaintedVolumePreview } from "#src/editing/painted_volume/painted_volume_session_preview.js";
import type { SegmentColor } from "#src/editing/param_status_overlay.js";
import { PatchTextureCache } from "#src/editing/patch_texture_cache.js";
// Side-effect: attaches `window.__editPaintBench` for the Playwright paint
// benchmark (a dev tool, like `window.__paintProfiler` — only does work when
// invoked). Tree-shake-safe: no value import.
import "#src/editing/benchmarks/edit_paint_bench.js";
import { PointerEventBridge } from "#src/editing/pointer_event_bridge.js";
import { QuickRegionCapture } from "#src/editing/quick_region_capture.js";
import { reloadedOwnedRegion } from "#src/editing/reconcile/owned_region_reload.js";
import type { SaveConflictPolicy } from "#src/editing/reconcile/save_conflict_refusal.js";
import {
  refusesSave,
  SaveConflictError,
} from "#src/editing/reconcile/save_conflict_refusal.js";
import type {
  RemoteBaselineReaders,
  StaleBaselineScan,
} from "#src/editing/reconcile/stale_baseline_scan.js";
import { scanForStaleBaselines } from "#src/editing/reconcile/stale_baseline_scan.js";
import type { ClashWinner } from "#src/editing/reconcile/three_way_merge.js";
import { mergeOwnedRegion } from "#src/editing/reconcile/three_way_merge.js";
import {
  checkLayerCompat,
  regionResolution,
  regionVoxelSizeNm,
} from "#src/editing/region/edit_target_compat.js";
import type {
  ChunkOwnedGeometry,
  OwnedChunkWrite,
} from "#src/editing/region/owned_chunk_write.js";
import { planOwnedWrite } from "#src/editing/region/owned_chunk_write.js";
import { voxelCenterInBox } from "#src/editing/region/region_geometry.js";
import { EditRegionPerspectiveOverlay } from "#src/editing/region/region_perspective_overlay.js";
import { EditRegionSliceOverlay } from "#src/editing/region/region_slice_overlay.js";
import type { SessionRegionSnapshot } from "#src/editing/region/session_region_snapshot.js";
import {
  captureSessionRegions,
  writableScopes,
} from "#src/editing/region/session_region_snapshot.js";
import { EditSessionHotkeyBinder } from "#src/editing/session_hotkey_binder.js";
import type { PatchedMaskProvider } from "#src/editing/shaders/patched_mask_provider.js";
import { voxelDataTypeRange } from "#src/editing/tool_runtimes/mask_coord.js";
import { paintProfilerMetrics } from "#src/editing/tool_runtimes/paint_profiler_metrics.js";
import type { PaintingMaskConfig } from "#src/editing/tool_runtimes/paint_types.js";
import { DEFAULT_COVERAGE_THRESHOLD } from "#src/editing/tool_runtimes/paint_types.js";
import { PaintingCompute } from "#src/editing/tool_runtimes/painting_compute.js";
import {
  ConsumerPaintingTools,
  type PaintingSharedState,
  type ReadChunkAt,
} from "#src/editing/tool_runtimes/painting_tools.js";
import { DEFAULT_SPACING_FRACTION } from "#src/editing/tool_runtimes/stroke_geometry.js";
import {
  ZExtrapolationTool,
  zExtrapolationToolDefinition,
} from "#src/editing/tool_runtimes/z_extrapolation_tool.js";
import { TrackableEditPreferences } from "#src/editing/tooling/edit_preferences.js";
import { EditScope } from "#src/editing/tooling/edit_scope.js";
import type { EditToolContext } from "#src/editing/tooling/edit_tool.js";
import {
  readPersonalKeybinds,
  sameKeybindOverrides,
  watchPersonalKeybinds,
  writePersonalKeybinds,
  type EditKeybindOverrides,
} from "#src/editing/tooling/personal_keybinds.js";
import { SessionToolBinder } from "#src/editing/tooling/session_tool_binder.js";
import { ToolRegistry } from "#src/editing/tooling/tool_registry.js";
import {
  paintingPatchFromPersist,
  parseTooling,
  serializeTooling,
  type ToolingPersistState,
} from "#src/editing/tooling/tooling_persist.js";
import { layerKindOf, readsVersionedData } from "#src/editing/ui/layer_kind.js";
import type { SegmentationUserLayer } from "#src/layer/segmentation/index.js";
import { getSegmentEquivalences } from "#src/segmentation_display_state/base.js";
import { getBaseObjectColor } from "#src/segmentation_display_state/frontend.js";
import { SegmentationRenderLayer } from "#src/sliceview/volume/segmentation_renderlayer.js";
import { StatusMessage } from "#src/status.js";
import type { WatchableValueInterface } from "#src/trackable_value.js";
import { WatchableValue } from "#src/trackable_value.js";
import {
  DEFAULT_SIDE_PANEL_LOCATION,
  TrackableSidePanelLocation,
} from "#src/ui/side_panel_location.js";
import { serializeColor, useWhiteBackground } from "#src/util/color.js";
import { RefCounted } from "#src/util/disposable.js";
import { vec3, vec4 } from "#src/util/geom.js";
import { NullarySignal, Signal } from "#src/util/signal.js";
import type { Trackable } from "#src/util/trackable.js";
import type { Viewer } from "#src/viewer.js";

// ---------------------------------------------------------------------------
// Host-side configuration shape (modal-provided)
// ---------------------------------------------------------------------------

export interface HostSessionConfig {
  /** Voxel-space bbox snapshot at modal-submit time. */
  readonly bboxVoxelCoords: BoundingBoxVoxels;
  /**
   * The region's physical frame as a `CoordinateSpace` — the single source of
   * truth for the region's scale/units/names. Captured from the source the
   * bbox was measured in (the annotation's native `inputSpace` scales, with
   * the semantic `outputSpace` names). Persisted via `coordinateSpaceToJson`
   * (byte-identical to every other coordinate space in ngState) and the
   * library `Resolution` tag is derived from it on demand — neither is stored
   * twice (TM-299).
   */
  readonly regionSpace: CoordinateSpace;
  readonly layers: ReadonlyArray<{
    readonly layerId: LayerId;
    /**
     * Resolutions selected at session-entry time. Non-empty. The first entry
     * is the default painting resolution for writable layers; downstream
     * display is restricted to this set on both writable and read-only
     * layers. Every layer in the config is locked in memory for the duration
     * of the session (chunks held in PERMANENT residency).
     */
    readonly resolutions: readonly ResolutionType[];
    readonly writable: boolean;
  }>;
}

// ---------------------------------------------------------------------------
// URL-state shape (per architecture 08-state-ownership.md § URL state)
// ---------------------------------------------------------------------------

type Vec3Voxels = readonly [number, number, number];

/**
 * ngState `CoordinateSpace` JSON for the region's spatial axes:
 * `{ x: [scale, unit], y: [scale, unit], z: [scale, unit] }` — the exact
 * encoding {@link coordinateSpaceToJson} emits (scale in meters, unit `"m"`).
 * Parsed back via {@link coordinateSpaceFromJson}. Carries real physical scale
 * + unit, so the region is self-describing and relabel-stable.
 */
type RegionDimensionsJson = Record<string, readonly [number, string]>;

export interface EditSessionIntent {
  readonly layers: ReadonlyArray<{
    readonly layerId: LayerId;
    /** Non-empty. First entry is the default painting resolution. */
    readonly resolutions: readonly ResolutionType[];
    readonly writable: boolean;
  }>;
  /**
   * The edit region, stored **annotation-independent and layer-agnostic**
   * (TM-299). `lo`/`hi` are voxel coords in the self-describing frame given by
   * `dimensions` — a physical box bound to no layer. Per-layer conversion into
   * each writable layer's voxel grid happens at runtime, so storing the region
   * in any one layer's native frame is deliberately avoided. There is no
   * back-reference to the source annotation: restore depends solely on
   * `lo`/`hi` + `dimensions`.
   */
  readonly region: {
    readonly lo: Vec3Voxels;
    readonly hi: Vec3Voxels;
    readonly dimensions: RegionDimensionsJson;
  };
  /**
   * Persisted consumer tool state (TM-315, decision C): active tool id +
   * painting family config. Absent until the user has tools set up; restored
   * on reopen (validated against the session layers, dropped if stale).
   */
  readonly tooling?: ToolingPersistState;
}

/**
 * Trackable wrapping the persisted "session intent" block on `ngState`. The
 * value is `null` when no session has been opened (the default) and is
 * cleared on session discard / commit; saved sessions retain the block per
 * `07-data-flow.md` § G.
 */
export class TrackableEditSessionIntent implements Trackable {
  readonly value = new WatchableValue<EditSessionIntent | null>(null);
  readonly changed = new NullarySignal();

  constructor() {
    this.value.changed.add(this.changed.dispatch);
  }

  toJSON(): EditSessionIntent | null {
    return this.value.value;
  }

  restoreState(x: unknown): void {
    try {
      this.value.value = parseIntent(x);
    } catch {
      this.reset();
    }
  }

  reset(): void {
    this.value.value = null;
  }
}

function parseIntent(x: unknown): EditSessionIntent | null {
  if (x === null || x === undefined) return null;
  if (typeof x !== "object") throw new Error("not-an-object");
  const obj = x as Record<string, unknown>;
  const rawLayers = obj.layers;
  if (!Array.isArray(rawLayers)) throw new Error("invalid-layers");
  const layers = rawLayers.map((entry): EditSessionIntent["layers"][number] => {
    if (typeof entry !== "object" || entry === null) {
      throw new Error("invalid-layer-entry");
    }
    const e = entry as Record<string, unknown>;
    if (typeof e.layerId !== "string" || typeof e.writable !== "boolean") {
      throw new Error("invalid-layer-fields");
    }
    // Accept either the current `resolutions: string[]` shape or the legacy
    // `resolution: string` shape (pre-multi-resolution URL state).
    let resolutions: ResolutionType[];
    if (Array.isArray(e.resolutions)) {
      resolutions = e.resolutions.map((r) => {
        if (typeof r !== "string") throw new Error("invalid-resolution-entry");
        return r as ResolutionType;
      });
    } else if (typeof e.resolution === "string") {
      resolutions = [e.resolution as ResolutionType];
    } else {
      throw new Error("invalid-layer-fields");
    }
    if (resolutions.length === 0) throw new Error("empty-resolutions");
    return {
      layerId: toLayerId(e.layerId),
      resolutions,
      writable: e.writable,
    };
  });
  const tooling = parseTooling(obj.tooling);
  return {
    layers,
    region: parseRegion(obj),
    ...(tooling !== undefined ? { tooling } : {}),
  };
}

/** Parse the persisted region (`region: { lo, hi, dimensions }`). */
function parseRegion(
  obj: Record<string, unknown>,
): EditSessionIntent["region"] {
  const region = obj.region as Record<string, unknown> | undefined;
  if (region === undefined || typeof region !== "object") {
    throw new Error("invalid-region");
  }
  return {
    lo: parseVec3(region.lo, "region.lo"),
    hi: parseVec3(region.hi, "region.hi"),
    dimensions: parseRegionDimensions(region.dimensions),
  };
}

function parseVec3(value: unknown, label: string): Vec3Voxels {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(`invalid-${label}`);
  }
  return [Number(value[0]), Number(value[1]), Number(value[2])];
}

/**
 * Validate the persisted `dimensions` block and return it in ngState's
 * canonical `CoordinateSpace` JSON form. Validation and serialization are
 * delegated to the official helpers: {@link coordinateSpaceFromJson} throws on
 * a non-object, invalid dimension names, or uninterpretable units, and
 * {@link coordinateSpaceToJson} re-emits the canonical encoding — so the stored
 * block is always identical to how every other coordinate space in ngState is
 * serialized. Requires the three spatial dimensions.
 */
function parseRegionDimensions(raw: unknown): RegionDimensionsJson {
  const space = coordinateSpaceFromJson(raw);
  if (space.rank < 3) throw new Error("invalid-region-dimensions");
  return coordinateSpaceToJson(space) as RegionDimensionsJson;
}

// ---------------------------------------------------------------------------
// Per-session machinery container
// ---------------------------------------------------------------------------

interface PerLayerMachinery {
  readonly patchStore: LocalPatchStore;
  /**
   * The GPU texture cache. Implements `PatchedMaskProvider` and is
   * published into the layer's `editPatchOverlay` watchable so the base
   * `SegmentationRenderLayer` samples patch values directly — no
   * separate render layer is involved. Persists across commit/discard
   * teardown so committed patches stay visible.
   */
  readonly textureCache: PatchTextureCache;
  /**
   * Subscription bridging the active library overlay → `patchStore`. Set
   * while a session is active, replaced on each new `openSession`, and
   * cleared by `commitTeardown` (the backing `DirtyTracker` is gone after
   * commit so the mirror has nothing to listen to). `patchStore` and
   * `textureCache` persist across the gap so committed patches stay visible.
   */
  mirror: PatchMirror | undefined;
}

/**
 * Active region for a layer expressed in the viewer's DISPLAY coordinate
 * space (the same frame as `viewer.position.value` — i.e. voxels at the
 * display dimensions' configured scale). The shader converts each
 * fragment's chunk-grid voxel position to this same frame via
 * `uChunkToGlobal` (bound to `chunkLayout.transform` per source).
 *
 * We use display coords (not nm and not the session's chosen layer
 * resolution) because:
 *   - `chunkLayout.transform`'s output frame IS display coords, so the
 *     shader comparison is one matrix multiply away from a fragment's
 *     chunk-grid position regardless of which scale the viewer chose.
 *   - The user's bbox annotation is itself rendered in display coords by
 *     the annotation render layer — so this matches the visible yellow
 *     rectangle exactly.
 */
export interface ActiveRegion {
  readonly lo: readonly [number, number, number];
  readonly hi: readonly [number, number, number];
}

/** What {@link EditSessionHost.mergeConflicts} did, chunk by chunk. */
export interface MergeConflictsOutcome {
  /** Chunks combined. Every chunk with a baseline combines; none is dropped. */
  readonly mergedChunks: number;
  /** Voxels taken from the remote across merged chunks — their work, kept. */
  readonly acceptedFromRemote: number;
  /**
   * Voxels both sides changed differently, resolved to the remote's value.
   * The user's paint in them is gone, so non-zero is what makes "some of your
   * changes were discarded" true and what the save has to say afterwards.
   */
  readonly conflicted: number;
}

/** What {@link EditSessionHost.reloadConflictedChunks} replaced. */
export interface ReloadConflictedOutcome {
  /** Chunks whose local edits were dropped for the remote's bytes. */
  readonly reloadedChunks: number;
  /**
   * Chunks the remote could not be read for. Their local edits are untouched,
   * so they are still dirty and still unproven — the save that follows has to
   * scan rather than assume.
   */
  readonly unreadableChunks: number;
}

/** The owned box as a chunk-local subregion, for `commitWrites`. */
function ownedSubregion(owned: ChunkOwnedGeometry): ChunkSubregion {
  const origin = [0, 1, 2].map(
    (axis) => owned.ownedBox.start[axis] - owned.chunkBox.start[axis],
  ) as [number, number, number];
  const size = [0, 1, 2].map(
    (axis) => owned.ownedBox.end[axis] - owned.ownedBox.start[axis],
  ) as [number, number, number];
  return { origin, size };
}

/** A writable byte view over a chunk slot's buffer, whatever its voxel type. */
function asWritableBytes(buffer: ChunkVoxelBuffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/**
 * Progress of the save+verify pipeline (TM-352). See
 * {@link EditSessionHost.saveProgress}.
 */
export type SaveProgressState =
  | { readonly kind: "idle" }
  // Requests in flight (write, or a first read-back not yet answered) — this is
  // the "slow connection" case.
  | { readonly kind: "writing" }
  | {
      readonly kind: "verifying";
      readonly confirmed: number;
      readonly total: number;
    }
  // A read-back came back but did NOT confirm (the request succeeded, the data
  // just isn't verified yet), so we're making additional attempts — distinct
  // from a slow connection.
  | {
      readonly kind: "reverifying";
      readonly confirmed: number;
      readonly total: number;
      readonly attempt: number;
    }
  | {
      readonly kind: "failed";
      readonly unconfirmed: number;
      readonly total: number;
    };

/**
 * Read-back verification retry budget per chunk (TM-352). On a slow/flaky link
 * we keep retrying (the spinner stays up) rather than falsely reporting "saved";
 * after the last backoff a chunk that still can't be confirmed is surfaced as a
 * failure (never a false confirm). Cancellable at any point.
 */
const VERIFY_BACKOFF_MS: readonly number[] = [
  500, 1000, 2000, 4000, 8000, 8000,
];

/**
 * Read-backs in flight at once during save verification (TM-455). Each is one
 * `promiseInvoke` for a distinct chunk — the RPC layer is built for many
 * concurrent chunk requests — and they go to the storage origin, not the
 * backend the upload POSTs hit, so the two phases never contend. Matched to
 * `SAVE_UPLOAD_CONCURRENCY`, which the same reasoning sizes.
 */
const VERIFY_CONCURRENCY = 5;

const PAINTING_IN_PROGRESS_MESSAGE =
  "Painting is still in progress. Try again when it finishes.";

/**
 * Stands in for a layer whose committed chunks were painted under more than one
 * edit session, so no single region describes them. Saving such a layer is
 * refused rather than clipped to whichever session committed last.
 */
const REGION_SPANS_SESSIONS = Symbol("committed-region-spans-sessions");

/**
 * A cheap value that changes whenever the session's dirty set does.
 *
 * `DirtyTracker` bumps a per-layer counter on every `markChunkDirty` /
 * `markChunkRestoredToBaseline`, so comparing this across a window detects any
 * paint, erase or undo that landed inside it — including one that re-dirties a
 * chunk already in the set, which a size comparison alone would miss.
 */
function dirtyFingerprint(session: EditSession): string {
  const versions = session.config.layers.map((layer) =>
    session.dirty.getLayerVersion(layer.layerId),
  );
  return `${session.dirty.getDirtyChunks().size}:${versions.join(",")}`;
}

/**
 * Target on-screen brush diameter, in CSS pixels, used to seed the brush size
 * from the current zoom on first paint-tool activation. Chosen to be clearly
 * visible without dominating the slice; the user adjusts from here with `+`/`-`.
 */
const TARGET_BRUSH_DIAMETER_PX = 28;

/**
 * Why leaving the edit session is locked, shown on the disabled Exit-session
 * button when the embedding host calls `EditSessionHost.lockExit()` without a
 * reason of its own.
 */
export const DEFAULT_EXIT_LOCK_REASON =
  "The app embedding this viewer has locked leaving the edit session.";

// ---------------------------------------------------------------------------
// EditSessionHost
// ---------------------------------------------------------------------------

export class EditSessionHost extends RefCounted {
  // -- Public reactive state ------------------------------------------------
  readonly activeSession = new WatchableValue<EditSession | undefined>(
    undefined,
  );
  /**
   * The active tool id — consumer-owned tool selection (TM-315). Replaces the
   * library's removed `session.getActiveToolId()` / `active-tool-changed`.
   * `undefined` = cursor mode (no tool). The cursor overlay, hotkey binder,
   * pointer bridge, and `activeToolWorkingResolution` all read this.
   */
  readonly activeToolId = new WatchableValue<string | undefined>(undefined);
  /**
   * Session layers whose data does NOT overlap the edit region (TM-360). The
   * entry modal blocks a fresh open on this (so it is empty for a session
   * opened via the modal), but a session RESTORED from ngState is not blocked —
   * a layer's `info` may have changed, or the state may have been hand-edited —
   * so we surface the mismatch instead: the navigation summary warns, and the
   * painting target picker hides these layers so the user can't paint into a
   * region the layer has no data for (every write there would clip to nothing).
   * Computed in `instantiatePaintingTools`; cleared when the session ends.
   */
  readonly incompatibleLayers = new WatchableValue<ReadonlySet<LayerId>>(
    new Set(),
  );
  /**
   * Per-user edit-hotkey overrides (TM-315 runtime rebind): friendly action
   * name → key identifier(s). Merged by the session hotkey binder OVER the
   * build-time `custom-keybinds.json` defaults, so a rebind takes effect live.
   * Kept in this browser, not the viewer state, so a shared link never carries
   * them (`personal_keybinds.ts`); every tab of the site follows the same set.
   * Empty `{}` means "use the configured defaults". The binder watches this.
   */
  readonly editKeybindOverrides = new WatchableValue<EditKeybindOverrides>(
    readPersonalKeybinds(),
  );
  /**
   * Consumer-owned painting tools for the active session (TM-315), constructed
   * after `EditSession.open(...)`. Undefined when no session is active. The
   * pointer bridge dispatches input to it; the cursor overlay / hotkeys / UI
   * read its shared `state`.
   */
  private paintingTools: ConsumerPaintingTools | undefined;
  /** The active session's edit scope; set alongside `paintingTools`. */
  private editScope: EditScope | undefined;
  get painting(): ConsumerPaintingTools | undefined {
    return this.paintingTools;
  }
  /**
   * The z-extrapolation tool + run controller for the active session (TM-326),
   * constructed alongside the painting tools. Undefined when no session is
   * active. The panel reads its reactive state and drives runNextSlice/reset.
   */
  private zExtrapolationTool: ZExtrapolationTool | undefined;
  get zExtrapolation(): ZExtrapolationTool | undefined {
    return this.zExtrapolationTool;
  }
  /** Per-session tool activation/selection binder (TM-315). */
  private toolBinder: SessionToolBinder | undefined;
  /**
   * Per-session tool registry (TM-315) — the single source of truth for tool
   * identity (cursor kind, panel key, activation hotkey). The cursor overlay
   * and topbar read it instead of hardcoding tool-id lists. Undefined when no
   * session is active.
   */
  private _toolRegistry: ToolRegistry | undefined;
  get toolRegistry(): ToolRegistry | undefined {
    return this._toolRegistry;
  }
  /**
   * Fires when the per-session tool registry / painting tools are (re)built or
   * torn down (TM-315). The registry is constructed asynchronously after
   * `activeSession` is set, so UI that lists the registered tools (e.g. the
   * topbar tool buttons) must re-read `toolRegistry` on this signal rather than
   * only on session-open — otherwise it renders before the registry exists and
   * never picks it up.
   */
  readonly toolingChanged = new NullarySignal();
  /** Disposers for the per-session tooling-persistence subscriptions (TM-315). */
  private toolingSubscriptions: (() => void)[] = [];
  readonly state = new TrackableEditSessionIntent();
  /**
   * Cross-session edit preferences (TM-336): last-used resolution selection +
   * tool state, persisted independently of `state` so they survive an
   * open → close → open flow. Seeds the entry modal + fresh sessions; never
   * trusted as ground truth (always re-validated against fresh metadata).
   */
  readonly editPreferences = new TrackableEditPreferences();

  /**
   * Fired to request that the Enter-Edit-Session modal open. Dispatched by the
   * quick-region capture flow (TM-290) once a box has been drawn; the topbar
   * Edit button subscribes and opens the modal, pre-selecting the optional
   * bbox key (the `BboxSelectionModel` entry key of the just-drawn box).
   */
  readonly requestSessionEntry = new Signal<
    (preselectBboxKey?: string) => void
  >();

  /**
   * The save-all key was pressed. The topbar subscribes because it owns the save
   * flow (progress, conflict dialogs, toasts) a key press has to go through too.
   */
  readonly requestSaveAll = new NullarySignal();

  /** Owns the in-flight quick-region capture; lazily constructed. */
  private quickRegionCapture: QuickRegionCapture | undefined;

  /**
   * Per-tool side-panel locations (TM-294 rework). Each tool owns an
   * independent `TrackableSidePanelLocation`; the host's `selectTool()`
   * invariant guarantees at most one is `visible` at any time.
   *
   * The navigation (cursor) tool now has its own panel too (TM-338): a
   * read-only session summary. Selecting cursor / pressing Escape shows it
   * instead of collapsing the left column, so the field of view no longer
   * jumps when switching between a paint tool and navigation.
   *
   * All default to `side: "left"` and the same row/col so they visually
   * replace each other in the same slot.
   */
  readonly navPanelLocation = new TrackableSidePanelLocation({
    ...DEFAULT_SIDE_PANEL_LOCATION,
    side: "left",
  });
  readonly brushPanelLocation = new TrackableSidePanelLocation({
    ...DEFAULT_SIDE_PANEL_LOCATION,
    side: "left",
  });
  readonly eraserPanelLocation = new TrackableSidePanelLocation({
    ...DEFAULT_SIDE_PANEL_LOCATION,
    side: "left",
  });
  readonly fillPanelLocation = new TrackableSidePanelLocation({
    ...DEFAULT_SIDE_PANEL_LOCATION,
    side: "left",
  });
  readonly zExtrapPanelLocation = new TrackableSidePanelLocation({
    ...DEFAULT_SIDE_PANEL_LOCATION,
    side: "left",
  });
  readonly correspondencePanelLocation = new TrackableSidePanelLocation({
    ...DEFAULT_SIDE_PANEL_LOCATION,
    side: "left",
  });

  // -- Save cancellation ----------------------------------------------------
  private saveAbortController: AbortController | undefined;

  /**
   * Opened on first use, not at construction: most sessions never take a
   * draft, and opening IndexedDB throws in contexts (private windows, denied
   * storage) where the rest of the editor works fine.
   */
  private draftStore: EditDraftStore | undefined;

  /**
   * The active session's edit region as plain numbers, captured at open.
   *
   * Deliberately NOT cleared on teardown: `retryUnconfirmedSaves` and
   * `saveCommitted` both legitimately run after a session ends and still need
   * the region their chunks were painted under. A snapshot holds no
   * `EditSession`, so keeping it leaks nothing and cannot answer for a live
   * session that has since terminated.
   */
  private sessionRegions: SessionRegionSnapshot | undefined;

  /**
   * The region each layer's COMMITTED chunks were painted under.
   *
   * `commitTarget` deliberately outlives its session, but `sessionRegions` is
   * replaced by the next `openSession`. Clipping one task's committed chunks
   * to a LATER task's region is silent corruption: where the two regions
   * overlap it uploads the old session's UNPAINTED baseline over the new
   * task's voxels and never uploads the old task's paint — all on 200s, with
   * the layer reported saved and its buffer then discarded. So the region
   * travels with the committed bytes and dies with them.
   */
  private readonly committedRegions = new Map<
    LayerId,
    SessionRegionSnapshot | typeof REGION_SPANS_SESSIONS
  >();

  /**
   * The region every save clips to. Absent means no session has been opened in
   * this host, so nothing could legitimately be dirty — failing here beats
   * writing whole chunks over voxels another task owns.
   */
  private requireSessionRegions(): SessionRegionSnapshot {
    if (this.sessionRegions === undefined) {
      throw new Error(
        "No edit region captured: refusing to save without knowing which " +
          "voxels this task owns",
      );
    }
    return this.sessionRegions;
  }

  /**
   * Pair each dirty chunk with the voxels this save owns.
   *
   * `NgSaveTarget` plans the library's payload the same way, from the same
   * region snapshot through the same pure function, so the two derivations
   * agree chunk for chunk without the host and the library having to hand each
   * other the same object. Chunks that own nothing are dropped here: they are
   * not written, so they must not be verified or baselined either.
   */
  private async planOwnedWrites(
    chunks: readonly SavedChunk[],
  ): Promise<OwnedChunkWrite[]> {
    const regions = this.requireSessionRegions();
    // `undefined` records a layer whose metadata could not be resolved, so it
    // is attempted once rather than once per chunk.
    const metadataByLayer = new Map<LayerId, LayerMetadata | undefined>();
    const writes: OwnedChunkWrite[] = [];
    for (const chunk of chunks) {
      if (!metadataByLayer.has(chunk.layerId)) {
        // Per layer, and swallowed deliberately: a layer renamed or removed
        // mid-session must not abort the save for every OTHER layer. Dropping
        // its chunks here leaves `NgSaveTarget` to report that layer's own
        // failed outcome, which is what happened before this pre-pass existed.
        try {
          metadataByLayer.set(
            chunk.layerId,
            await this.layerMetadataSource.resolve(chunk.layerId),
          );
        } catch {
          metadataByLayer.set(chunk.layerId, undefined);
        }
      }
      const metadata = metadataByLayer.get(chunk.layerId);
      if (metadata === undefined) continue;
      const plan = planOwnedWrite(
        chunk,
        metadata,
        scaleFor(metadata, chunk.resolution),
        regions.boundsFor(chunk.layerId, chunk.resolution),
      );
      if ("write" in plan) writes.push(plan.write);
    }
    return writes;
  }

  /**
   * Reactive flag: whether a save started by `saveActive()` is currently in
   * flight. The topbar's Save button drives its loading state from this, and
   * the Exit-session button disables itself while it is `true` so a save can't
   * be interrupted by leaving the session. It also disables while
   * `exitLockReason` is set, and then shows the lock reason instead of the
   * saving one. Set `true` for the duration of `saveActive()` and reset in its
   * `finally` (covers success, failure, and cancellation alike).
   */
  readonly saveInProgress = new WatchableValue<boolean>(false);

  /**
   * Granular progress of the save+verify pipeline (TM-352), for the topbar:
   * `writing` (sending to the backend) → `verifying` (reading each saved chunk
   * back and confirming it matches) → `idle` (all confirmed) or `failed` (some
   * chunk could not be confirmed). Verification is the gate for "Saved"; the
   * spinner stays up the whole time `saveActive()` runs.
   */
  readonly saveProgress = new WatchableValue<SaveProgressState>({
    kind: "idle",
  });

  /**
   * Saved chunks (keyed `layer|res|chunk`) whose durability has NOT been
   * confirmed by read-back. Pending during verification and retained on
   * failure, so `hasUnconfirmedSaves()` can gate the `beforeunload` warning and
   * session exit — the user must never leave believing data is saved when it is
   * not — and `retryUnconfirmedSaves()` can re-send them (TM-352).
   */
  private readonly unconfirmedChunks = new Map<string, OwnedChunkWrite>();

  /** True while any saved chunk is still unconfirmed (in-flight or failed). */
  hasUnconfirmedSaves(): boolean {
    return this.unconfirmedChunks.size > 0;
  }

  /**
   * Number of distinct writable layers that have at least one saved-but-
   * unconfirmed chunk (TM-352). Drives the topbar's pending counter so an active
   * Save button (re-save still available) always shows a matching count, even
   * after the write succeeded but read-back couldn't confirm it (the chunks are
   * no longer dirty, so the dirty-based count alone would read 0).
   */
  unconfirmedLayerCount(): number {
    if (this.unconfirmedChunks.size === 0) return 0;
    const layers = new Set<LayerId>();
    for (const c of this.unconfirmedChunks.values()) layers.add(c.layerId);
    return layers.size;
  }

  /**
   * Chunks confirmed-saved (read-back verified) during the CURRENT session,
   * keyed `layer|res|chunk`. On session exit these are evicted from the
   * datasource render cache so re-entry reads the saved+verified bytes fresh
   * from the backend instead of the stale resident chunk, and the matching
   * saved-baseline snapshot is dropped (TM-352, see
   * {@link reconcileSavedChunksWithBackend}). Cleared on teardown.
   */
  private readonly verifiedSavedChunks = new Map<string, OwnedChunkWrite>();

  // -- Adapters (constructed once, reused across sessions) ------------------
  readonly logger: NgLogger;
  readonly sessionLock: NgSessionLockAdapter;
  private readonly chunkSource: NgChunkSource;
  // Exposed publicly so the viewer can pass it into `EditSessionEntryModal`
  // without re-instantiating an adapter against the same `LayerManager`.
  readonly layerMetadataSource: NgLayerMetadataSource;
  // Exposed publicly so the "Pending Changes" panel can subscribe to the
  // `changed` signal and enumerate layers with in-memory committed chunks.
  readonly commitTarget: NgCommitTarget;
  private readonly saveTarget: NgSaveTarget;
  private readonly clock: NgClock;

  /**
   * Reactive flag: whether any save backend is registered (so persistence is
   * wired up). Mirrors `hasAnySaveBackend()` from the registry. The Save
   * controls subscribe to this and disable themselves while it is `false`.
   */
  readonly saveBackendAvailable = new WatchableValue<boolean>(
    hasAnySaveBackend(),
  );

  /**
   * Reactive flag: whether a layer-independent Zetta backend endpoint is
   * registered (TM-347), i.e. whether tool compute backends (and, after
   * TM-348, save) can reach the server. Mirrors `hasBackendEndpoint()`.
   * Backend-dependent tool controls subscribe to this and disable themselves
   * while it is `false`. NG does not auto-register an endpoint — the embedding
   * host (the portal) installs one via `configureBackend()`.
   */
  readonly backendAvailable = new WatchableValue<boolean>(hasBackendEndpoint());

  /**
   * Reactive flag: whether the most recent backend request failed because the
   * host's auth expired (the portal's session lapsed and its token refresh
   * failed) — see `BackendAuthExpiredError`. Distinct from `backendAvailable`
   * (an endpoint IS registered; it just can't authenticate right now). Tool UI
   * can gate on this to show a "session expired" state; cleared once a request
   * succeeds again after the host re-authenticates. Mirrors
   * `backendAuthExpiredChanged`.
   */
  readonly backendAuthExpired = new WatchableValue<boolean>(
    isBackendAuthExpired(),
  );

  /**
   * Why the embedding host (the portal) has locked leaving the edit session
   * through NG's own UI, or `undefined` while exit is unlocked — the default,
   * so standalone NG behaves as it always has. While it is set, the topbar
   * Exit-session button disables itself and shows this text as its tooltip.
   * Written only through `lockExit()` / `unlockExit()`.
   *
   * Host-owned runtime state: NOT part of `state` / `editPreferences`, so it is
   * never serialized into the ngState URL; NOT reset on session teardown, so it
   * outlives a discard followed by a re-open; gone on page reload, so the
   * embedding host re-applies it per document, like `configureBackend()`.
   */
  readonly exitLockReason = new WatchableValue<string | undefined>(undefined);

  /**
   * Shared HTTP client for the Zetta backend, used by tool compute backends.
   * Resolves the injected endpoint lazily per request, so it works the moment
   * the host calls `configureBackend()` and reflects any later re-injection.
   */
  readonly backendClient = new BackendClient();

  /**
   * Background preload progress for the active session's bbox chunks (TM-316),
   * surfaced to the topbar's `ChunkLoadProgress` indicator. Forwards the chunk
   * adapter's stable watchable; resets to `idle` between sessions.
   */
  get chunkLoadProgress(): WatchableValueInterface<ChunkLoadProgressState> {
    return this.chunkSource.chunkLoadProgress;
  }

  /**
   * Progress of the in-flight flood fill (TM-269), driving the cursor-attached
   * spinner. `running` while a fill floods (updated per progressive flush),
   * `idle` otherwise. Session-lifetime; the fill tool's progress sink writes it.
   */
  private readonly fillProgressState = new WatchableValue<FillProgressState>({
    kind: "idle",
  });
  get fillProgress(): WatchableValueInterface<FillProgressState> {
    return this.fillProgressState;
  }
  private fillCursorProgress: FillCursorProgress | undefined;

  // -- Per-layer persistent watchables for `editBboxLoHi` -------------------
  // Per `06-bbox-rendering.md` § "Wiring to the render layers", every
  // segmentation/image user layer that may participate in any future session
  // subscribes ONCE to a layer-keyed watchable. Values flip on session
  // open/close. The map persists across sessions (entries lazily allocated).
  //
  // Bbox values are stored in the layer's GLOBAL frame (nm), not in
  // chunk-grid voxels. The render-layer shader converts the fragment
  // position to global coords (via `uChunkToGlobal`) and compares in nm —
  // this keeps the bbox comparison resolution-independent so the session's
  // chosen resolution doesn't have to match the actually-rendered scale.
  private readonly editBboxByLayer = new Map<
    string,
    WatchableValue<{ lo: vec3; hi: vec3 } | undefined>
  >();

  // Per-layer persistent watchables for the patched-mask provider hook the
  // base `SegmentationRenderLayer` consumes via `editPatchOverlay`. Same
  // lazy-allocation pattern as `editBboxByLayer`: the segmentation user
  // layer queries on render-layer construction; the host mutates the
  // value when a session opens / closes.
  private readonly patchOverlayByLayer = new Map<
    string,
    WatchableValue<PatchedMaskProvider | undefined>
  >();

  // Per-layer persistent watchables for the resolution-display lock. Same
  // pattern as `editBboxByLayer`: layer-keyed, lazily allocated on first
  // access from segmentation/image user-layer construction. Value holds the
  // set of resolutions the slice-view render layer is allowed to display
  // while a session is active; `undefined` means no session (no lock).
  private readonly allowedResolutionsByLayer = new Map<
    string,
    WatchableValue<ReadonlySet<ResolutionType> | undefined>
  >();

  // Source-of-truth map populated at session-open from
  // `HostSessionConfig.layers[*].resolutions`. Cleared on session end. The
  // public watchables above are derived from this.
  private readonly _allowedResolutionsByLayer = new Map<
    LayerId,
    ReadonlySet<ResolutionType>
  >();

  // Resolutions the session opened per layer, in config order, captured during
  // `instantiatePaintingTools` (which is awaited before `applyRestoredTooling`,
  // unlike the late-populated `_allowedResolutionsByLayer`). Used to repair a
  // stale persisted `mask.imageResolution` on restore (TM-350).
  private _sessionResolutionsByLayer: ReadonlyMap<
    LayerId,
    readonly ResolutionType[]
  > = new Map();

  // Layer metadata + allowed resolutions handed to the painting and
  // z-extrapolation tools. Populated at session open with the session's own
  // layers; extended on demand by `ensureMaskReference` when a NON-session
  // image layer (one left "off" on entry) is chosen as a brush reference mask.
  // The tools read these by `.get()` at stroke time, so a late insertion takes
  // effect without re-wiring. Cleared on session end.
  private readonly toolMetadataByLayer = new Map<LayerId, LayerMetadata>();
  private readonly toolAllowedResolutionsByLayer = new Map<
    LayerId,
    readonly ResolutionType[]
  >();

  // -- Per-session machinery (cleared on session end) -----------------------
  private readonly perLayer = new Map<LayerId, PerLayerMachinery>();
  /**
   * Live 3D preview of the painted volume (TM-490): one per writable session
   * layer, for as long as the session is open.
   */
  private readonly paintedVolumeBinding: PaintedVolumeHostBinding;
  /** Built with the first preview, when the viewer's canvas is in use. */
  private paintedVolumeGpuLossGuard: PaintedVolumeGpuLossGuard | undefined;
  private readonly _activeRegionByLayer = new Map<
    LayerId,
    WatchableValue<ActiveRegion | undefined>
  >();
  private sessionLockHandle: { release(): void } | undefined;
  private unsubscribePhaseChanged: (() => void) | undefined;
  private pointerEventBridge: PointerEventBridge | undefined;
  private hotkeyBinder: EditSessionHotkeyBinder | undefined;
  private cursorState: BrushCursorState | undefined;
  /** Shared brush-cursor state, for the pointer bridge to feed synchronous centers (TM-325). */
  get brushCursor(): BrushCursorState | undefined {
    return this.cursorState;
  }
  private sliceOverlay: BrushCursorSliceOverlay | undefined;
  private detachSliceOverlay: (() => void) | undefined;
  private perspectiveOverlay: BrushCursorPerspectiveOverlay | undefined;
  private detachPerspectiveOverlay: (() => void) | undefined;
  // Session-owned edit-region visuals (TM-302). Unlike the cursor overlays,
  // these are NOT tied to the paint-target layer: neuroglancer only draws a
  // render layer while its host layer is visible, so the outline is re-hosted
  // on whatever session layer is currently visible (`reanchorRegionOverlays`),
  // and only disappears when the user hides every session layer.
  private regionSliceOverlay: EditRegionSliceOverlay | undefined;
  private detachRegionSliceOverlay: (() => void) | undefined;
  private regionPerspectiveOverlay: EditRegionPerspectiveOverlay | undefined;
  private detachRegionPerspectiveOverlay: (() => void) | undefined;
  /**
   * Session layer ids eligible to host the region overlays, captured
   * synchronously at session open (`activeSessionConfig` is populated later,
   * after an `await` in `attachPerLayer`, so it can't be relied on here).
   */
  private regionHostLayerIds: readonly LayerId[] = [];
  /** Layer the region overlays are currently hosted on (avoids redundant re-host). */
  private attachedRegionLayerId: LayerId | undefined;
  /** Disposer for the visibility watch that re-hosts the region overlays. */
  private detachRegionVisibilityWatch: (() => void) | undefined;
  /**
   * Re-entrancy guard for `reanchorRegionOverlays`: attaching/detaching a render
   * layer dispatches `layersChanged`, which is the very signal that drives the
   * re-host — so without this the first `addRenderLayer` would recurse forever.
   */
  private reanchoringRegionOverlays = false;
  /** First writable layer id — fallback anchor when no paint target resolves. */
  private cursorOverlayFallbackLayerId: LayerId | undefined;
  /** Layer the cursor overlays are currently anchored to (avoids redundant re-attach). */
  private attachedCursorLayerId: LayerId | undefined;
  /** Disposer for the paint-target watch that drives overlay re-anchoring. */
  private detachCursorTargetWatch: (() => void) | undefined;
  /**
   * Disposers for the watches that suppress segment hover-highlight while a
   * painting tool (brush/eraser/fill) is active. One tracks active-tool
   * changes; the other re-applies the current suppression to layers that
   * appear mid-session.
   */
  private detachHoverSuppressionToolWatch: (() => void) | undefined;
  private detachHoverSuppressionLayerWatch: (() => void) | undefined;
  /**
   * Set once the brush size has been seeded from the zoom for the active
   * session, so the zoom-adaptive sizing runs only on the first paint-tool
   * activation and never clobbers a size the user has since adjusted. Reset on
   * each `openSession`.
   */
  private brushSizeAutoSized = false;
  /**
   * Disposer for the display-dimensions watch that recomputes the bbox-alpha
   * render region when the viewer's global "dimensions" scale changes
   * mid-session (TM-298). Without it, relabeling global res leaves the region
   * — which is expressed in display coordinates — stale, so the shader masks
   * the actual fragments and chunks visually disappear.
   */
  private detachDisplayDimWatch: (() => void) | undefined;
  /** Config of the active session, retained so regions can be recomputed. */
  private activeSessionConfig: HostSessionConfig | undefined;

  // -- Read-only public views -----------------------------------------------
  readonly activeRegionByLayer: ReadonlyMap<
    LayerId,
    WatchableValue<ActiveRegion | undefined>
  > = this._activeRegionByLayer;

  /**
   * Per-layer patch texture caches that are currently attached. The
   * cache is what implements `PatchedMaskProvider` and feeds the base
   * `SegmentationRenderLayer`'s patch-overlay shader path.
   */
  get attachedPatchTextureCaches(): ReadonlyMap<LayerId, PatchTextureCache> {
    const m = new Map<LayerId, PatchTextureCache>();
    for (const [id, e] of this.perLayer) m.set(id, e.textureCache);
    return m;
  }

  constructor(readonly viewer: Viewer) {
    super();
    this.logger = new NgLogger();
    this.sessionLock = new NgSessionLockAdapter();
    this.clock = new NgClock();
    this.layerMetadataSource = new NgLayerMetadataSource(
      this.viewer.layerManager,
    );
    this.chunkSource = new NgChunkSource(
      this.viewer.layerManager,
      this.viewer.chunkManager,
    );
    this.commitTarget = new NgCommitTarget();
    // The chunk source merges in-memory committed chunks into baseline
    // reads so a new session starts on top of a previous session's
    // commits. See NgChunkSource.readBaselineChunk.
    this.chunkSource.commitTarget = this.commitTarget;
    this.saveTarget = new NgSaveTarget(
      this.viewer.layerManager,
      this.layerMetadataSource,
      this.logger,
    );

    // Save backends live in a process-wide registry. NG auto-registers the
    // default `HttpSaveBackend` (writes via the shared `BackendClient`) as soon
    // as a backend endpoint is available — see `ensureDefaultSaveBackend()`,
    // wired both at construction and on `backendEndpointChanged` below. Until a
    // backend is registered `saveBackendAvailable` is false and the Save
    // controls stay disabled.
    this.registerDisposer(
      saveBackendRegistryChanged.add(() => {
        this.saveBackendAvailable.value = hasAnySaveBackend();
      }),
    );

    // Same pattern for the tool/compute backend endpoint (TM-347): NG does not
    // register one itself; the host injects it via `configureBackend()`. The
    // process-wide registry is cleared on dispose so a torn-down host never
    // leaves a stale endpoint behind for the next viewer.
    this.registerDisposer(
      backendEndpointChanged.add(() => {
        this.backendAvailable.value = hasBackendEndpoint();
        // The portal injects the endpoint AFTER construction; register the
        // default save backend as soon as it lands (idempotent).
        this.ensureDefaultSaveBackend();
      }),
    );
    this.registerDisposer(
      backendAuthExpiredChanged.add(() => {
        this.backendAuthExpired.value = isBackendAuthExpired();
      }),
    );
    this.registerDisposer(() => clearBackendEndpoint());
    this.registerDisposer(
      this.editKeybindOverrides.changed.add(() =>
        writePersonalKeybinds(this.editKeybindOverrides.value),
      ),
    );
    // Another tab rebound a key: follow it, so every tab has one layout.
    this.registerDisposer(
      watchPersonalKeybinds((overrides) => {
        if (!sameKeybindOverrides(overrides, this.editKeybindOverrides.value)) {
          this.editKeybindOverrides.value = overrides;
        }
      }),
    );
    this.paintedVolumeBinding = this.registerDisposer(
      new PaintedVolumeHostBinding(this.paintedVolumePort()),
    );

    // Standalone / dev fallback (TM-349): if the bundle was built with the
    // `NEUROGLANCER_ZETTA_BACKEND_URL` define, register that endpoint now so
    // the backend is reachable without a portal. Guarded on `!hasBackendEndpoint`
    // and installed at construction (before the portal's viewer-ready
    // `configureBackend()`), so an embedding host still wins.
    if (!hasBackendEndpoint()) {
      const buildTimeEndpoint = buildTimeBackendEndpoint();
      if (buildTimeEndpoint !== undefined) {
        console.info(
          "Set up backend endpoint in build time: " + buildTimeEndpoint.baseUrl,
        );
        registerBackendEndpoint(buildTimeEndpoint);
      }
    }

    // Save (TM-348) routes through the shared `BackendClient` via
    // `HttpSaveBackend`. A build-time endpoint is already present here, so
    // standalone registers now; the portal injects its endpoint after
    // construction, so `backendEndpointChanged` (above) registers it then.
    this.ensureDefaultSaveBackend();

    // The viewer constructor calls `tryRestoreFromState()` once, but the URL
    // hash is parsed AFTER construction, so the first call is a no-op. Watch
    // `state.changed` so that when the URL parse populates the intent block —
    // or the user pastes a new JSON state — we retry the restore.
    this.registerDisposer(
      this.state.changed.add(() => {
        if (this.activeSession.value !== undefined) return;
        if (this.state.value.value === null) return;
        void this.tryRestoreFromState();
      }),
    );

    // Idle (no-session) hotkey layer: Ctrl+E / Cmd+E → quick edit-region
    // capture (TM-290). Installed for the viewer's lifetime; shadowed while a
    // session is active by the session-scoped binder.
    this.registerDisposer(new IdleEditHotkeyBinder(this, this.viewer));
  }

  /**
   * Begin the quick edit-region capture flow (TM-290): draw a 2-corner box,
   * then open the entry modal pre-selected. No-op while a session is active.
   * Also the entry point for a future host-side "Start editing" button.
   */
  beginQuickRegionCapture(): void {
    if (this.activeSession.value !== undefined) return;
    if (this.quickRegionCapture === undefined) {
      this.quickRegionCapture = this.registerDisposer(
        new QuickRegionCapture(this),
      );
    }
    this.quickRegionCapture.start();
  }

  // -- Lifecycle ------------------------------------------------------------

  /** Open a session described by the host-side `HostSessionConfig`. */
  async openSession(config: HostSessionConfig): Promise<EditSession> {
    if (this.activeSession.value !== undefined) {
      throw new Error("A session is already active");
    }
    this.assertCurrentData(config.layers);

    // Capture any persisted tooling BEFORE `writeIntentToState` overwrites the
    // intent with a fresh config-derived block (TM-315 restore). For a fresh
    // session this is the prior (cleared) intent's tooling — undefined.
    const restoreTooling = this.state.value.value?.tooling;

    // NOTE: previously we tore down all per-layer machinery here so each
    // session started fresh. That broke the cross-session "in-memory
    // commits stay visible and editable" workflow — we now preserve any
    // leftover LocalPatchStore + PatchedSegmentationRenderLayer per layer
    // and just attach a fresh PatchMirror to the new session's overlay in
    // `attachPerLayer`. Layers that aren't in the new config but still
    // have a perLayer entry from a previous commit stay attached and
    // visible until the user explicitly Saves or Resets them via the
    // pending-changes panel.

    const libraryConfig = this.buildLibraryConfig(config);
    const adapters = this.buildAdapters();
    this.chunkSource.writableLayerIds = new Set(
      config.layers
        .filter((layer) => layer.writable)
        .map((layer) => layer.layerId),
    );

    let session: EditSession;
    try {
      const historyPolicy = await this.historyPolicyFor(config);
      this.assertCurrentData(config.layers);
      session = await EditSession.open(
        { ...libraryConfig, historyPolicy },
        adapters,
      );
      try {
        this.assertCurrentData(config.layers);
      } catch (err) {
        // A time was chosen while the session opened; nothing is painted yet.
        await session.discard().catch(() => {});
        throw err;
      }
      // Before the first write: stroke before-images and after-images copy the
      // chunk but hash it only when a save reads the hash (TM-373).
      deferContentHashing(session.overlay);
      // Undo / redo / discard commit whole chunks without a paint hint; give
      // the mirror the chunk's write envelope instead of a full rescan.
      boundHistoryReplayScans(session);
    } catch (err) {
      this.chunkSource.writableLayerIds = new Set();
      this.handleOpenFailure(err);
      throw err;
    }

    try {
      this.attachPerLayer(session, config);
      // Bbox clipping is enforced by the library's paint write path (it
      // clamps every voxel write to the session region), so the host no
      // longer feeds the bbox to the compute out-of-band.
      this.sessionLock.setActiveSession({
        sessionId: session.sessionId,
        sessionLayerIds: new Set(config.layers.map((l) => l.layerId)),
      });
      this.bindSessionEvents(session);
      // Set `activeSession.value` BEFORE persisting the intent. Writing the
      // intent dispatches `state.changed`, which the constructor subscribes
      // to in order to trigger `tryRestoreFromState()` after a URL-state
      // restore. The subscription short-circuits when a session is already
      // active — so we need `activeSession.value` to be set first. Doing it
      // in the other order makes the just-opened session look like a
      // restore-pending intent, leading the subscription to call
      // `openSession` again (which throws "A session is already active"),
      // and the failure handler clears the intent — wiping the URL state
      // we'd just persisted. The user only sees the bug on the next reload.
      this.activeSession.value = session;
      // Freeze the edit region now, while the session is guaranteed ACTIVE.
      // Every save clips to this, including the ones that run after exit.
      this.sessionRegions = captureSessionRegions(session);
      // Fresh session: the brush size will be re-seeded from the zoom on the
      // first paint-tool activation.
      this.brushSizeAutoSized = false;
      // A session is now live — abort any quick-region capture still in flight
      // (e.g. a restore raced an in-progress capture). No-op if idle.
      this.quickRegionCapture?.cancel();
      this.writeIntentToState(config);
      // Memoize the resolution selection (TM-336) so the next entry modal can
      // autofill it. Written from the config — i.e. the modal output, which is
      // the source of truth for the open — not from any prior preference.
      this.rememberResolutions(config);
      // Construct the consumer-owned painting tools (TM-315) before the input
      // bridge — the bridge dispatches pointer input to them.
      await this.instantiatePaintingTools(session, config);
      this.pointerEventBridge = new PointerEventBridge(
        this,
        this.viewer.display,
      );
      this.hotkeyBinder = new EditSessionHotkeyBinder(this, this.viewer);
      this.attachCursorOverlays(config);
      // `attachPerLayer` runs unawaited, so its mirrors and these tools can
      // land in either order; whichever comes last builds the 3D preview.
      this.paintedVolumeBinding.sync();
      // Restore persisted tool parameters (TM-315) now that the tools + UI
      // are wired: patches the painting family config,
      // validated against the session layers (stale bindings dropped). The
      // active tool is deliberately NOT restored (TM-381).
      this.applyRestoredTooling(restoreTooling);
      // Always land on navigation (TM-381): `selectTool(undefined)` shows the
      // read-only session-summary panel so the left column is occupied from
      // the first frame (TM-338).
      this.selectTool(undefined);
      // Bring the user to the freshly opened session's region; entering a
      // session whose bbox is elsewhere in the volume would otherwise leave
      // them staring at unrelated (now hard-clipped) data.
      this.teleportToActiveRegionCenter();
      // Make a writable target the selected layer (TM-334). Otherwise, if an
      // annotation layer stays selected, its `Ctrl`-based bindings (notably
      // `annotate`, which targets `viewer.selectedLayer.layer`) collide with
      // the session's `Ctrl` painting hotkeys and the session "bugs out".
      this.selectSessionTargetLayer(config);
    } catch (err) {
      // If post-open wiring throws, attempt to terminate the session and
      // surface the error.
      try {
        await session.discard();
      } catch {
        // ignore — the session will be GC'd
      }
      this.teardownCursorOverlays();
      this.teardownHotkeyBinder();
      this.teardownPerLayer();
      throw err;
    }
    return session;
  }

  /**
   * Saving writes to the bucket's current files, so a session on past data
   * would overwrite the live layer with it (TM-485).
   */
  private assertCurrentData(
    layers: readonly { layerId: string }[],
    refused = "Edit session not opened",
  ) {
    const blocked = layers
      .map(({ layerId }) => layerId)
      .filter((layerId) =>
        readsVersionedData(
          this.viewer.layerManager.getLayerByName(layerId) ?? undefined,
        ),
      );
    if (blocked.length > 0) throw new PastDataError(refused, blocked);
  }

  /**
   * Ask right before each write: a time can be chosen after a session opened
   * or closed, while its edits still wait to be saved. They are kept.
   */
  private assertSavesToCurrentData(layerIds: Iterable<string>) {
    this.assertCurrentData(
      Array.from(new Set(layerIds), (layerId) => ({ layerId })),
      "Not saved, your edits are kept",
    );
  }

  /**
   * Switch the UI's selected layer to one of the session's writable targets
   * (TM-334). The `annotate` action (`Ctrl+click`) dispatches to
   * `viewer.selectedLayer.layer`'s tool, so leaving an annotation layer
   * selected when a session opens makes its `Ctrl` bindings collide with the
   * session's `Ctrl` painting hotkeys. Picking a writable target keeps the
   * selected layer aligned with what is being edited. No-op when the config
   * has no writable layer or it can't be resolved to a managed layer.
   */
  private selectSessionTargetLayer(config: HostSessionConfig): void {
    const target = config.layers.find((l) => l.writable);
    if (target === undefined) return;
    const managed = this.viewer.layerManager.getLayerByName(target.layerId);
    if (managed === undefined) return;
    this.viewer.selectedLayer.layer = managed;
  }

  /**
   * Discard the active session. The CURRENT session's edits are rolled
   * back, but in-memory committed patches from previous sessions are
   * preserved (the user's "Save" buffer survives this discard — only
   * "Reset" in the pending-changes panel clears that).
   *
   * Rollback procedure: for every chunk dirtied during this session,
   *   - if `commitTarget` has a committed snapshot → re-mirror it into the
   *     per-layer LocalPatchStore (reverting to the committed state),
   *   - else → drop the chunk's patch entry so the base layer renders
   *     through (no leftover patches from in-session edits).
   * Chunks NOT dirtied in this session keep whatever committed state they
   * already had.
   */

  /**
   * Tool selection invariant. The only entry point allowed to flip per-tool
   * panel visibility — every other path (topbar click, hotkey, session
   * teardown) goes through this method so the "≤1 tool panel visible at a
   * time, matching the active tool" invariant always holds.
   *
   * `toolId === undefined` clears the active tool and hides all five panels
   * (used for cursor selection and Escape).
   */
  selectTool(toolId: string | undefined): void {
    const session = this.activeSession.value;
    if (session === undefined) return;
    // Consumer-owned tool selection (TM-315). The binder manages the active
    // tool's activation (disposing the previous one rolls back any in-flight
    // stroke) and writes the stable `activeToolId` watchable.
    this.toolBinder?.select(toolId);
    // The navigation (cursor) tool has no real tool id — it maps to
    // `undefined`. Its panel is the default shown whenever no paint/edit tool
    // panel is active, so the left column stays occupied and the field of view
    // doesn't jump on tool switches (TM-338).
    const target =
      toolId !== undefined
        ? this.toolPanelLocationFor(toolId)
        : this.navPanelLocation;
    for (const loc of this.allToolPanelLocations()) {
      loc.visible = loc === target;
    }
    if (toolId === "painting.brush" || toolId === "painting.erase") {
      this.maybeSeedBrushSizeFromZoom();
    }
  }

  /**
   * On the first paint-tool activation of a session, seed the brush size from
   * the current zoom so its on-screen footprint is a usable, visible size
   * regardless of how far the user is zoomed in/out. A fixed default reads as
   * either a sub-pixel speck (zoomed out) or a screen-filling blob (zoomed in);
   * scaling to a target on-screen diameter avoids both. Runs once per session
   * (`brushSizeAutoSized`) so it never overrides a size the user later picks.
   */
  private maybeSeedBrushSizeFromZoom(): void {
    if (this.brushSizeAutoSized) return;
    // Consumer-owned painting state (TM-315): the library no longer ships a
    // `PaintingTools` reachable via `session.tools`. Seed through the host's
    // own `PaintingState` (`getState`/`patchState`), same as elsewhere.
    const painting = this.paintingTools?.state;
    if (painting === undefined) return; // painting not registered (degraded session)
    const pixelSizeMeters = this.sliceViewPixelSizeMeters();
    if (pixelSizeMeters === undefined) return;
    const voxelSizeNm = Resolution.toVoxelSize(
      painting.getState().targetResolution,
    );
    // The brush stamps in the X/Y plane; size to the finer in-plane axis so an
    // anisotropic grid never yields an oversized footprint.
    const inPlaneNm = Math.min(voxelSizeNm[0], voxelSizeNm[1]);
    if (!Number.isFinite(inPlaneNm) || inPlaneNm <= 0) return;
    // voxels spanned by one screen pixel = (m/px) / (m/voxel).
    const voxelsPerPixel = pixelSizeMeters / (inPlaneNm * 1e-9);
    if (!Number.isFinite(voxelsPerPixel) || voxelsPerPixel <= 0) return;
    const desiredSize = TARGET_BRUSH_DIAMETER_PX * voxelsPerPixel;
    const size = nearestPresetSize(desiredSize);
    painting.patchState({ radius: sizeToRadius(size) });
    this.brushSizeAutoSized = true;
  }

  /**
   * Physical size (meters per screen pixel) of the first laid-out slice view,
   * or `undefined` when none is available yet. Slice panels share the viewer
   * zoom, so any one is representative for sizing the brush.
   */
  private sliceViewPixelSizeMeters(): number | undefined {
    const panels = (
      this.viewer.display as unknown as { panels?: Iterable<unknown> }
    ).panels;
    if (panels === undefined) return undefined;
    for (const panel of panels) {
      const pixelSize = (
        panel as {
          sliceView?: {
            projectionParameters?: { value?: { pixelSize?: number } };
          };
        }
      ).sliceView?.projectionParameters?.value?.pixelSize;
      if (
        pixelSize !== undefined &&
        Number.isFinite(pixelSize) &&
        pixelSize > 0
      ) {
        return pixelSize;
      }
    }
    return undefined;
  }

  /**
   * Toggles only the given tool's panel visibility — does NOT change the
   * active tool. Used by the topbar when the user re-clicks the icon of the
   * currently-active tool.
   */
  toggleToolPanel(toolId: string): void {
    const loc = this.toolPanelLocationFor(toolId);
    if (loc !== undefined) loc.visible = !loc.visible;
  }

  /**
   * Rebind an edit hotkey at runtime (TM-315). `name` is the friendly action
   * name (e.g. `"brush"`, `"undo"`); `keys` are the NG event identifier(s)
   * (e.g. `"control+keyb"`) that should trigger it, replacing the configured
   * default. The session hotkey binder rebuilds its input layer live, and the
   * override is saved in this browser, so it survives reload and reaches the
   * site's other tabs, but never travels in a shared link.
   * Passing an empty `keys` array reverts `name` to its configured default.
   */
  setEditKeybind(name: string, keys: readonly string[]): void {
    this.setEditKeybinds({ [name]: keys });
  }

  /**
   * Rebind several edit hotkeys as one change (a swap moves two at once), so
   * the binder, the other tabs and the saved layout never see a half-done
   * swap with one key on two actions. Same rules per entry as
   * {@link setEditKeybind}.
   */
  setEditKeybinds(changes: {
    readonly [name: string]: readonly string[] | undefined;
  }): void {
    const next: { [n: string]: readonly string[] } = {
      ...this.editKeybindOverrides.value,
    };
    for (const [name, keys] of Object.entries(changes)) {
      if (keys === undefined || keys.length === 0) {
        delete next[name];
      } else {
        next[name] = keys;
      }
    }
    this.editKeybindOverrides.value = next;
  }

  /**
   * The working resolution of the currently-active tool — the voxel grid its
   * `voxelPosition` input is interpreted in. Painting and z-extrapolation use
   * their `targetResolution`; correspondence uses its `writeResolution`. The
   * pointer bridge uses this to convert the viewer's global-space pointer
   * position into the tool's voxel frame (see `globalToTargetVoxel`); without
   * it, strokes are interpreted at whatever resolution the viewer happens to
   * display and fall outside the session bounds when it differs from the
   * tool's resolution. Returns `undefined` when no session/tool is active or
   * the tool state can't be read.
   */
  activeToolWorkingResolution(): ResolutionType | undefined {
    const activeId = this.activeToolId.value;
    if (activeId === undefined) return undefined;
    if (activeId.startsWith("painting")) {
      return this.paintingTools?.state.getState().targetResolution;
    }
    if (activeId === "z-extrapolation") {
      return this.zExtrapolationTool?.workingResolution();
    }
    // correspondence is not registered yet (TM-310); its working-resolution
    // wiring returns when that ported tool ships.
    return undefined;
  }

  /**
   * Physical size, in nanometers, of one unit of the viewer's global
   * coordinate space along each of the first three axes — the frame
   * `mouseState.unsnappedPosition` is reported in. Mirrors the meters→nm
   * convention used when capturing a bbox annotation's `voxelSizeNm`
   * (`bbox_candidates.ts`): a dimension declared in meters is scaled to nm,
   * anything else passes through unchanged. Returns `undefined` when the
   * coordinate space has fewer than three dimensions.
   */
  globalVoxelSizeNm(): readonly [number, number, number] | undefined {
    const space = this.viewer.coordinateSpace.value;
    const { scales, units } = space;
    if (scales.length < 3) return undefined;
    const out: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; ++i) {
      out[i] = units[i] === "m" ? scales[i] * 1e9 : scales[i];
    }
    return out;
  }

  private toolPanelLocationFor(
    toolId: string,
  ): TrackableSidePanelLocation | undefined {
    switch (toolId) {
      case "painting.brush":
        return this.brushPanelLocation;
      case "painting.erase":
        return this.eraserPanelLocation;
      case "painting.fill":
        return this.fillPanelLocation;
      case "z-extrapolation":
        return this.zExtrapPanelLocation;
      case "correspondence":
        return this.correspondencePanelLocation;
    }
    return undefined;
  }

  private allToolPanelLocations(): TrackableSidePanelLocation[] {
    return [
      this.navPanelLocation,
      this.brushPanelLocation,
      this.eraserPanelLocation,
      this.fillPanelLocation,
      this.zExtrapPanelLocation,
      this.correspondencePanelLocation,
    ];
  }

  async discardActive(): Promise<void> {
    const session = this.activeSession.value;
    if (session === undefined) return;
    // Snapshot the dirty set BEFORE discarding — `session.discard()` clears
    // the library's DirtyTracker.
    const dirty = Array.from(session.dirty.getDirtyChunks());
    // Saved-but-unconfirmed chunks (TM-352): a `save()` already rebaselined
    // them, so they are NO LONGER in the dirty set — yet their GPU patch is
    // still on screen and their client copy (`savedBaseline`) is about to be
    // cleared on teardown. The exit confirm dialog told the user that leaving
    // discards their changes, so make that real: roll these back too. Otherwise
    // the patch lingers over the original datasource chunk and painting that
    // area on re-entry materializes the original baseline — reverting the change
    // inconsistently (the user still sees it but can't build on it).
    const unconfirmedKeys = Array.from(this.unconfirmedChunks.values()).map(
      (c) =>
        OverlayKey.fromCoord({
          layerId: c.layerId,
          resolution: c.resolution,
          chunkId: c.chunkId,
        }),
    );
    try {
      await session.discard();
    } finally {
      this.rollbackDirtyChunks(session, [...dirty, ...unconfirmedKeys]);
      // Before the teardown, which is what still knows the session's writable
      // layers. Discarding is the user asking to see what storage holds, and
      // rolling our own patches back only uncovers the datasource chunks this
      // session loaded — a colleague's work since then is in none of them.
      this.reloadLoadedChunks();
      this.commitTeardown();
    }
  }

  private rollbackDirtyChunks(
    session: EditSession,
    overlayKeys: readonly string[],
  ): void {
    for (const key of overlayKeys) {
      let coord;
      try {
        coord = OverlayKey.toCoord(key);
      } catch {
        continue;
      }
      const entry = this.perLayer.get(coord.layerId);
      if (entry === undefined) continue;
      const committed = this.commitTarget.getChunk(
        coord.layerId,
        coord.resolution,
        coord.chunkId,
      );
      const chunkCoord = ChunkIdFactory.toCoord(coord.chunkId);
      const chunkGridPosition = new Float32Array([
        chunkCoord.x,
        chunkCoord.y,
        chunkCoord.z,
      ]);
      if (committed === undefined) {
        // No committed snapshot — drop the patch entirely so the base
        // layer renders through.
        entry.patchStore.clearChunk(chunkGridPosition);
        continue;
      }
      // Revert to the committed bytes. Mirror the conversion that
      // `PatchMirror` does for live overlay writes.
      const view = committed.bytes.asView();
      const data =
        view instanceof BigUint64Array ? view : widenToBigUint64(view);
      const chunkDataSize = sessionChunkDataSize(
        session,
        coord.layerId,
        coord.resolution,
      );
      if (chunkDataSize === undefined) continue;
      entry.patchStore.writeFullChunk(chunkGridPosition, chunkDataSize, data);
    }
  }

  /**
   * True while an edit is still writing: a stroke being drawn or a closed
   * stroke's fill (TM-268).
   */
  get hasLiveEdit(): boolean {
    return this.editScope?.hasLiveEdit ?? false;
  }

  /**
   * Guard for undo/redo, which the library gates only on the session phase.
   * Undo mid-write would restore chunks the edit is still writing, and the edit
   * would then record its entry on top of the entry it just raced. Tells the
   * user and returns true when the caller must not proceed.
   */
  refuseWhilePainting(): boolean {
    if (!this.hasLiveEdit) return false;
    StatusMessage.showTemporaryMessage(PAINTING_IN_PROGRESS_MESSAGE, 3000);
    return true;
  }

  /** Commit the active session. Ends the session regardless of outcome. */
  async commitActive(): Promise<CommitResult> {
    const session = this.activeSession.value;
    if (session === undefined) {
      throw new Error("No active session to commit");
    }
    if (this.hasLiveEdit) {
      throw new Error(PAINTING_IN_PROGRESS_MESSAGE);
    }
    let result: CommitResult;
    try {
      result = await session.commit();
      // Pin the region these chunks were painted under, before any later
      // `openSession` can replace `sessionRegions`.
      //
      // `commitTarget` survives `openSession`, so a layer committed under one
      // session and committed AGAIN under the next holds chunks from both while
      // a single region can describe only one of them. Overwriting the pin
      // there would silently clip the older session's chunks to the newer
      // session's region — the exact corruption this pinning exists to prevent.
      // There is no correct single answer, so record the ambiguity and let
      // `saveCommitted` refuse.
      //
      // Only THIS session's layers, though. `pendingLayerIds()` returns every
      // layer in the store, including ones an earlier session committed and
      // this one never selected; those keep the pin they already have. Marking
      // them ambiguous would strand work whose region is known perfectly well,
      // and the only way out would be `resetLayer`, which discards it.
      const regions = this.sessionRegions;
      if (regions !== undefined) {
        const sessionLayers = new Set(
          session.config.layers.map((layer) => layer.layerId),
        );
        for (const committedLayer of this.commitTarget.pendingLayerIds()) {
          if (!sessionLayers.has(committedLayer)) continue;
          const pinned = this.committedRegions.get(committedLayer);
          const spansSessions =
            pinned !== undefined &&
            (pinned === REGION_SPANS_SESSIONS ||
              pinned.sessionId !== regions.sessionId);
          this.committedRegions.set(
            committedLayer,
            spansSessions ? REGION_SPANS_SESSIONS : regions,
          );
        }
      }
    } finally {
      // Commit = client-side in-memory persist. Keep the painted patches
      // visible on the canvas (they live in the per-layer LocalPatchStore /
      // PatchedSegmentationRenderLayer) so the user sees their work after
      // committing. Discarding or starting a new session clears them.
      this.commitTeardown();
    }
    return result;
  }

  /**
   * Save the active session. The session remains active on success.
   *
   * An external `signal` (e.g. the sidebar's "Save All" abort controller)
   * is composed with the host's own `saveAbortController` so callers of
   * `cancelActiveSave()` can interrupt an in-flight save without having to
   * own the controller themselves.
   */
  async saveActive(
    layerIds?: readonly LayerId[],
    signal?: AbortSignal,
    conflictPolicy: SaveConflictPolicy = "refuse",
  ): Promise<SaveResult> {
    const session = this.activeSession.value;
    if (session === undefined) {
      throw new Error("No active session to save");
    }
    if (this.hasLiveEdit) {
      throw new Error(PAINTING_IN_PROGRESS_MESSAGE);
    }
    if (this.saveAbortController !== undefined) {
      throw new Error("A save is already in flight");
    }
    const savedLayerIds =
      layerIds ?? session.config.layers.map((layer) => layer.layerId);
    // Also before the conflict scan, which must not compare with past data.
    this.assertSavesToCurrentData(savedLayerIds);
    const controller = new AbortController();
    this.saveAbortController = controller;
    this.saveInProgress.value = true;
    const onExternalAbort = () => controller.abort();
    if (signal !== undefined) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    try {
      // 1. Snapshot the dirty chunks (coords + bytes + content hash) BEFORE the
      //    write — `session.save()` rebaselines/clears the dirty set on success,
      //    and these bytes are exactly what we're sending.
      this.saveProgress.value = { kind: "writing" };
      const layerFilter =
        layerIds !== undefined ? new Set<LayerId>(layerIds) : undefined;
      // The host and the library collect the dirty set separately — this
      // snapshot for verification, `session.save()`'s own for the write — and
      // the owned box is only guaranteed identical because nothing can mutate
      // the overlay between them: every mutation source is a macrotask, and
      // this window awaits only already-resolved promises. That is an
      // invariant, not a mechanism, so measure it rather than trust it.
      const dirtyBefore = dirtyFingerprint(session);
      const snapshot: OwnedChunkWrite[] = await this.planOwnedWrites(
        await collectDirtyChunks(session.overlay, layerFilter),
      );
      // 2. Write to the backend. The library builds the payload and calls the
      //    save target itself, so the region is installed around the call
      //    rather than passed in; `withSessionRegions` clears it unconditionally.
      if (dirtyFingerprint(session) !== dirtyBefore) {
        // Something edited the overlay while the save was being planned, so the
        // library is about to collect a different set of chunks than the one
        // verification will check. Refuse rather than report a durability that
        // was measured against different bytes; the paint stays dirty and the
        // user can save again.
        throw new Error(
          "the edit overlay changed while the save was being prepared: " +
            "refusing to verify a save against a different set of chunks",
        );
      }
      // 2a. Refuse to clobber work that landed after this session read the
      //     region. Runs on the same `snapshot` the write and the verifier
      //     use, so the owned sub-box compared is the one written — and before
      //     `session.save()`, because a refused save must leave the overlay,
      //     dirty flags and undo history untouched.
      //
      //     This is REAL NETWORK I/O inside the window property 2 of
      //     `owned_chunk_write.ts` requires to stay microtask-only, which is
      //     why the fingerprint is re-checked below rather than only above.
      //     The check above cannot cover this: it ran before the scan existed.
      if (conflictPolicy === "refuse") {
        const scan = await scanForStaleBaselines(
          snapshot,
          this.staleBaselineReaders(session),
          controller.signal,
        );
        if (refusesSave(scan)) throw new SaveConflictError(scan);
        // The scan takes one fresh read per dirty chunk, so the user has had
        // seconds in which to keep painting. Anything that landed in that time
        // is in the overlay but NOT in `snapshot`: the library would collect it
        // and write it, while this save verifies a different set and never
        // scanned the new chunks for conflicts at all. Refuse instead — the
        // paint stays dirty and the next save covers all of it.
        if (dirtyFingerprint(session) !== dirtyBefore) {
          throw new Error(
            "the edit overlay changed while the save was being checked for " +
              "conflicts: refusing to write chunks that were never checked",
          );
        }
      }
      const regions = this.requireSessionRegions();
      this.assertSavesToCurrentData(savedLayerIds);
      const result = await this.saveTarget.withSessionRegions(regions, () =>
        session.save(layerIds, controller.signal),
      );
      // 3. Retain the client's own copy of every saved chunk and mark it
      //    unconfirmed until read-back proves it durable. Scope to layers the
      //    write reported as succeeded.
      const savedLayers = new Set<LayerId>();
      for (const o of result.outcomes) {
        if (o.status === "succeeded") savedLayers.add(o.layerId);
      }
      const toVerify = snapshot.filter((c) => savedLayers.has(c.layerId));
      for (const c of toVerify) {
        this.chunkSource.recordSavedBaseline(
          c.layerId,
          c.resolution,
          c.chunkId,
          c.bytes,
        );
        this.unconfirmedChunks.set(
          `${c.layerId}|${c.resolution}|${c.chunkId}`,
          c,
        );
      }
      // 4. Read back each saved chunk and confirm — the gate for "Saved".
      await this.verifySavedChunks(toVerify, controller.signal);
      // 5. Show what everyone else saved too. Our own chunks are already
      //    correct on screen, so this is for the ones nobody here touched —
      //    which is exactly what a save-scoped invalidation cannot reach.
      this.reloadLoadedChunks();
      return result;
    } finally {
      if (signal !== undefined) {
        signal.removeEventListener("abort", onExternalAbort);
      }
      if (this.saveAbortController === controller) {
        this.saveAbortController = undefined;
        this.saveInProgress.value = false;
        // A throw before `verifySavedChunks` never reaches the code that
        // resolves progress, so the topbar would sit on "Still saving your
        // changes…" forever while the tracker already reported failure.
        if (this.saveProgress.value.kind === "writing") {
          this.saveProgress.value = { kind: "idle" };
        }
      }
    }
  }

  /**
   * The id under which this session's unsaved paint is filed.
   *
   * Derived from the work, not the session, so a tab that reopens the same
   * region after a crash computes the same id. Note the bbox is expressed in
   * the session's chosen resolution, so opening the same physical region at a
   * different resolution is a different draft — which is the wanted answer,
   * since the chunks would not line up anyway.
   */
  private draftIdForSession(session: EditSession): string {
    const scopes = session.config.layers.flatMap((layer) =>
      layer.selectedResolutions.map((resolution) => ({
        layerId: String(layer.layerId),
        resolution: String(resolution),
      })),
    );
    const bbox = session.config.region.bbox;
    return draftIdForRegion(
      scopes,
      [bbox[0], bbox[1], bbox[2]],
      [bbox[3], bbox[4], bbox[5]],
    );
  }

  private async drafts(): Promise<EditDraftStore> {
    this.draftStore ??= await EditDraftStore.open();
    return this.draftStore;
  }

  /**
   * Write this session's unsaved paint somewhere it survives the tab.
   *
   * Rejects rather than resolving quietly when storage is unavailable: the
   * caller is about to do something irreversible on the strength of this, so
   * "the net is not there" has to reach it.
   */
  async snapshotDraft(reason: DraftReason): Promise<EditDraft> {
    const session = this.activeSession.value;
    if (session === undefined) {
      throw new Error("No active session to snapshot");
    }
    const dirty = await collectDirtyChunks(session.overlay);
    const draft: EditDraft = {
      draftId: this.draftIdForSession(session),
      savedAt: Date.now(),
      reason,
      scopes: session.config.layers.flatMap((layer) =>
        layer.selectedResolutions.map(
          (resolution) => `${String(layer.layerId)}|${String(resolution)}`,
        ),
      ),
      chunks: dirty.map((chunk) => ({
        layerId: String(chunk.layerId),
        resolution: String(chunk.resolution),
        voxelSizeNm: Resolution.toVoxelSize(chunk.resolution),
        chunkId: String(chunk.chunkId),
        // Copied: the overlay buffer keeps being painted into after this.
        bytes: new Uint8Array(asWritableBytes(chunk.bytes.asView())),
      })),
    };
    await (await this.drafts()).put(draft);
    return draft;
  }

  /** The draft filed for the region this session is editing, if any. */
  async findDraftForActiveSession(): Promise<EditDraft | undefined> {
    const session = this.activeSession.value;
    if (session === undefined) return undefined;
    return (await this.drafts()).get(this.draftIdForSession(session));
  }

  /** Discard the draft for this session's region. */
  async discardDraftForActiveSession(): Promise<void> {
    const session = this.activeSession.value;
    if (session === undefined) return;
    await (await this.drafts()).delete(this.draftIdForSession(session));
  }

  /**
   * Paint a draft's chunks back into the active session, as one undo step.
   *
   * Goes through the write protocol for the same reason the merge does: bytes
   * that reach only the backend leave the overlay disagreeing with storage.
   * Restoring is deliberately a whole-chunk overwrite of the drafted chunks —
   * the draft IS the state the user wants back, not a delta to reconcile.
   */
  async restoreDraft(draft: EditDraft): Promise<number> {
    const session = this.activeSession.value;
    if (session === undefined) {
      throw new Error("No active session to restore into");
    }
    const edit = session.beginEdit({
      description: "Restore unsaved paint",
      tag: "draft.restore",
    });
    let restored = 0;
    try {
      for (const chunk of draft.chunks) {
        const layer = toLayerId(chunk.layerId);
        const resolution = Resolution.from(chunk.voxelSizeNm);
        const metadata = await this.layerMetadataSource.resolve(layer);
        const scale = scaleFor(metadata, resolution);
        if (scale === undefined) continue;
        const slot = await edit.beginWrite({
          layerId: layer,
          resolution,
          chunkId: chunk.chunkId,
        });
        asWritableBytes(slot.data).set(chunk.bytes);
        edit.commitWrites(slot, {
          origin: [0, 0, 0],
          size: scale.chunkDataSize,
        });
        restored++;
      }
    } catch (error) {
      await edit.discard();
      throw error;
    }
    if (restored === 0) await edit.discard();
    else edit.record();
    return restored;
  }

  /**
   * Fold the remote's changes into the overlay for every chunk a scan found
   * diverged, as ONE undo step.
   *
   * Applied through `session.beginEdit()` rather than written straight to the
   * backend, and that is the whole design. The library re-baselines a layer it
   * is told succeeded from the OVERLAY's bytes, so merged bytes that reached
   * only the backend would leave the overlay holding the un-merged version,
   * the next save would push it back over the merge, and the merge would be
   * undone by the act of saving again. Going through the write protocol also
   * buys undo for free: a merge the user dislikes is Ctrl+Z.
   *
   * A chunk both sides changed in the same place cannot be combined at all.
   * Those are RELOADED instead: the owned box goes back to what storage
   * holds and the local edits in it are dropped. That is the one case here
   * that destroys the user's work, which is why the outcome counts it
   * separately and the caller is expected to say so.
   *
   * Nothing durable is advanced to unblock the save that follows — see the
   * comment in the apply loop for why that was tried and reverted. The save
   * instead carries a policy scoped to itself alone.
   *
   * Chunks the scan could not compare are skipped: with no baseline there is
   * no third input, so there is nothing to merge them from.
   */
  async mergeConflicts(
    scan: StaleBaselineScan,
    clashWinner: ClashWinner = "theirs",
    signal?: AbortSignal,
  ): Promise<MergeConflictsOutcome> {
    const session = this.activeSession.value;
    if (session === undefined) {
      throw new Error("No active session to merge into");
    }
    const readers = this.staleBaselineReaders(session);

    // Every network read happens BEFORE the edit is opened. The session allows
    // exactly one live `Edit` at a time, so holding one across per-chunk reads
    // would make any brush stroke during the merge throw `ConcurrentEditError`
    // — the tool's `beginEdit` would be refused for as long as the reads take.
    const prepared: {
      readonly write: OwnedChunkWrite;
      readonly remote: ReadonlyChunkVoxelBuffer;
      readonly baseline: ReadonlyChunkVoxelBuffer;
    }[] = [];
    for (const { write } of scan.diverged) {
      if (signal?.aborted === true) {
        throw new Error("the merge was cancelled before anything was changed");
      }
      const remote = await readers.readRemote(write, signal);
      const baseline = await readers.readRetainedBaseline(write, signal);
      // ALL OR NOTHING, and this must stay a throw rather than a skip. The
      // save that follows a reconcile carries `"just-merged"` and skips the
      // scan, on the promise that the payload now incorporates the remote.
      // Silently dropping a chunk here breaks exactly that promise: it would
      // still hold this session's pre-merge bytes, and the unscanned save
      // would post them over the colleague's newer ones with no dialog and no
      // way back. Every chunk in `scan.diverged` was readable and had a
      // baseline moments ago, so failing here is a fresh transient fault —
      // worth a retry, never worth a silent overwrite. Thrown before the edit
      // is opened, so nothing has been touched.
      if (remote === undefined || baseline === undefined) {
        throw new Error(
          `couldn't re-read ${write.layerId} chunk ${write.chunkId} to merge ` +
            "it, so nothing was combined",
        );
      }
      prepared.push({ write, remote, baseline });
    }
    if (prepared.length === 0) {
      return { mergedChunks: 0, acceptedFromRemote: 0, conflicted: 0 };
    }

    // From here the only await is `beginWrite`, which materializes a chunk the
    // session already pinned and dirtied — an overlay hit, not a fetch.
    const edit = session.beginEdit({
      description: "Merge concurrent edits",
      tag: "reconcile.merge",
    });
    let acceptedFromRemote = 0;
    let conflicted = 0;
    let mergedChunks = 0;
    try {
      for (const { write, remote, baseline } of prepared) {
        const slot = await edit.beginWrite({
          layerId: write.layerId,
          resolution: write.resolution,
          chunkId: write.chunkId,
        });
        const merge = mergeOwnedRegion(
          baseline.asView(),
          slot.data,
          remote.asView(),
          write.owned,
          clashWinner,
        );
        // A collision costs only the voxels it covers; the merge resolved them
        // to the remote already. The owned box is never handed back wholesale
        // here — that is Take theirs, and only when the user asks for it.
        asWritableBytes(slot.data).set(merge.merged);
        edit.commitWrites(slot, ownedSubregion(write.owned));

        // NOTHING DURABLE IS ADVANCED HERE. An earlier version recorded
        // `remote` as the retained baseline, reasoning that the overlay now
        // agreed with it. That is true only while the merge stands — and the
        // merge is an undo entry, so it need not. Undo rolled the overlay back
        // to the pre-merge bytes while the baseline kept claiming we had
        // reconciled, and the next scan then compared remote against itself,
        // said "unchanged", and let the save POST our stale bytes over the
        // colleague's work with no dialog: the exact silent overwrite this
        // feature exists to prevent, reachable by pressing Ctrl+Z.
        //
        // The save that follows a merge instead carries the `"just-merged"`
        // policy, which is scoped to that one save. Every later save scans
        // from the original baseline, so an undone merge simply raises the
        // conflict again.
        mergedChunks++;
        acceptedFromRemote += merge.acceptedFromRemote;
        conflicted += merge.conflicted;
      }
    } catch (error) {
      await edit.discard();
      throw error;
    }
    edit.record();
    return { mergedChunks, acceptedFromRemote, conflicted };
  }

  /**
   * Give every chunk a scan flagged back to the remote, dropping the local
   * edits in their owned boxes, as ONE undo step.
   *
   * This is the dialog's Reload, and the same operation the automatic path
   * applies to a chunk it cannot combine. It differs from a merge in what it
   * needs: only the remote's bytes, never a baseline. That is why it covers
   * chunks the scan could NOT compare as well as the ones it found diverged —
   * an unprovable chunk has no third input to merge from, but it can still be
   * given back wholesale. Before this existed, a refusal made entirely of
   * unprovable chunks left the user a choice between overwriting a colleague's
   * work and never saving.
   *
   * A chunk whose remote cannot be read is left exactly as it was and counted,
   * rather than failing the whole reload: one unreachable chunk is one chunk
   * not reloaded, and the save that follows still scans, so it is caught
   * rather than written blind.
   *
   * Nothing durable is advanced, for the same reason the merge advances
   * nothing: this is an undo entry, so the next save must still scan from the
   * baseline this session actually observed.
   */
  /**
   * Refetch every loaded chunk of the writable layers from storage.
   *
   * Scoped to what is LOADED rather than to what this session wrote, which is
   * the whole point: a colleague's work in a chunk nobody here painted was
   * otherwise stuck on screen as this session first read it, and no amount of
   * reconciling our own writes would have shown it. Returns the number of
   * chunks evicted.
   *
   * Costs one round-trip of blank (or coarse-scale) frame per chunk — the GPU
   * patch is bound inside the base chunk's draw call, so a chunk that is not
   * resident draws neither the data nor the paint. The paint itself is never
   * at risk: it lives in the session overlay and the per-layer patch store,
   * and comes back with the chunk.
   */
  reloadLoadedChunks(): number {
    const session = this.activeSession.value;
    if (session === undefined) return 0;
    const scopes = writableScopes(session, (layerId) =>
      this.isLayerWritable(layerId),
    );
    const evicted = this.chunkSource.invalidateLoadedChunks(scopes);
    // The eviction is only half of it. A chunk this session painted carries a
    // GPU patch whose mask was derived from the bytes just evicted, so left
    // alone it keeps painting this session's older values over the newer ones
    // that arrive — a colleague's work ends up underneath, invisible until the
    // page is reloaded. Re-deriving the mask as "what this session changed"
    // lets everything else render from the chunk that comes back.
    if (evicted > 0) void this.resyncPatchesAfterRefetch(scopes);
    // The 3D preview composites the same datasource bytes; nothing evicted,
    // nothing to redraw.
    if (evicted > 0) this.paintedVolumeBinding.onDatasourceRefetched();
    return evicted;
  }

  /** Re-derive every patched chunk's mask for the layers just refetched. */
  private async resyncPatchesAfterRefetch(
    scopes: readonly {
      readonly layerId: LayerId;
      readonly resolution: Resolution;
    }[],
  ): Promise<void> {
    for (const { layerId, resolution } of scopes) {
      const entry = this.perLayer.get(layerId);
      if (entry?.mirror === undefined) continue;
      const coords = Array.from(
        entry.patchStore.source.chunks.keys(),
        (key) => {
          const [x, y, z] = key.split(",").map(Number);
          return {
            layerId,
            resolution,
            chunkId: ChunkIdFactory.fromCoord({ x, y, z }),
          };
        },
      );
      if (coords.length === 0) continue;
      await entry.mirror.resyncAfterRefetch(coords);
    }
  }

  /**
   * Whether this session may write the layer. Unknown layers read as writable,
   * matching the save path: the intent is the only place the read-only flag
   * lives, and a layer missing from it has never been marked read-only.
   */
  private isLayerWritable(layerId: LayerId): boolean {
    const intent = this.state.value.value;
    if (intent === null) return true;
    for (const layer of intent.layers) {
      if (layer.layerId === layerId) return layer.writable;
    }
    return true;
  }

  async reloadConflictedChunks(
    scan: StaleBaselineScan,
    signal?: AbortSignal,
  ): Promise<ReloadConflictedOutcome> {
    const session = this.activeSession.value;
    if (session === undefined) {
      throw new Error("No active session to reload into");
    }
    const readers = this.staleBaselineReaders(session);

    // Every read happens BEFORE the edit is opened: the session allows one
    // live `Edit`, so holding one across per-chunk reads would make any brush
    // stroke during the reload throw `ConcurrentEditError`.
    const prepared: {
      readonly write: OwnedChunkWrite;
      readonly remote: ReadonlyChunkVoxelBuffer;
    }[] = [];
    let unreadableChunks = 0;
    for (const { write } of [...scan.diverged, ...scan.uncomparable]) {
      if (signal?.aborted === true) break;
      const remote = await readers.readRemote(write, signal);
      if (remote === undefined) {
        unreadableChunks++;
        continue;
      }
      prepared.push({ write, remote });
    }
    if (prepared.length === 0) {
      return { reloadedChunks: 0, unreadableChunks };
    }

    const edit = session.beginEdit({
      description: "Reload from storage",
      tag: "reconcile.reload",
    });
    let reloadedChunks = 0;
    try {
      for (const { write, remote } of prepared) {
        const slot = await edit.beginWrite({
          layerId: write.layerId,
          resolution: write.resolution,
          chunkId: write.chunkId,
        });
        asWritableBytes(slot.data).set(
          reloadedOwnedRegion(slot.data, remote.asView(), write.owned),
        );
        edit.commitWrites(slot, ownedSubregion(write.owned));
        reloadedChunks++;
      }
    } catch (error) {
      await edit.discard();
      throw error;
    }
    edit.record();
    return { reloadedChunks, unreadableChunks };
  }

  /**
   * The two reads the stale-baseline scan compares.
   *
   * `readRetainedBaseline` prefers the client's saved copy over the session's
   * opening baseline, and the order matters: after a mid-session save, what
   * this session last observed as remote truth is what it last wrote, not what
   * it opened with. Comparing against the opening baseline instead would report
   * our own earlier save as somebody else's change, on every chunk, from the
   * second save onwards.
   *
   * Returning `undefined` when neither is retained is deliberate — the scan
   * records that as unprovable rather than assuming the region is untouched.
   */
  private staleBaselineReaders(session: EditSession): RemoteBaselineReaders {
    return {
      readRemote: (write, signal) =>
        this.chunkSource.readFreshDecoded(
          write.layerId,
          write.resolution,
          write.chunkCoord,
          signal,
        ),
      readRetainedBaseline: async (write) => {
        const chunkKey = `${write.layerId}|${write.resolution}|${write.chunkId}`;
        // An UNCONFIRMED save's bytes were only attempted. `saveActive` records
        // them the moment the write is acked — before read-back proves the
        // backend actually holds them — so for a chunk still in this map they
        // are not "what we last observed remotely" at all.
        //
        // The merge kernel decides `mineChanged` as `mine != baseline`, so a
        // baseline of attempted bytes makes every voxel of that attempt look
        // untouched by us and hands it to the remote. A chunk re-dirtied after
        // an unconfirmed save would lose ALL of that save's paint back to the
        // pristine value, reported as zero unresolved conflicts — and with the
        // follow-up `"just-merged"` save skipping the scan, persisted.
        //
        // We genuinely do not know what the backend holds for these, which is
        // what `uncomparable` means. It withholds Merge and routes the user to
        // Overwrite (with a draft) or Keep editing, both of which keep the
        // paint.
        if (this.unconfirmedChunks.has(chunkKey)) return undefined;
        const saved = this.chunkSource.getSavedBytes(
          write.layerId,
          write.resolution,
          write.chunkId,
        );
        if (saved !== undefined) return saved;
        // Saved AND verified earlier this session, but the bounded byte cache
        // dropped it. The session-open baseline is NOT what we last observed
        // remotely — our own earlier save superseded it — so comparing against
        // it would report our own work as somebody else's change, and a merge
        // from it would treat voxels we have since erased as "untouched by us"
        // and take the remote's older label back. Report unprovable instead.
        if (this.verifiedSavedChunks.has(chunkKey)) {
          return undefined;
        }
        return session.overlay
          .baselineRefOf({
            layerId: write.layerId,
            resolution: write.resolution,
            chunkId: write.chunkId,
          })
          ?.retain();
      },
    };
  }

  /**
   * Read each just-saved chunk back from the backend (non-evicting, decode-aware)
   * and confirm it matches what we sent (TM-352). Drives {@link saveProgress};
   * a confirmed chunk is removed from {@link unconfirmedChunks}. Any chunk that
   * stays unconfirmed (after the retry budget, or on cancel) keeps its entry and
   * leaves `saveProgress` in `failed` — the save is NOT reported clean and the
   * user keeps their (client-retained) copy.
   */
  private async verifySavedChunks(
    chunks: readonly OwnedChunkWrite[],
    signal: AbortSignal,
  ): Promise<void> {
    const total = chunks.length;
    if (total === 0) {
      this.saveProgress.value = { kind: "idle" };
      return;
    }
    let confirmed = 0;
    this.saveProgress.value = { kind: "verifying", confirmed, total };
    // Bounded worker pool over a shared cursor (TM-455): one read-back per chunk
    // is pure round-trip latency, and serially that dominates a large save. JS is
    // single-threaded, so `confirmed` and the Map mutations only interleave at
    // `await` points. Concurrent chunks may interleave their `reverifying`
    // reports — the counts stay correct, only the reported attempt jitters.
    let nextChunk = 0;
    const verifyWorker = async (): Promise<void> => {
      while (nextChunk < total) {
        const c = chunks[nextChunk++];
        const ok = await this.verifyOneSavedChunk(c, signal, (attempt) => {
          // The first read-back didn't confirm (the request succeeded, the data
          // just isn't verified) — surface that we're re-checking, NOT that the
          // connection is slow.
          this.saveProgress.value = {
            kind: "reverifying",
            confirmed,
            total,
            attempt,
          };
        });
        if (ok) {
          const key = `${c.layerId}|${c.resolution}|${c.chunkId}`;
          this.unconfirmedChunks.delete(key);
          // Track the verified chunk so exit can evict its stale datasource cache
          // entry (TM-352) — the backend provably holds these bytes.
          this.verifiedSavedChunks.set(key, c);
          confirmed += 1;
        }
        // Back to the in-progress state for the next chunk's first attempt.
        this.saveProgress.value = { kind: "verifying", confirmed, total };
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(VERIFY_CONCURRENCY, total) }, () =>
        verifyWorker(),
      ),
    );
    const unconfirmed = total - confirmed;
    this.saveProgress.value =
      unconfirmed === 0
        ? { kind: "idle" }
        : { kind: "failed", unconfirmed, total };
  }

  /**
   * Confirm a single saved chunk, retrying read errors and transient mismatches
   * (read-after-write lag / backend mid-write) with backoff. Returns `false`
   * (unconfirmed) once the retry budget is exhausted or `signal` aborts — never
   * a false positive. The spinner stays up across the retries.
   */
  private async verifyOneSavedChunk(
    chunk: OwnedChunkWrite,
    signal: AbortSignal,
    onRetry: (attempt: number) => void,
  ): Promise<boolean> {
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) return false;
      try {
        const ok = await this.chunkSource.confirmChunkPersisted(
          chunk.layerId,
          chunk.resolution,
          chunk.chunkCoord,
          chunk.owned,
          signal,
        );
        if (ok) return true;
      } catch {
        // read error — fall through to retry
      }
      if (attempt >= VERIFY_BACKOFF_MS.length) return false;
      // The request answered (or errored) without confirming — report the
      // upcoming additional attempt before backing off.
      onRetry(attempt + 1);
      await this.delayWithAbort(VERIFY_BACKOFF_MS[attempt], signal);
    }
  }

  /** Resolve after `ms`, or early when `signal` aborts. Never rejects. */
  private delayWithAbort(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * Re-send every still-unconfirmed saved chunk from the client's retained copy
   * and re-verify (TM-352, the "Retry" action). The library is already
   * rebaselined, so we resend from `NgChunkSource`'s saved bytes rather than the
   * overlay. Cancellable; updates {@link saveProgress} like a normal save.
   */
  async retryUnconfirmedSaves(signal?: AbortSignal): Promise<void> {
    if (this.unconfirmedChunks.size === 0) return;
    if (this.saveAbortController !== undefined) {
      throw new Error("A save is already in flight");
    }
    const controller = new AbortController();
    this.saveAbortController = controller;
    this.saveInProgress.value = true;
    const onExternalAbort = () => controller.abort();
    if (signal !== undefined) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    try {
      const chunks = Array.from(this.unconfirmedChunks.values());
      this.saveProgress.value = { kind: "writing" };
      const payload: SavePayload = {
        sessionId: toSessionId("retry-unconfirmed-save"),
        savedAt: this.clock.now(),
        layerIds: [...new Set(chunks.map((c) => c.layerId))],
        chunks: chunks.map((c) => ({
          layerId: c.layerId,
          resolution: c.resolution,
          chunkId: c.chunkId,
          chunkCoord: c.chunkCoord,
          contentRef: c.contentRef,
          bytes:
            this.chunkSource.getSavedBytes(
              c.layerId,
              c.resolution,
              c.chunkId,
            ) ?? c.bytes,
        })),
      };
      this.assertSavesToCurrentData(payload.layerIds);
      await this.saveTarget.withSessionRegions(
        this.requireSessionRegions(),
        () => this.saveTarget.save(payload, controller.signal),
      );
      await this.verifySavedChunks(chunks, controller.signal);
    } finally {
      if (signal !== undefined) {
        signal.removeEventListener("abort", onExternalAbort);
      }
      if (this.saveAbortController === controller) {
        this.saveAbortController = undefined;
        this.saveInProgress.value = false;
        // A throw before `verifySavedChunks` never reaches the code that
        // resolves progress, so the topbar would sit on "Still saving your
        // changes…" forever while the tracker already reported failure.
        if (this.saveProgress.value.kind === "writing") {
          this.saveProgress.value = { kind: "idle" };
        }
      }
    }
  }

  /**
   * Abort the in-flight save started by `saveActive()`. No-op when no save
   * is in flight. Per `04-ui-shell.md` § "Cancellation", backends that
   * observe the signal stop after the current chunk and return `'partial'`.
   */
  cancelActiveSave(): void {
    this.saveAbortController?.abort();
  }

  /**
   * Register the default `HttpSaveBackend` (writes dirty chunks via the shared
   * {@link backendClient} to `POST /painting/cutout`) when a backend endpoint is
   * available and nothing else has registered a save backend. Idempotent, so it
   * is safe to call both at construction and again when the portal injects the
   * endpoint (`backendEndpointChanged`).
   */
  private ensureDefaultSaveBackend(): void {
    if (hasBackendEndpoint() && !hasAnySaveBackend()) {
      registerDefaultSaveBackend(
        new HttpSaveBackend({
          client: this.backendClient,
          resolveDataSourceUrl: (id) => this.resolveLayerDataSourceUrl(id),
        }),
      );
    }
  }

  /**
   * Install the layer-independent Zetta backend endpoint (TM-347), reachable
   * via `window.viewer.editSessionHost`. The embedding host (the portal) calls
   * this at viewer-ready so tool compute backends can reach the server; a later
   * call replaces the previous endpoint (e.g. on re-auth). Endpoint and auth
   * are entirely the host's concern — see `BackendEndpoint`:
   *
   *   const host = window.viewer.editSessionHost;
   *   host.configureBackend({
   *     // Backend ROOT, not a single API group. Request paths carry the group,
   *     // e.g. "/segmentation/propagate_mask" or later "/painting/...".
   *     baseUrl: "https://.../api",
   *     async authorize(init) {
   *       const token = await portalFetchToken(subportalId);
   *       const headers = new Headers(init.headers);
   *       headers.set("Authorization", token);
   *       return { ...init, headers };
   *     },
   *     // Optional: called after a 401 so the client can drop the stale
   *     // credential and retry once. Omit for cookie-based auth (see
   *     // `BackendEndpoint.invalidate`).
   *     invalidate() {
   *       clearCachedToken();
   *     },
   *   });
   */
  configureBackend(endpoint: BackendEndpoint): void {
    registerBackendEndpoint(endpoint);
  }

  /**
   * Lock leaving the edit session through NG's own UI, reachable via
   * `window.viewer.editSessionHost`. The embedding host (the portal) calls this
   * while a task must keep the tracer in the session; the topbar Exit-session
   * button then stays disabled with `reason` as its tooltip. A blank or missing
   * `reason` falls back to `DEFAULT_EXIT_LOCK_REASON`; a later call replaces
   * the reason, and repeating the current one notifies nobody.
   *
   * Only NG's UI is gated: `discardActive()`, `commitActive()`, `saveActive()`
   * and `saveCommitted()` stay callable, so the host can save and close the
   * session itself. The lock is runtime state that outlives session teardown
   * but not a page reload (see `exitLockReason`), so apply it per document and
   * feature-detect it, since older builds lack it:
   *
   *   const host = window.viewer.editSessionHost;
   *   if (typeof host.lockExit === "function") {
   *     host.lockExit("Complete the task to leave the edit session.");
   *   }
   *   // ...later, when the task no longer needs the lock:
   *   host.unlockExit();
   */
  lockExit(reason?: string): void {
    this.exitLockReason.value =
      typeof reason === "string" && reason.trim() !== ""
        ? reason
        : DEFAULT_EXIT_LOCK_REASON;
  }

  /**
   * Undo `lockExit()`, re-enabling the topbar Exit-session button. No-op while
   * exit is not locked.
   */
  unlockExit(): void {
    this.exitLockReason.value = undefined;
  }

  /**
   * Dev-only logout for the build-time Google-login backend (TM-349). Clears
   * NG's cached id_token, best-effort revokes the grant at Google, and forces
   * the account chooser on the next login. Reachable from the console as
   * `window.viewer.editSessionHost.logoutBackend()`. Returns `false` if no
   * Google-login backend is active.
   *
   * Cannot end Google's own SSO session (no third-party app can) — for a full
   * Google sign-out the user must do so at accounts.google.com.
   */
  logoutBackend(): boolean {
    const cleared = logoutBuildTimeBackendAuth();
    console.info(
      cleared
        ? "[backend] logged out; next request forces a fresh Google login."
        : "[backend] no Google-login backend active; nothing to clear.",
    );
    return cleared;
  }

  /**
   * Resolve the canonical data-source URL for a layer (e.g.
   * `gs://bucket/path|precomputed:`). Used by the default `HttpSaveBackend` to
   * map a layer to its `/cutout` `path`.
   */
  resolveLayerDataSourceUrl(layerId: LayerId): string | undefined {
    return resolveDataSourceUrl(this.viewer.layerManager, layerId);
  }

  // -- Committed-buffer lifecycle (post-commit, no active session) ---------

  /**
   * Drop the in-memory committed patches for `layerId` without persisting
   * them. Clears the corresponding `NgCommitTarget` entries and tears
   * down the layer's `LocalPatchStore` + `PatchedSegmentationRenderLayer`
   * so the base layer renders cleanly again. Safe to call any time.
   */
  resetLayer(layerId: LayerId): void {
    this.commitTarget.clearLayer(layerId);
    // The pin dies with the bytes it describes. An in-flight `saveCommitted`
    // already holds its own reference, so this cannot pull the region out from
    // under a save that is running against it.
    this.committedRegions.delete(layerId);
    const entry = this.perLayer.get(layerId);
    if (entry === undefined) return;
    this.paintedVolumeBinding.release(layerId);
    if (entry.mirror !== undefined) {
      try {
        entry.mirror.dispose();
      } catch {
        // ignore
      }
    }
    // Withdraw the texture cache from the layer's editPatchOverlay
    // watchable BEFORE disposing it. Otherwise the base segmentation
    // shader might still try to bind from a freed texture handle on the
    // next redraw.
    const patchOverlayWatchable = this.patchOverlayByLayer.get(layerId);
    if (patchOverlayWatchable !== undefined) {
      patchOverlayWatchable.value = undefined;
    }
    try {
      entry.textureCache.dispose();
    } catch {
      // ignore
    }
    try {
      entry.patchStore.dispose();
    } catch {
      // ignore
    }
    this.perLayer.delete(layerId);
    this._activeRegionByLayer.delete(layerId);
  }

  /** Drop the committed patches for every layer. */
  resetAllCommitted(): void {
    for (const layerId of [...this.perLayer.keys()]) {
      this.resetLayer(layerId);
    }
    // Make sure NgCommitTarget is fully empty even for layers whose
    // perLayer entry was already gone.
    this.commitTarget.clearAll();
    this.committedRegions.clear();
  }

  /**
   * Persist the in-memory committed patches for the given layers (or all
   * layers with pending changes if `layerIds` is omitted) via the host's
   * save backends. On per-layer success the corresponding committed
   * entries are cleared from `NgCommitTarget` and the layer's
   * `LocalPatchStore` + `PatchedSegmentationRenderLayer` are torn down.
   *
   * Distinct from `saveActive()`, which only writes the live session's
   * dirty chunks via the library's pipeline. This path is for committed
   * buffers that survived past session end.
   */
  async saveCommitted(layerIds?: readonly LayerId[]): Promise<SaveResult> {
    const targetLayers =
      layerIds !== undefined && layerIds.length > 0
        ? Array.from(new Set(layerIds))
        : this.commitTarget.pendingLayerIds();
    const outcomes: SaveLayerOutcome[] = [];
    for (const layerId of targetLayers) {
      const chunks = this.commitTarget.layerChunks(layerId);
      if (chunks.length === 0) continue;
      const payload: SavePayload = {
        // No live session; synthesize a marker session id. Backends in
        // v1 do not use this field for routing or auth.
        sessionId: toSessionId("post-commit-save"),
        savedAt: this.clock.now(),
        layerIds: [layerId],
        chunks: chunks.map((c) => ({
          layerId: c.layerId,
          resolution: c.resolution,
          chunkId: c.chunkId,
          chunkCoord: c.chunkCoord,
          contentRef: c.contentRef,
          bytes: c.bytes,
        })),
      };
      let layerResult: SaveResult;
      try {
        // The region THESE chunks were painted under — not whichever session
        // happens to be open now.
        const regions = this.committedRegions.get(layerId);
        if (regions === undefined) {
          throw new Error(
            `no committed edit region for ${layerId}: refusing to clip its ` +
              "committed chunks to a different session's region",
          );
        }
        if (regions === REGION_SPANS_SESSIONS) {
          throw new Error(
            `${layerId} has committed chunks from more than one edit session; ` +
              "save them before starting another session on this layer",
          );
        }
        this.assertSavesToCurrentData([layerId]);
        layerResult = await this.saveTarget.withSessionRegions(regions, () =>
          this.saveTarget.save(payload),
        );
      } catch (err) {
        outcomes.push({
          status: "failed",
          layerId,
          error: {
            kind: "recoverable",
            code: "save-target-threw",
            message: err instanceof Error ? err.message : String(err),
            at: this.clock.now(),
          },
        });
        continue;
      }
      for (const o of layerResult.outcomes) outcomes.push(o);
      // NOTE: `succeeded` here is a WRITE ACK, not confirmed durability.
      // `NgSaveTarget.saveOneLayer` says so itself, and read-back verification
      // runs only in `saveActive` and `retryUnconfirmedSaves` — never here. So
      // `resetLayer` below drops the client's only copy on the strength of that
      // ack. Whether this path should verify is a separate question; the
      // comment previously claimed it already did.
      for (const o of layerResult.outcomes) {
        if (o.status === "succeeded") this.resetLayer(o.layerId);
      }
    }
    return { overall: computeOverallOutcome(outcomes), outcomes };
  }

  /**
   * True iff there's at least one committed chunk pending in memory that
   * the user has not yet saved to the backend. Part of `hasUnsavedEdits()`.
   */
  hasPendingCommittedChanges(): boolean {
    return this.commitTarget.accepted.size > 0;
  }

  /**
   * True while leaving would lose edits: strokes in the open session that are
   * not saved yet, committed chunks still only in memory
   * (`hasPendingCommittedChanges()`), or saves not yet confirmed durable
   * (`hasUnconfirmedSaves()`, TM-352). Drives the `beforeunload` warning, so a
   * reload or tab close does not silently drop paint, and the Exit-session
   * confirmation.
   */
  hasUnsavedEdits(): boolean {
    return (
      this.activeSession.value?.dirty.isDirty() === true ||
      this.hasPendingCommittedChanges() ||
      this.hasUnconfirmedSaves()
    );
  }

  // -- Per-layer accessors --------------------------------------------------

  getPatchStoreForLayer(layerId: LayerId): LocalPatchStore | undefined {
    return this.perLayer.get(layerId)?.patchStore;
  }

  /**
   * Return a persistent watchable holding the bbox lo/hi voxels for `layerId`
   * in the layer's chunk space, or `undefined` when no session is active for
   * the layer. Constructed lazily on first call; the same instance is
   * returned on every subsequent call for the same layer.
   *
   * Wired into `SliceViewSegmentationDisplayState.editBboxLoHi` and
   * `ImageRenderLayerOptions.editBboxLoHi` per
   * `docs/edit-session-integration/architecture/06-bbox-rendering.md`
   * § "Wiring to the render layers".
   */
  getActiveRegionWatchableForLayer(
    layerName: string,
  ): WatchableValue<{ lo: vec3; hi: vec3 } | undefined> {
    let w = this.editBboxByLayer.get(layerName);
    if (w === undefined) {
      w = new WatchableValue<{ lo: vec3; hi: vec3 } | undefined>(
        this.readEditBboxForLayer(layerName),
      );
      this.editBboxByLayer.set(layerName, w);
    }
    return w;
  }

  /**
   * Move the viewer's global position to the center of the active edit
   * region. Only the display-dimension coordinates change; other global
   * coordinates (e.g. `t`) are left untouched. Returns `false` when no
   * session is active (no region to teleport to).
   *
   * Used by the topbar's "center on edit region" button and called
   * automatically at the end of `openSession`.
   */
  teleportToActiveRegionCenter(): boolean {
    const config = this.activeSessionConfig;
    if (config === undefined) return false;
    const region = this.computeActiveRegionSync(config);
    if (region === undefined) return false;
    const renderInfo = this.viewer.displayDimensionRenderInfo.value;
    // Snap to a covered voxel center rather than the geometric midpoint: a
    // one-voxel-thick region's midpoint can sit on a voxel boundary, which
    // `floor`s to a voxel outside the library's `[floor(lo), floor(hi))` clip
    // range, so every stroke is silently dropped until a manual nudge. See
    // `voxelCenterInBox`.
    this.viewer.position.value = voxelCenterInBox(
      this.viewer.position.value,
      renderInfo.displayDimensionIndices,
      region.lo,
      region.hi,
    );
    return true;
  }

  /**
   * Active edit region in the viewer's global display-voxel frame — the same
   * frame as the position readout — or `undefined` when no session/region is
   * active. Surfaced for the navigation panel's coordinate readout (TM-338).
   */
  activeRegionDisplayBounds(): ActiveRegion | undefined {
    const config = this.activeSessionConfig;
    if (config === undefined) return undefined;
    return this.computeActiveRegionSync(config);
  }

  /**
   * Move the viewer to a corner of the active edit region — the lower
   * (`"lo"`) or upper (`"hi"`) bound. Like {@link teleportToActiveRegionCenter}
   * but targets a corner; only the display-dimension coordinates change.
   * Snaps to the covered voxel center at that corner (a degenerate
   * `[point, point]` box resolves to `floor(point) + 0.5`), so the move lands
   * on the same whole voxel the readout floors to. Returns `false` when no
   * session is active.
   */
  teleportToActiveRegionCorner(corner: "lo" | "hi"): boolean {
    const config = this.activeSessionConfig;
    if (config === undefined) return false;
    const region = this.computeActiveRegionSync(config);
    if (region === undefined) return false;
    const renderInfo = this.viewer.displayDimensionRenderInfo.value;
    const point = corner === "lo" ? region.lo : region.hi;
    this.viewer.position.value = voxelCenterInBox(
      this.viewer.position.value,
      renderInfo.displayDimensionIndices,
      point,
      point,
    );
    return true;
  }

  /**
   * Returns the persistent per-layer watchable for the patched-mask
   * provider hook the base `SegmentationRenderLayer` consumes via
   * `editPatchOverlay`. The watchable's current value is the active
   * session's `PatchedSegmentationRenderLayer` (which implements
   * `PatchedMaskProvider`) for this layer, or `undefined` if no session
   * has attached a provider yet. Lazily allocated — same wiring pattern
   * as `getActiveRegionWatchableForLayer`.
   */
  getPatchOverlayWatchableForLayer(
    layerName: string,
  ): WatchableValue<PatchedMaskProvider | undefined> {
    let w = this.patchOverlayByLayer.get(layerName);
    if (w === undefined) {
      const existing = this.perLayer.get(layerName as LayerId)?.textureCache;
      w = new WatchableValue<PatchedMaskProvider | undefined>(existing);
      this.patchOverlayByLayer.set(layerName, w);
    }
    return w;
  }

  private readEditBboxForLayer(
    layerName: string,
  ): { lo: vec3; hi: vec3 } | undefined {
    // The `LayerId` newtype is a branded string; the lookup map is keyed by
    // the brand, but at runtime branded strings are plain strings, so the
    // cast is a no-op.
    const region = this._activeRegionByLayer.get(layerName as LayerId)?.value;
    if (region === undefined) return undefined;
    return {
      lo: vec3.fromValues(region.lo[0], region.lo[1], region.lo[2]),
      hi: vec3.fromValues(region.hi[0], region.hi[1], region.hi[2]),
    };
  }

  /**
   * Re-evaluate every per-layer bbox watchable from `_activeRegionByLayer`.
   * Called on session open / close.
   */
  private refreshEditBboxWatchables(): void {
    for (const [layerName, watchable] of this.editBboxByLayer) {
      watchable.value = this.readEditBboxForLayer(layerName);
    }
  }

  /**
   * Return a persistent watchable holding the set of resolutions the layer's
   * slice-view render layers are allowed to display while a session is
   * active, or `undefined` when no session is active for the layer.
   *
   * Used by `SliceViewRenderLayer.getSources` to filter the multiscale
   * source's scales, restricting display to the user-selected resolutions
   * for both writable and locked layers in the session.
   */
  getAllowedResolutionsWatchableForLayer(
    layerName: string,
  ): WatchableValue<ReadonlySet<ResolutionType> | undefined> {
    let w = this.allowedResolutionsByLayer.get(layerName);
    if (w === undefined) {
      w = new WatchableValue<ReadonlySet<ResolutionType> | undefined>(
        this.readAllowedResolutionsForLayer(layerName),
      );
      this.allowedResolutionsByLayer.set(layerName, w);
    }
    return w;
  }

  private readAllowedResolutionsForLayer(
    layerName: string,
  ): ReadonlySet<ResolutionType> | undefined {
    return this._allowedResolutionsByLayer.get(layerName as LayerId);
  }

  private refreshAllowedResolutionsWatchables(): void {
    for (const [layerName, watchable] of this.allowedResolutionsByLayer) {
      watchable.value = this.readAllowedResolutionsForLayer(layerName);
    }
  }

  // -- Reload restore -------------------------------------------------------

  /**
   * Promise of the in-flight restore attempt, if any. Used to coalesce
   * repeated `state.changed` firings during the same restore window
   * (e.g. URL parse → layer add → data-source load each dispatch
   * `state.changed` indirectly).
   */
  private restoreInFlight: Promise<void> | undefined;

  /**
   * Re-open a session from `state` after a viewer reload. No-op when no
   * intent is persisted or when a session is already active.
   *
   * Layers and their data sources load asynchronously after URL parse, so
   * this method awaits per-layer readiness via the metadata source's
   * `waitForVolumetricReady` gate before validating resolutions. Without it,
   * restore would race data-source loading and clear the persisted session on
   * a transient "no-volumetric-data-source" error. Restore is otherwise
   * annotation-independent (TM-299): the region comes from `intent.region`, so
   * a deleted source annotation layer does not break reopening.
   */
  async tryRestoreFromState(): Promise<void> {
    if (this.restoreInFlight !== undefined) return this.restoreInFlight;
    if (this.activeSession.value !== undefined) return;
    const intent = this.state.value.value;
    if (intent === null) return;
    // Lock the intent's layers in NG's UI while the restore waits for them
    // (see `session_layer_structure_lock.ts`): deleting or renaming one now
    // would fail the restore and clear the intent. Cleared when the attempt
    // ends; on success the active session already holds the lock.
    this.sessionLock.restoringLayerIds.value = new Set(
      intent.layers.map((l) => l.layerId),
    );
    const attempt = this.runRestoreAttempt().finally(() => {
      this.restoreInFlight = undefined;
      this.sessionLock.restoringLayerIds.value = undefined;
    });
    this.restoreInFlight = attempt;
    return attempt;
  }

  private async runRestoreAttempt(): Promise<void> {
    // Capture the intent at attempt-start so that if `state` is mutated
    // mid-await (user pastes a new state, or `failRestore` clears it),
    // we abandon this attempt rather than mis-applying stale config.
    const intent = this.state.value.value;
    if (intent === null) return;
    if (this.refusesPastDataRestore(intent)) return;

    // Restore is annotation-independent (TM-299): the region is reconstructed
    // from `intent.region` (self-describing `lo`/`hi` + `dimensions`), so a
    // deleted source annotation layer no longer breaks reopening the session.

    for (const layer of intent.layers) {
      try {
        await this.layerMetadataSource.waitForVolumetricReady(layer.layerId);
        if (!this.intentIsStillCurrent(intent)) return;
        const metadata = await this.layerMetadataSource.resolve(layer.layerId);
        if (!this.intentIsStillCurrent(intent)) return;
        const availableResolutions = new Set(
          metadata.scales.map((s) => s.resolution),
        );
        for (const resolution of layer.resolutions) {
          if (!availableResolutions.has(resolution)) {
            if (this.refusesPastDataRestore(intent)) return;
            this.failRestore(
              `Edit session reference invalid: resolution ${JSON.stringify(resolution)} unavailable on layer ${JSON.stringify(layer.layerId)}.`,
            );
            return;
          }
        }
      } catch (err) {
        if (!this.intentIsStillCurrent(intent)) return;
        if (this.refusesPastDataRestore(intent)) return;
        const message = err instanceof Error ? err.message : String(err);
        this.failRestore(`Edit session reference invalid: ${message}`);
        return;
      }
    }

    // Reconstruct the single region frame from the persisted dimensions; the
    // library `Resolution` tag is derived from it on demand at use sites.
    const config: HostSessionConfig = {
      bboxVoxelCoords: [
        intent.region.lo[0],
        intent.region.lo[1],
        intent.region.lo[2],
        intent.region.hi[0],
        intent.region.hi[1],
        intent.region.hi[2],
      ],
      regionSpace: coordinateSpaceFromJson(intent.region.dimensions),
      layers: intent.layers,
    };
    if (!this.intentIsStillCurrent(intent)) return;
    try {
      await this.openSession(config);
    } catch (err) {
      if (this.refusesPastDataRestore(intent)) return;
      const message = err instanceof Error ? err.message : String(err);
      this.failRestore(`Could not re-open session: ${message}`);
    }
  }

  /**
   * Not `failRestore`: that erases the session's record, which a reload can
   * still restore once the layers show current data.
   */
  private refusesPastDataRestore(intent: EditSessionIntent): boolean {
    try {
      this.assertCurrentData(intent.layers);
      return false;
    } catch (err) {
      if (!(err instanceof PastDataError)) throw err;
      StatusMessage.showTemporaryMessage(
        `${err.message} Then reload to resume the session.`,
        10000,
      );
      return true;
    }
  }

  private intentIsStillCurrent(intent: EditSessionIntent): boolean {
    if (this.activeSession.value !== undefined) return false;
    return this.state.value.value === intent;
  }

  // -- Disposal -------------------------------------------------------------

  override disposed(): void {
    // Best-effort: if a session is still alive, drop in-memory state. We do
    // not await — disposal is synchronous.
    if (this.activeSession.value !== undefined) {
      void this.activeSession.value.discard().catch(() => {});
    }
    this.teardownHotkeyBinder();
    this.teardownPerLayer();
    this.commitTarget.clearAll();
    this.committedRegions.clear();
    super.disposed();
  }

  // -- Internal helpers -----------------------------------------------------

  private buildLibraryConfig(config: HostSessionConfig): EditSessionConfig {
    if (config.layers.length === 0) {
      throw new InvalidSessionConfigError(
        "EditSessionConfig.layers must be non-empty",
      );
    }
    const layers: LayerSelection[] = config.layers.map((l) => ({
      layerId: l.layerId,
      selectedResolutions: [...l.resolutions],
    }));

    // The library no longer ships tools (TM-315): the config carries only the
    // session region + layers. The host constructs its own painting tools
    // AFTER `EditSession.open(...)` via `instantiatePaintingTools`.
    return {
      layers,
      region: {
        bbox: config.bboxVoxelCoords,
        resolution: regionResolution(config.regionSpace),
      },
    };
  }

  /**
   * Undo-history bounds sized to the session's largest writable chunk
   * (TM-373). The library reads the policy once, in `EditSession.open`, so the
   * chunk sizes are resolved before it. `resolve` is the adapter `open` reads
   * metadata through, so the sizes are the ones the library will see; it has
   * the same precondition as `open` (the layer's source has loaded).
   */
  private async historyPolicyFor(
    config: HostSessionConfig,
  ): Promise<HistoryPolicy> {
    const writable = await Promise.all(
      config.layers
        .filter((layer) => layer.writable)
        .map(async (layer) => ({
          metadata: await this.layerMetadataSource.resolve(layer.layerId),
          resolutions: layer.resolutions,
        })),
    );
    return editHistoryPolicy(writable);
  }

  /**
   * Construct the consumer-owned painting tools for a freshly-opened session
   * (TM-315). Resolves per-layer metadata (the library no longer exposes its
   * internal `metadataByLayer`), wires `PaintingCompute` to read the host's
   * active-tool id (so the eraser never inherits the brush's image mask,
   * TM-297), and builds the cross-layer baseline reader the masked brush uses
   * for its image (mask) layer.
   */
  /**
   * Pick the default brush mask for a freshly-opened session: the first
   * session layer that is an image (reference) layer with a thresholdable
   * voxel type. Mirrors the brush panel's reference-layer filtering so the
   * default matches what the user would pick first. Returns `undefined` when
   * the session has no usable image layer (e.g. only segmentation or uint64).
   */
  private defaultBrushMask(
    config: HostSessionConfig,
    metadataByLayer: ReadonlyMap<LayerId, LayerMetadata>,
  ): PaintingMaskConfig | undefined {
    for (const l of config.layers) {
      const managed = this.viewer.layerManager.getLayerByName(l.layerId);
      if (layerKindOf(managed) !== "image") continue;
      const meta = metadataByLayer.get(l.layerId);
      if (meta === undefined) continue;
      const range = voxelDataTypeRange(meta.voxelDataType);
      if (range === null) continue;
      return {
        imageLayerId: l.layerId,
        imageResolution: l.resolutions[0],
        thresholdLow: range.min,
        thresholdHigh: range.max,
        coverageThreshold: DEFAULT_COVERAGE_THRESHOLD,
        minComponentSize: 0,
        binaryClosing: 0,
        filterComponentsFirst: false,
      };
    }
    return undefined;
  }

  /**
   * Register a NON-session image layer as an available brush reference mask
   * (TM-317 follow-up): a layer left "off" on session entry can still be used
   * to threshold-mask strokes. The read path (`readChunkAt` →
   * `resolveVolumeChunkSource`) already resolves any loaded layer by name — it
   * only needs the layer's metadata and an allowed resolution registered on the
   * host-owned maps the tools consult. This resolves the metadata once (cached)
   * and pins `resolution` so the TM-350 gate passes without opening the layer's
   * full pyramid.
   *
   * Idempotent; safe to call on every reference-picker change. A no-op for
   * session layers (already registered), when there is no active session, or on
   * a metadata failure — the stroke simply stays unmasked until it succeeds.
   * uint64 / scale-less layers are rejected as a backstop; the picker disables
   * them up front.
   */
  async ensureMaskReference(
    layerId: LayerId,
    resolution: ResolutionType,
  ): Promise<void> {
    if (this.activeSession.value === undefined) return;
    if (!this.toolMetadataByLayer.has(layerId)) {
      let metadata: LayerMetadata;
      try {
        metadata = await this.layerMetadataSource.resolve(layerId);
      } catch {
        return;
      }
      // Re-check: a concurrent call (or session teardown) may have resolved the
      // race while we awaited.
      if (this.activeSession.value === undefined) return;
      if (metadata.voxelDataType === "uint64" || metadata.scales.length === 0) {
        return;
      }
      if (!this.toolMetadataByLayer.has(layerId)) {
        this.toolMetadataByLayer.set(layerId, metadata);
      }
    }
    const allowed = this.toolAllowedResolutionsByLayer.get(layerId) ?? [];
    if (!allowed.includes(resolution)) {
      this.toolAllowedResolutionsByLayer.set(layerId, [...allowed, resolution]);
    }
  }

  private async instantiatePaintingTools(
    session: EditSession,
    config: HostSessionConfig,
  ): Promise<void> {
    // Build the layer-metadata map the compute + tools need (target layer for
    // the stamp, image layer for the mask threshold). Host-owned + mutable so
    // `ensureMaskReference` can add non-session reference layers later.
    const metadataByLayer = this.toolMetadataByLayer;
    metadataByLayer.clear();
    await Promise.all(
      config.layers.map(async (l) => {
        metadataByLayer.set(
          l.layerId,
          await this.layerMetadataSource.resolve(l.layerId),
        );
      }),
    );

    // Flag any layer whose data does not overlap the edit region (TM-360). The
    // entry modal already blocks this for a fresh open, so it only bites on a
    // restored/hand-edited ngState; we don't fail the restore, we just surface
    // it (nav summary warns, target picker hides the layer). Compared in nm —
    // the region grid and the layer grid can differ in scale and origin, so raw
    // voxel numbers are not comparable.
    const incompatible = new Set<LayerId>();
    for (const l of config.layers) {
      const meta = metadataByLayer.get(l.layerId);
      if (meta === undefined) continue;
      const { status } = checkLayerCompat(
        config.bboxVoxelCoords,
        config.regionSpace,
        meta,
      );
      if (status === "none") incompatible.add(l.layerId);
    }
    this.incompatibleLayers.value = incompatible;

    // Default the painting target to the first writable layer that actually
    // overlaps the region, so a restored session with a dead layer doesn't land
    // on a target every stroke would clip away. Fall back to any writable (then
    // any) layer when none overlap — the target picker is empty in that case
    // and the nav summary explains why.
    const writable = config.layers.filter((l) => l.writable);
    const targetLayer =
      writable.find((l) => !incompatible.has(l.layerId)) ??
      writable[0] ??
      config.layers[0];

    // Resolutions the session actually opened (and the host preloads/pins) per
    // layer. Threaded into the painting tools so a masked stroke can never read
    // an un-pinned scale of the image layer's datasource pyramid (TM-350).
    // Host-owned + mutable (superset grows via `ensureMaskReference`). Seed it
    // with the session's own layers. `_sessionResolutionsByLayer` stays a
    // session-only snapshot — the restore-repair path (TM-350) must not see
    // resolutions pinned later for an external reference layer.
    const allowedResolutionsByLayer = this.toolAllowedResolutionsByLayer;
    allowedResolutionsByLayer.clear();
    for (const l of config.layers) {
      allowedResolutionsByLayer.set(l.layerId, l.resolutions);
    }
    this._sessionResolutionsByLayer = new Map(
      config.layers.map((l) => [l.layerId, l.resolutions]),
    );

    // The user-facing "Size" is `radius * 2 + 1` (see brush panel). Default
    // size 5 paints a 13-voxel diamond — visible enough to confirm the brush
    // works, small enough not to overshoot a precision edit.
    const initialState: PaintingSharedState = {
      targetLayerId: targetLayer.layerId,
      targetResolution: targetLayer.resolutions[0],
      radius: 2,
      radiusCycle: BRUSH_SIZE_PRESETS.map(sizeToRadius),
      // The brush writes this segment id into voxels. Default to 1n so the
      // brush produces visible results immediately; the user can change it via
      // the brush panel.
      activeValue: 1n,
      eraseValue: 0n,
      // Default the mask to the first usable image (reference) layer so a fresh
      // session can mask straight away (TM-317). The user clears it with the
      // reference picker's × button. A reopened session overrides this default
      // via `applyRestoredTooling` (which always patches `mask`), so a
      // previously-cleared mask stays cleared on reload.
      mask: this.defaultBrushMask(config, metadataByLayer),
      spacingFraction: DEFAULT_SPACING_FRACTION,
      // Fill defaults to 2D per-section (the common case — fill the interior of
      // a shape on one slice); the user switches to a 3D flood across sections
      // from the fill panel (TM-269).
      fillMode: "2d",
      // Painting selects its segment so the stroke shows in 2D and 3D without
      // a double-click (TM-490); the user turns it off in the brush/fill panel.
      autoSelectPaintedSegment: true,
      // On: drawing around an object in one motion fills the inside, which is
      // what tracers expect; the brush panel switches it off.
      fillClosedPaths: true,
    };

    const compute = new PaintingCompute();
    // Cross-layer baseline reader → the chunk-source adapter. Mirrors the
    // library runtime's old `readChunkAt`.
    const readChunkAt: ReadChunkAt = (layerId, resolution, chunkId) =>
      this.chunkSource.readBaselineChunk(
        layerId,
        resolution,
        chunkId,
        ChunkIdFactory.toCoord(chunkId),
      );

    // One Edit lifecycle owner per session, shared by the tools (so they open
    // edits) and the binder's activations (so a tool switch rolls back any
    // in-flight stroke) — the single-live-edit invariant (TM-315).
    const editScope = new EditScope(session);
    this.editScope = editScope;
    this.paintingTools = new ConsumerPaintingTools({
      scope: editScope,
      compute,
      metadataByLayer,
      allowedResolutionsByLayer,
      readChunkAt,
      initialState,
      // From the policy the session was opened with (TM-373), so the fill
      // limit grows with the history budget.
      maxFillHistoryBytes: maxFillHistoryBytes(
        session.config.historyPolicy ?? DEFAULT_HISTORY_POLICY,
      ),
      // Drive the cursor-attached fill spinner (TM-269). `start`/`end` bracket
      // every fill (including canceled / failed); `update` fires per flush.
      fillProgress: {
        start: () => {
          this.fillProgressState.value = { kind: "running", voxelsWritten: 0 };
        },
        update: (voxelsWritten) => {
          this.fillProgressState.value = { kind: "running", voxelsWritten };
        },
        end: () => {
          this.fillProgressState.value = { kind: "idle" };
        },
      },
      // Surface a memory-bounded fill that stopped short (TM-269).
      notify: (message) => StatusMessage.showTemporaryMessage(message, 8000),
      selectSegment: (layerId, value) =>
        this.selectPaintedSegment(layerId, value),
    });

    // Registry + session-scoped binder own active-tool selection + the
    // per-tool activation lifecycle. The binder writes the host's stable
    // `activeToolId` watchable so cursor / hotkeys / UI subscriptions survive
    // across sessions.
    const registry = new ToolRegistry();
    for (const def of this.paintingTools.toolDefinitions()) {
      registry.register(def);
    }
    // Z-extrapolation (TM-326): a session-scoped tool + run controller that
    // shares the same edit scope, chunk reader, and metadata as painting. The
    // panel reads/drives it via `host.zExtrapolation`.
    const zExtrapolationTool = new ZExtrapolationTool({
      session,
      scope: editScope,
      backendClient: this.backendClient,
      readChunkAt,
      metadataByLayer,
      resolutionFor: (layerId) => allowedResolutionsByLayer.get(layerId)?.[0],
      globalVoxelSizeNm: () => this.globalVoxelSizeNm(),
      listedSegmentsFor: (maskLayerId) =>
        this.selectedSegmentsForLayer(maskLayerId),
      isSegmentVisible: (maskLayerId, id) =>
        this.isSegmentVisibleOnLayer(maskLayerId, id),
      isMergedSegment: (maskLayerId, id) =>
        this.isMergedSegmentOnLayer(maskLayerId, id),
      showSegments: (maskLayerId, ids) =>
        this.showSegmentsOnLayer(maskLayerId, ids),
      onListedSegmentsRemoved: (maskLayerId, onRemoved) =>
        this.onSelectedSegmentsRemoved(maskLayerId, onRemoved),
      getViewportPosition: () => this.viewer.position.value,
      setViewportPosition: (position) => {
        this.viewer.position.value = position;
      },
    });
    this.zExtrapolationTool = zExtrapolationTool;
    registry.register(zExtrapolationToolDefinition(zExtrapolationTool));
    this._toolRegistry = registry;
    const toolContext: EditToolContext = {
      session,
      metadataByLayer,
      readChunkAt,
      logger: this.logger,
      sessionLayers: session.config.layers,
    };
    this.toolBinder = new SessionToolBinder(
      this.viewer,
      registry,
      toolContext,
      this.activeToolId,
      editScope,
    );

    // Persist tool state into the `editSession` block on change (TM-315,
    // decision C). Debounced so a brush-size drag doesn't rewrite the URL per
    // tick. Disposed on session teardown.
    const persist = debounce(() => this.persistTooling(), 300);
    this.toolingSubscriptions.push(
      this.paintingTools.state.changed.add(() => persist()),
      this.activeToolId.changed.add(() => persist()),
      () => persist.cancel(),
    );

    // The registry is now populated — notify UI (e.g. the topbar tool buttons)
    // that rendered against an empty registry when `activeSession` was first set.
    this.toolingChanged.dispatch();
  }

  /** Rebuild the persisted tooling block from the live tool state (TM-315). */
  private persistTooling(): void {
    const painting = this.paintingTools?.state.getState();
    if (painting === undefined) return;
    const tooling = serializeTooling(this.activeToolId.value, painting);
    const intent = this.state.value.value;
    if (intent !== null) {
      this.state.value.value = { ...intent, tooling };
    }
    // Mirror into the cross-session preferences (TM-336) so the tool setup
    // survives session teardown and seeds the next fresh open.
    const prefs = this.editPreferences.value.value ?? {};
    this.editPreferences.value.value = { ...prefs, tooling };
  }

  /**
   * Apply persisted tool parameters after a session opens (TM-315): patch the
   * painting family config (validated against the session layers; stale
   * bindings dropped). Keybind overrides are not here: they are kept per
   * browser (`personal_keybinds.ts`). The persisted
   * `activeToolId` is deliberately ignored (TM-381) — every session entry,
   * fresh open or reload, lands in navigation mode via the caller's
   * `selectTool(undefined)`.
   *
   * `restoreTooling` is the per-session block from `editSession.tooling`,
   * present only when reloading an already-open session — it wins when set. For
   * a fresh open → close → open it is `undefined`, and we fall back to the
   * cross-session `editPreferences.tooling` (TM-336) to seed brush
   * defaults. Either way the painting patch is re-validated against the
   * session layers, so a stale binding is dropped back to the hardcoded
   * defaults.
   */
  private applyRestoredTooling(
    restoreTooling: ToolingPersistState | undefined,
  ): void {
    const session = this.activeSession.value;
    if (session === undefined) return;
    const tooling = restoreTooling ?? this.editPreferences.value.value?.tooling;
    if (tooling === undefined) return;
    if (this.paintingTools !== undefined && tooling.painting !== undefined) {
      // A stale persisted `mask.imageResolution` (e.g. a finer scale from the
      // image layer's datasource pyramid the session never pinned) is repaired
      // to a resident resolution instead of driving cold full-res EM reads
      // (TM-350). `_sessionResolutionsByLayer` holds the opened resolutions per
      // layer, captured in the awaited `instantiatePaintingTools`.
      const patch = paintingPatchFromPersist(
        tooling.painting,
        this._sessionResolutionsByLayer,
      );
      if (patch !== undefined) {
        this.paintingTools.state.patchState(patch);
      }
    }
  }

  private buildAdapters(): EditSessionAdapters {
    return {
      layerMetadata: this.layerMetadataSource,
      chunks: this.chunkSource,
      commit: this.commitTarget,
      save: this.saveTarget,
      lock: this.sessionLock,
      clock: this.clock,
      logger: this.logger,
      // Routes the library's apply-path timings into the paint profiler (no-op
      // unless profiling is enabled). See `paintProfilerMetrics`.
      metrics: paintProfilerMetrics,
      // Back overlay working buffers with SharedArrayBuffer so the brush worker
      // pool can read/write them zero-copy (TM-322 / TM-317 Phase B); falls back
      // to ArrayBuffer when not cross-origin isolated (the worker path then
      // stays off — see `PaintStrokePipeline.available`).
      chunkBufferAllocator: createChunkBufferAllocator(),
    };
  }

  private async attachPerLayer(
    session: EditSession,
    config: HostSessionConfig,
  ): Promise<void> {
    // Step 1: populate `_activeRegionByLayer` for EVERY layer in the
    // session config (writable AND locked). Both kinds participate in
    // bbox-scoped rendering — per
    // `docs/edit-session-integration/architecture/06-bbox-rendering.md`
    // § "Behaviorally important details", the dim alpha applies to all
    // layers in `EditSessionConfig.layers`. Without this, locked image
    // layers stay fully bright outside the bbox (bug seen in v1).
    for (const layer of config.layers) {
      this._activeRegionByLayer.set(
        layer.layerId,
        new WatchableValue<ActiveRegion | undefined>(
          await this.computeActiveRegion(
            layer.layerId,
            layer.resolutions[0],
            config,
          ),
        ),
      );
      this._allowedResolutionsByLayer.set(
        layer.layerId,
        new Set(layer.resolutions),
      );
    }
    // Step 2: attach per-layer paint machinery for WRITABLE layers only.
    for (const layer of config.layers) {
      if (!layer.writable) continue;
      const userLayer = this.findSegmentationUserLayer(layer.layerId);
      if (userLayer === undefined) {
        this.logger.warn(
          "session",
          `Layer ${layer.layerId} is not a writable segmentation layer; skipping render-layer attach`,
        );
        continue;
      }
      // Reuse the existing per-layer entry when a previous commit left
      // one behind — its `LocalPatchStore` + `PatchTextureCache` are the
      // user's in-memory commits and must stay visible/editable.
      let entry = this.perLayer.get(layer.layerId);
      if (entry === undefined) {
        // The patch textures only show through the base render layer.
        if (findBaseSegmentationRenderLayer(userLayer) === undefined) {
          this.logger.warn(
            "session",
            `Layer ${layer.layerId} has no SegmentationRenderLayer yet; skipping patch-overlay attach`,
          );
          continue;
        }
        const patchStore = new LocalPatchStore();
        const textureCache = new PatchTextureCache(patchStore);
        entry = {
          patchStore,
          textureCache,
          mirror: undefined,
        };
        this.perLayer.set(layer.layerId, entry);
        // Publish the texture cache as the layer's PatchedMaskProvider so
        // the base `SegmentationRenderLayer`'s `getUint64DataValue` starts
        // sampling patched values uniformly with baseline values. The base
        // shader recompiles to the editPatchOverlayActive variant on this
        // watchable's first non-undefined dispatch.
        this.getPatchOverlayWatchableForLayer(layer.layerId).value =
          textureCache;
      }
      entry.mirror = new PatchMirror(
        session,
        layer.layerId,
        entry.patchStore,
        this.logger,
        // The patched mask is `overlay !== baseline`, and the render falls back
        // to the datasource chunk where the mask is 0 — so PatchMirror MUST diff
        // against the datasource render base, NOT the edit baseline
        // (`readBaselineChunk`, which returns the saved/committed bytes). Diffing
        // against the saved bytes makes just-saved voxels drop out of the mask
        // and revert to the stale datasource value on screen (TM-352).
        (coord) =>
          this.chunkSource.readDatasourceBaseline(
            coord.layerId,
            coord.resolution,
            coord.chunkId,
            ChunkIdFactory.toCoord(coord.chunkId),
          ),
        // This session's own baseline, for `resyncAfterRefetch` only — see
        // `sessionEditBaselineReader` for why it is not `readBaselineChunk`.
        sessionEditBaselineReader({
          committed: (coord) =>
            this.commitTarget.getChunk(
              coord.layerId,
              coord.resolution,
              coord.chunkId,
            )?.bytes,
          saved: (coord) =>
            this.chunkSource.getSavedBytes(
              coord.layerId,
              coord.resolution,
              coord.chunkId,
            ),
          sessionOpen: (coord) =>
            session.overlay.baselineRefOf(coord)?.retain(),
        }),
        // The datasource render base of one box, for a bounded pass (TM-373):
        // a brush move reads its box, not the whole chunk.
        (coord, box) =>
          this.chunkSource.readDatasourceBaselineBox(
            coord.layerId,
            coord.resolution,
            coord.chunkId,
            ChunkIdFactory.toCoord(coord.chunkId),
            box,
          ),
      );
    }

    // Save backend: persistence routes through the default `HttpSaveBackend`
    // (auto-registered by `ensureDefaultSaveBackend()` once the backend endpoint
    // is available), which writes dirty chunks to `POST /painting/cutout` via the
    // shared `BackendClient`. The earlier calcada `/edit_write` HttpSource path
    // is retired, so no per-layer `HttpSource` resolution is needed.

    // Propagate the newly-set per-layer regions into any persistent
    // watchables that segmentation/image user layers subscribed to at their
    // construction time.
    this.refreshEditBboxWatchables();
    this.refreshAllowedResolutionsWatchables();

    // Keep the bbox-alpha render region in sync if the user relabels the
    // global "dimensions" while the session is open. The region is expressed
    // in display coordinates (a function of `voxelPhysicalScales`), so it must
    // be recomputed when those change — otherwise chunks visually disappear
    // (TM-298).
    this.activeSessionConfig = config;
    this.watchDisplayDimensions();
    this.paintedVolumeBinding.sync();
  }

  /**
   * Subscribe once to display-dimension changes; the handler outlives the
   * session it was made under (it is kept across commit → re-open).
   *
   * Its own method on purpose (TM-373): V8 gives every closure made in one
   * function a shared context, so a handler created inside `attachPerLayer`
   * kept that call's `session` — and with it every overlay copy and history
   * entry of the first session (1.5 GB on four 4096² chunks) — alive for as
   * long as the subscription.
   */
  private watchDisplayDimensions(): void {
    if (this.detachDisplayDimWatch !== undefined) return;
    this.detachDisplayDimWatch =
      this.viewer.displayDimensionRenderInfo.changed.add(() =>
        this.recomputeActiveRegions(),
      );
  }

  /**
   * Compute the per-layer active region in the viewer's DISPLAY coordinate
   * space (the same frame as `viewer.position.value`). The conversion is:
   *
   *   bbox_displayVoxel[i] =
   *     bboxVoxels[i] × regionVoxelSizeNm[i] × 1e-9 /
   *     voxelPhysicalScales[i]
   *
   * where `voxelPhysicalScales[i]` is the display dimension's voxel size in
   * meters (from `viewer.displayDimensionRenderInfo.value`), and the `1e-9`
   * converts the annotation's nm voxel size to meters.
   *
   * The shader compares this with `(uChunkToGlobal *
   * vec4(vChunkPosition + uTranslation, 1.0)).xyz`, which is the
   * fragment's position in the same display-coord frame. So the
   * comparison is resolution-independent — works regardless of which
   * scale (16 nm vs 32 nm vs ...) the viewer actually rendered.
   *
   * `layerId` and `layerResolution` are retained for API symmetry; the
   * current bbox is layer-agnostic in display coords.
   */

  private async computeActiveRegion(
    _layerId: LayerId,
    _layerResolution: ResolutionType,
    config: HostSessionConfig,
  ): Promise<ActiveRegion | undefined> {
    return this.computeActiveRegionSync(config);
  }

  /**
   * Synchronous core of `computeActiveRegion`. The region is layer-agnostic in
   * display coordinates, so a single value applies to every session layer. It
   * depends on `displayDimensionRenderInfo.voxelPhysicalScales`, which changes
   * when the user relabels the global "dimensions" — see
   * `recomputeActiveRegions`, which re-runs this on that signal.
   */
  private computeActiveRegionSync(
    config: HostSessionConfig,
  ): ActiveRegion | undefined {
    const renderInfo = this.viewer.displayDimensionRenderInfo.value;
    const scales = renderInfo.voxelPhysicalScales;
    const bboxVoxelSizeNm = regionVoxelSizeNm(config.regionSpace);
    const display = (axis: number, voxelCoord: number): number => {
      const scale = scales[axis];
      if (!Number.isFinite(scale) || scale === 0) {
        return voxelCoord;
      }
      // Form the ratio in rounded nm on both sides so matching region/display
      // resolutions yield exactly 1.0. Dividing rounded-nm by the raw-metres
      // scale leaves IEEE-754 noise (e.g. 45nm / 4.5000000000000006e-8 m =
      // 0.9999999999999999), which floors a 3000 boundary to 2999 and drops
      // teleport-to-center and the corner readout a whole voxel.
      const displayVoxelSizeNm = Math.round(scale * 1e9 * 1e6) / 1e6;
      if (displayVoxelSizeNm === 0) return voxelCoord;
      return (voxelCoord * bboxVoxelSizeNm[axis]) / displayVoxelSizeNm;
    };
    return {
      lo: [
        display(0, config.bboxVoxelCoords[0]),
        display(1, config.bboxVoxelCoords[1]),
        display(2, config.bboxVoxelCoords[2]),
      ],
      hi: [
        display(0, config.bboxVoxelCoords[3]),
        display(1, config.bboxVoxelCoords[4]),
        display(2, config.bboxVoxelCoords[5]),
      ],
    };
  }

  /**
   * Recompute every layer's bbox-alpha render region from the current
   * display-dimension scales and republish to the `editBboxLoHi` watchables.
   * Triggered whenever `displayDimensionRenderInfo` changes (e.g. the user
   * relabels the global resolution mid-session) so the dim region tracks the
   * new display frame instead of masking the wrong area (TM-298). Painting is
   * unaffected — it converts pointer/region through the live scale and stable
   * target voxels — so this only keeps rendering consistent.
   */
  private recomputeActiveRegions(): void {
    const config = this.activeSessionConfig;
    if (config === undefined) return;
    const region = this.computeActiveRegionSync(config);
    for (const watchable of this._activeRegionByLayer.values()) {
      watchable.value = region;
    }
    this.refreshEditBboxWatchables();
  }

  /**
   * Construct the shared `BrushCursorState` and anchor the brush-cursor
   * overlays to the layer painting currently targets — re-anchoring whenever
   * the user switches the paint target layer. Anchoring to the *target* layer
   * (rather than always the first writable one) keeps the cursor visible
   * whenever the painted layer is visible: hiding an unrelated writable layer
   * no longer makes the cursor disappear. The overlay's draw pass still rides
   * the target layer's render-layer list, so the cursor follows that layer's
   * visibility — which is what the user controls when they hide it.
   */
  private attachCursorOverlays(config: HostSessionConfig): void {
    this.cursorState = new BrushCursorState(this);
    // Cursor-attached spinner for the in-flight fill (TM-269). DOM overlay, no
    // layer anchoring — independent of the paint target re-host below.
    this.fillCursorProgress = new FillCursorProgress(this.fillProgressState);
    this.attachHoverHighlightSuppression();
    const firstWritable = config.layers.find((l) => l.writable);
    if (firstWritable === undefined) return;
    this.cursorOverlayFallbackLayerId = firstWritable.layerId;

    this.reattachCursorOverlaysToTarget();
    this.detachCursorTargetWatch = this.cursorState.targetLayerId.changed.add(
      () => this.reattachCursorOverlaysToTarget(),
    );

    // Region overlays are hosted independently of the paint target: re-host
    // on any visible session layer whenever layer visibility changes, so the
    // outline persists when the user hides individual layers.
    this.regionHostLayerIds = config.layers.map((l) => l.layerId);
    this.reanchorRegionOverlays();
    this.detachRegionVisibilityWatch =
      this.viewer.layerManager.layersChanged.add(() =>
        this.reanchorRegionOverlays(),
      );
  }

  /**
   * Suppress segment hover-highlight on every segmentation layer while a
   * painting tool (brush/eraser/fill) is active, restoring it for navigate.
   * `BrushCursorState.toolKind` is exactly the paint-like classification
   * (`undefined` for navigate / non-paint tools), so it is the single signal we
   * watch. A second watch on `layersChanged` re-applies the current suppression
   * to layers that appear mid-session.
   */
  private attachHoverHighlightSuppression(): void {
    const apply = () => this.applyHoverHighlightSuppression();
    this.detachHoverSuppressionToolWatch =
      this.cursorState?.toolKind.changed.add(apply);
    this.detachHoverSuppressionLayerWatch =
      this.viewer.layerManager.layersChanged.add(apply);
    apply();
  }

  private applyHoverHighlightSuppression(): void {
    const suppress = this.cursorState?.toolKind.value !== undefined;
    this.setHoverHighlightSuppressedOnAllSegmentationLayers(suppress);
  }

  /**
   * Duck-typed sweep over all managed layers: any layer whose display state
   * carries a `hoverHighlightSuppressed` watchable is a segmentation layer (see
   * `findSegmentationUserLayer` for why we avoid a hard `instanceof`).
   */
  private setHoverHighlightSuppressedOnAllSegmentationLayers(
    suppress: boolean,
  ): void {
    for (const managed of this.viewer.layerManager.managedLayers) {
      const displayState = (managed.layer as SegmentationUserLayer | null)
        ?.displayState;
      const flag = displayState?.hoverHighlightSuppressed;
      if (flag !== undefined && flag.value !== suppress) {
        flag.value = suppress;
      }
    }
  }

  /**
   * (Re)anchor the cursor overlays to the current paint-target layer, falling
   * back to the first writable layer when no target resolves yet. Render-layer
   * detach disposes the overlay instance (see `removeRenderLayer`), so each
   * re-anchor creates fresh overlays bound to the shared `cursorState`.
   */
  private reattachCursorOverlaysToTarget(): void {
    const cursorState = this.cursorState;
    if (cursorState === undefined) return;

    const targetLayerId = cursorState.targetLayerId.value;
    let resolvedLayerId = targetLayerId;
    let userLayer =
      targetLayerId !== undefined
        ? this.findSegmentationUserLayer(targetLayerId)
        : undefined;
    if (
      userLayer === undefined &&
      this.cursorOverlayFallbackLayerId !== undefined
    ) {
      resolvedLayerId = this.cursorOverlayFallbackLayerId;
      userLayer = this.findSegmentationUserLayer(resolvedLayerId);
    }
    if (userLayer === undefined || resolvedLayerId === undefined) return;
    if (
      this.attachedCursorLayerId === resolvedLayerId &&
      this.sliceOverlay !== undefined
    ) {
      return; // Already anchored here.
    }

    this.detachCursorOverlayRenderLayers();
    this.sliceOverlay = new BrushCursorSliceOverlay(
      this.viewer.display.gl,
      cursorState,
    );
    this.detachSliceOverlay = userLayer.addRenderLayer(this.sliceOverlay);
    this.perspectiveOverlay = new BrushCursorPerspectiveOverlay(
      this.viewer.display.gl,
      cursorState,
    );
    this.detachPerspectiveOverlay = userLayer.addRenderLayer(
      this.perspectiveOverlay,
    );
    this.attachedCursorLayerId = resolvedLayerId;
  }

  /**
   * (Re)host the region overlays on a currently-visible session layer. The
   * outline must persist while the session is active regardless of which layers
   * the user hides, but neuroglancer only draws a render layer while its host
   * layer is visible (`LayerManager.readyRenderLayers`). So we host on whatever
   * session layer is visible — preferring the current host to avoid churn — and
   * draw nothing only when every session layer is hidden.
   *
   * TODO(Option D): replace with a panel-level session overlay that does not
   * depend on any layer's visibility.
   */
  private reanchorRegionOverlays(): void {
    // Attaching/detaching render layers below dispatches `layersChanged`, which
    // re-enters this method; ignore those nested calls.
    if (this.reanchoringRegionOverlays) return;
    this.reanchoringRegionOverlays = true;
    try {
      this.reanchorRegionOverlaysImpl();
    } finally {
      this.reanchoringRegionOverlays = false;
    }
  }

  private reanchorRegionOverlaysImpl(): void {
    if (this.regionHostLayerIds.length === 0) {
      this.detachRegionOverlayRenderLayers();
      return;
    }
    const layerManager = this.viewer.layerManager;
    const visibleManaged = (layerId: LayerId) => {
      const managed = layerManager.getLayerByName(layerId);
      if (managed === undefined || !managed.visible || managed.layer === null) {
        return undefined;
      }
      return managed;
    };

    // Keep the current host if it is still visible; otherwise take the first
    // visible session layer (the image layer counts — it is rarely hidden).
    let host =
      this.attachedRegionLayerId !== undefined
        ? visibleManaged(this.attachedRegionLayerId)
        : undefined;
    let hostId = host !== undefined ? this.attachedRegionLayerId : undefined;
    if (host === undefined) {
      for (const layerId of this.regionHostLayerIds) {
        const managed = visibleManaged(layerId);
        if (managed !== undefined) {
          host = managed;
          hostId = layerId;
          break;
        }
      }
    }
    if (host === undefined || hostId === undefined) {
      this.detachRegionOverlayRenderLayers();
      return;
    }
    if (
      this.attachedRegionLayerId === hostId &&
      this.regionSliceOverlay !== undefined
    ) {
      return; // Already hosted on a still-visible layer.
    }

    this.detachRegionOverlayRenderLayers();
    // `visibleManaged` guarantees `host.layer` is non-null.
    const userLayer = host.layer!;
    const regionWatchable = this.getActiveRegionWatchableForLayer(hostId);
    this.regionSliceOverlay = new EditRegionSliceOverlay(
      this.viewer.display.gl,
      regionWatchable,
    );
    this.detachRegionSliceOverlay = userLayer.addRenderLayer(
      this.regionSliceOverlay,
    );
    this.regionPerspectiveOverlay = new EditRegionPerspectiveOverlay(
      this.viewer.display.gl,
      regionWatchable,
    );
    this.detachRegionPerspectiveOverlay = userLayer.addRenderLayer(
      this.regionPerspectiveOverlay,
    );
    this.attachedRegionLayerId = hostId;
  }

  /** Detach (and thereby dispose) the current region render-layer instances. */
  private detachRegionOverlayRenderLayers(): void {
    if (this.detachRegionPerspectiveOverlay !== undefined) {
      try {
        this.detachRegionPerspectiveOverlay();
      } catch {
        // ignore
      }
      this.detachRegionPerspectiveOverlay = undefined;
    }
    this.regionPerspectiveOverlay = undefined;
    if (this.detachRegionSliceOverlay !== undefined) {
      try {
        this.detachRegionSliceOverlay();
      } catch {
        // ignore
      }
      this.detachRegionSliceOverlay = undefined;
    }
    this.regionSliceOverlay = undefined;
    this.attachedRegionLayerId = undefined;
  }

  /**
   * Detach (and thereby dispose) the current cursor render-layer instances.
   */
  private detachCursorOverlayRenderLayers(): void {
    if (this.detachPerspectiveOverlay !== undefined) {
      try {
        this.detachPerspectiveOverlay();
      } catch {
        // ignore
      }
      this.detachPerspectiveOverlay = undefined;
    }
    this.perspectiveOverlay = undefined;
    if (this.detachSliceOverlay !== undefined) {
      try {
        this.detachSliceOverlay();
      } catch {
        // ignore
      }
      this.detachSliceOverlay = undefined;
    }
    this.sliceOverlay = undefined;
    this.attachedCursorLayerId = undefined;
  }

  private teardownHotkeyBinder(): void {
    if (this.hotkeyBinder !== undefined) {
      try {
        this.hotkeyBinder.dispose();
      } catch {
        // ignore
      }
      this.hotkeyBinder = undefined;
    }
  }

  private teardownCursorOverlays(): void {
    if (this.detachCursorTargetWatch !== undefined) {
      try {
        this.detachCursorTargetWatch();
      } catch {
        // ignore
      }
      this.detachCursorTargetWatch = undefined;
    }
    if (this.detachRegionVisibilityWatch !== undefined) {
      try {
        this.detachRegionVisibilityWatch();
      } catch {
        // ignore
      }
      this.detachRegionVisibilityWatch = undefined;
    }
    this.regionHostLayerIds = [];
    this.detachRegionOverlayRenderLayers();
    // Stop watching for tool/layer changes and lift suppression so navigate
    // (and the next session) sees the user's hover-highlight preference again.
    if (this.detachHoverSuppressionToolWatch !== undefined) {
      try {
        this.detachHoverSuppressionToolWatch();
      } catch {
        // ignore
      }
      this.detachHoverSuppressionToolWatch = undefined;
    }
    if (this.detachHoverSuppressionLayerWatch !== undefined) {
      try {
        this.detachHoverSuppressionLayerWatch();
      } catch {
        // ignore
      }
      this.detachHoverSuppressionLayerWatch = undefined;
    }
    this.setHoverHighlightSuppressedOnAllSegmentationLayers(false);
    // Detaching each render layer disposes it (see `removeRenderLayer`); this
    // also clears `attachedCursorLayerId`.
    this.detachCursorOverlayRenderLayers();
    this.cursorOverlayFallbackLayerId = undefined;
    if (this.fillCursorProgress !== undefined) {
      try {
        this.fillCursorProgress.dispose();
      } catch {
        // ignore
      }
      this.fillCursorProgress = undefined;
    }
    this.fillProgressState.value = { kind: "idle" };
    if (this.cursorState !== undefined) {
      try {
        this.cursorState.dispose();
      } catch {
        // ignore
      }
      this.cursorState = undefined;
    }
  }

  /**
   * The mask layer's selected segment IDs — the segments the z-extrapolation
   * panel lists (TM-326; the tool tracks or untracks each, TM-518). Reuses the
   * segmentation layer's own selection, so the user manages the list with the
   * normal NG controls (and viewport double-click, which z-extrapolation is
   * exempted from suppressing).
   */
  private selectedSegmentsForLayer(maskLayerId: LayerId): readonly bigint[] {
    const layer = this.findSegmentationUserLayer(maskLayerId);
    const selected =
      layer?.displayState.segmentationGroupState.value.selectedSegments;
    return selected === undefined ? [] : [...selected];
  }

  /** Whether a selected segment is shown in the viewer (its NG checkbox is on). */
  private isSegmentVisibleOnLayer(maskLayerId: LayerId, id: bigint): boolean {
    const layer = this.findSegmentationUserLayer(maskLayerId);
    const visible =
      layer?.displayState.segmentationGroupState.value.visibleSegments;
    return visible?.has(id) ?? false;
  }

  /**
   * Whether a segment is merged with others through the layer's equivalences
   * (TM-518). Z-extrapolation matches raw mask voxels, so it cannot track one.
   */
  private isMergedSegmentOnLayer(maskLayerId: LayerId, id: bigint): boolean {
    const group =
      this.findSegmentationUserLayer(maskLayerId)?.displayState
        .segmentationGroupState.value;
    if (group === undefined) return false;
    let memberCount = 0;
    for (const _member of getSegmentEquivalences(group).setElements(id)) {
      if (++memberCount > 1) return true;
    }
    return false;
  }

  /**
   * Select and show segments, the way a double-click does — z-extrapolation
   * auto-detect (TM-326). Showing them (TM-518) puts them on screen, so the
   * panel's swatches match what the user sees; NG adds a shown segment to the
   * selection itself.
   */
  private showSegmentsOnLayer(
    maskLayerId: LayerId,
    ids: readonly bigint[],
  ): void {
    const group =
      this.findSegmentationUserLayer(maskLayerId)?.displayState
        .segmentationGroupState.value;
    if (group === undefined) return;
    for (const id of ids) group.visibleSegments.add(id);
  }

  /**
   * Call `onRemoved` with the segments that leave the mask layer's selection
   * (`"all"` when it is cleared). Returns the unsubscribe (TM-518).
   */
  private onSelectedSegmentsRemoved(
    maskLayerId: LayerId,
    onRemoved: (ids: readonly bigint[] | "all") => void,
  ): () => void {
    const selected =
      this.findSegmentationUserLayer(maskLayerId)?.displayState
        .segmentationGroupState.value.selectedSegments;
    if (selected === undefined) return () => {};
    return selected.changed.add((ids, add) => {
      if (add) return;
      if (ids === null) onRemoved("all");
      else onRemoved(Array.isArray(ids) ? ids : [ids]);
    });
  }

  /**
   * Mount NG's own segment-list row for segment `id` of a layer into `parent`
   * — the widget the layer's segment list shows, so its colour, hover and
   * controls match the viewer (TM-518). Returns the unmount, or `undefined`
   * while the layer is not resolved.
   */
  mountSegmentListWidget(
    layerId: LayerId,
    parent: HTMLElement,
    id: bigint,
  ): (() => void) | undefined {
    const displayState = this.findSegmentationUserLayer(layerId)?.displayState;
    return displayState === undefined
      ? undefined
      : mountSegmentListWidget(displayState, parent, id);
  }

  /**
   * Call `callback` whenever which of a layer's segments a panel lists may
   * have changed, or what it says about them: the selection, which are shown,
   * and which are merged. Follows the layer through removal and re-creation,
   * and a swap of its segment group. Returns the unsubscribe (TM-518).
   */
  onSegmentDisplayChanged(layerId: LayerId, callback: () => void): () => void {
    let unsubscribeLayer: () => void = () => {};
    const subscribeLayer = () => {
      unsubscribeLayer();
      const displayState =
        this.findSegmentationUserLayer(layerId)?.displayState;
      if (displayState === undefined) {
        unsubscribeLayer = () => {};
        return;
      }
      let unsubscribeGroup: () => void = () => {};
      const subscribeGroup = () => {
        unsubscribeGroup();
        const group = displayState.segmentationGroupState.value;
        const unsubscribers = [
          group.selectedSegments.changed.add(callback),
          group.visibleSegments.changed.add(callback),
          group.segmentEquivalences.changed.add(callback),
          group.temporarySegmentEquivalences.changed.add(callback),
          group.useTemporarySegmentEquivalences.changed.add(callback),
        ];
        unsubscribeGroup = () => {
          for (const unsubscribe of unsubscribers) unsubscribe();
        };
      };
      subscribeGroup();
      const unsubscribeSwap = displayState.segmentationGroupState.changed.add(
        () => {
          subscribeGroup();
          callback();
        },
      );
      unsubscribeLayer = () => {
        unsubscribeSwap();
        unsubscribeGroup();
      };
    };
    subscribeLayer();
    const unsubscribeLayers = this.viewer.layerManager.layersChanged.add(() => {
      subscribeLayer();
      callback();
    });
    return () => {
      unsubscribeLayers();
      unsubscribeLayer();
    };
  }

  /**
   * The colour neuroglancer draws segment `value` in on `layerId`, as a CSS
   * colour, with the text colour that reads on it (WCAG luminance, as
   * neuroglancer's own colour widgets pick it), or `undefined` when the layer
   * is gone. Uses the same function as
   * the segment list and the slices (`getBaseObjectColor`), on the segment's
   * representative, so merges, the colour seed and user-set colours all show.
   * One hash per call: cheap enough for every key press.
   */
  segmentColorFor(
    layerId: LayerId,
    value: number | bigint,
  ): SegmentColor | undefined {
    const layer = this.findSegmentationUserLayer(layerId);
    if (layer === undefined) return undefined;
    const { displayState } = layer;
    const representative =
      displayState.segmentationGroupState.value.segmentEquivalences.get(
        BigInt(value),
      );
    const color = vec4.create();
    getBaseObjectColor(displayState, representative, color);
    return {
      background: serializeColor(color),
      text: useWhiteBackground(color) ? "white" : "black",
    };
  }

  /**
   * Select a painted segment on its layer, the way a double-click does: its
   * representative joins the visible segments (and so the selected list).
   */
  private selectPaintedSegment(layerId: LayerId, value: number | bigint): void {
    const layer = this.findSegmentationUserLayer(layerId);
    if (layer === undefined) return;
    const { visibleSegments, segmentEquivalences } =
      layer.displayState.segmentationGroupState.value;
    visibleSegments.add(segmentEquivalences.get(BigInt(value)));
  }

  /** The host as the painted-volume binding sees it (TM-490). */
  private paintedVolumePort(): PaintedVolumeHostPort {
    const layerManager = () => this.viewer.layerManager;
    return {
      get layersChanged() {
        return layerManager().layersChanged;
      },
      sessionLayerIds: () => this.paintedVolumeSessionLayerIds(),
      findUserLayer: (layerId) => this.findSegmentationUserLayer(layerId),
      createPreview: (layerId) => {
        const inputs = this.paintedVolumeInputsFor(layerId);
        if (inputs === undefined) return undefined;
        if (!this.gpuLossGuard().previewAllowed()) return undefined;
        return createSessionPaintedVolumePreview(inputs);
      },
    };
  }

  private gpuLossGuard(): PaintedVolumeGpuLossGuard {
    this.paintedVolumeGpuLossGuard ??= this.registerDisposer(
      new PaintedVolumeGpuLossGuard({
        canvas: this.viewer.display.gl.canvas,
        storage: reachableSessionStorage(),
        logger: this.logger,
        previewExists: () => this.paintedVolumeBinding.hasPreviews(),
      }),
    );
    return this.paintedVolumeGpuLossGuard;
  }

  /** Writable layers with a live mirror, i.e. painted in the open session. */
  private paintedVolumeSessionLayerIds(): LayerId[] {
    return [...this.perLayer]
      .filter(([, entry]) => entry.mirror !== undefined)
      .map(([layerId]) => layerId);
  }

  /**
   * Everything a preview of `layerId` needs, or `undefined` until the session,
   * its frozen region and the brush cursor all exist.
   */
  private paintedVolumeInputsFor(
    layerId: LayerId,
  ): PaintedVolumeSessionInputs | undefined {
    const session = this.activeSession.value;
    const regions = this.sessionRegions;
    const entry = this.perLayer.get(layerId);
    const cursor = this.cursorState;
    // `R_preview`: the brush's default resolution (plan §3.10).
    const resolution = this._sessionResolutionsByLayer.get(layerId)?.[0];
    const userLayer = this.findSegmentationUserLayer(layerId);
    if (
      session === undefined ||
      regions === undefined ||
      entry?.mirror === undefined ||
      cursor === undefined ||
      resolution === undefined ||
      userLayer === undefined
    ) {
      return undefined;
    }
    const metadata = session.baseline.perLayer.get(layerId)?.metadata;
    const regionBounds = regions.boundsFor(layerId, resolution);
    if (metadata === undefined || regionBounds === undefined) return undefined;
    return {
      gl: this.viewer.display.gl,
      logger: this.logger,
      frameTimings: this.viewer.display,
      gpuMemoryLimitBytes:
        this.viewer.chunkManager.chunkQueueManager.capacities.gpuMemory
          .sizeLimit.value,
      lockedRegions: this.paintedVolumeLockedRegions(session, regions),
      resolution,
      regionBounds,
      metadata,
      store: entry.patchStore,
      displayState: userLayer.displayState,
      displayInfo: this.viewer.displayDimensionRenderInfo,
      readBaseline: async (chunkId, signal) => {
        const buffer = await this.chunkSource.readDatasourceBaseline(
          layerId,
          resolution,
          chunkId,
          ChunkIdFactory.toCoord(chunkId),
          signal,
        );
        // Segmentation is integer-typed: the float view never reaches here.
        return buffer.asView() as BaselineVoxelView;
      },
      cursor,
    };
  }

  /** Every locked `(layer, resolution)` region, for the preview's GPU budget. */
  private paintedVolumeLockedRegions(
    session: EditSession,
    regions: SessionRegionSnapshot,
  ): LockedLayerRegion[] {
    const locked: LockedLayerRegion[] = [];
    for (const [layerId, resolutions] of this._sessionResolutionsByLayer) {
      const metadata = session.baseline.perLayer.get(layerId)?.metadata;
      if (metadata === undefined) continue;
      for (const resolution of resolutions) {
        const bounds = regions.boundsFor(layerId, resolution);
        if (bounds !== undefined) locked.push({ metadata, resolution, bounds });
      }
    }
    return locked;
  }

  private findSegmentationUserLayer(
    layerId: LayerId,
  ): SegmentationUserLayer | undefined {
    const managed = this.viewer.layerManager.getLayerByName(layerId);
    if (managed === undefined) return undefined;
    const user = managed.layer;
    if (user === null) return undefined;
    // Avoid hard dependency on `instanceof SegmentationUserLayer`: the host
    // can attach to any layer whose render layers include a
    // `SegmentationRenderLayer`. Phase-3 modal will already have validated
    // the layer is a segmentation layer.
    return user as SegmentationUserLayer;
  }

  private bindSessionEvents(session: EditSession): void {
    // The library does not emit a discrete "phase-changed" event in this
    // public surface; we instead listen for fatal session errors, which
    // signal an externally-driven termination. Recoverable errors keep the
    // session ACTIVE.
    this.unsubscribePhaseChanged = session.on("error", (err) => {
      if (err.kind === "fatal") {
        StatusMessage.showTemporaryMessage(
          `Edit session terminated: ${err.message}`,
          8000,
        );
        this.finalizeTeardown();
      }
    });
  }

  private writeIntentToState(config: HostSessionConfig): void {
    const intent: EditSessionIntent = {
      layers: config.layers.map((l) => ({
        layerId: l.layerId,
        resolutions: [...l.resolutions],
        writable: l.writable,
      })),
      region: {
        lo: [
          config.bboxVoxelCoords[0],
          config.bboxVoxelCoords[1],
          config.bboxVoxelCoords[2],
        ],
        hi: [
          config.bboxVoxelCoords[3],
          config.bboxVoxelCoords[4],
          config.bboxVoxelCoords[5],
        ],
        // Serialize the single region frame with the official encoder — same
        // `CoordinateSpace` JSON as the rest of ngState (TM-299).
        dimensions: coordinateSpaceToJson(config.regionSpace),
      },
    };
    this.state.value.value = intent;
  }

  /**
   * Persist the session's per-layer resolution selection into the cross-session
   * `editPreferences` block (TM-336), keyed by `layerId`. The entry modal reads
   * this to autofill the resolution picker on the next open; the value is
   * re-validated against fresh metadata there, so a now-stale resolution is
   * silently dropped.
   */
  private rememberResolutions(config: HostSessionConfig): void {
    const resolutions: { [layerId: string]: readonly ResolutionType[] } = {};
    for (const l of config.layers) {
      resolutions[l.layerId] = [...l.resolutions];
    }
    const prev = this.editPreferences.value.value ?? {};
    this.editPreferences.value.value = { ...prev, resolutions };
  }

  /**
   * Turn automatic conflict reconciling on or off, persisting it into the
   * cross-session `editPreferences` block so it rides along in a shared link.
   *
   * Public because the topbar toggle is the only way a tracer can reach it —
   * unlike `tooling`, there is no live state object behind this to mirror, so
   * it is written on the spot rather than through the debounced persist.
   */
  setAutomerge(enabled: boolean): void {
    const prev = this.editPreferences.value.value ?? {};
    this.editPreferences.value.value = { ...prev, automerge: enabled };
  }

  /**
   * The session's 3D previews folded into one status (fill progress, or why
   * one cannot show); read by the e2e and perf suites.
   */
  get paintedVolumePreviewSummary(): WatchableValueInterface<PaintedVolumePreviewSummary> {
    return this.paintedVolumeBinding.summary;
  }

  private handleOpenFailure(err: unknown): void {
    if (err instanceof InvalidSessionConfigError) {
      StatusMessage.showTemporaryMessage(
        `Invalid edit-session config: ${err.message}`,
        6000,
      );
      return;
    }
    if (err instanceof SessionPhaseViolationError) {
      StatusMessage.showTemporaryMessage(
        `Edit-session phase violation: ${err.message}`,
        6000,
      );
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    this.logger.error("session", message);
  }

  /**
   * On session exit, reconcile our client-side saved state with the backend
   * (TM-352). The saved baseline is a WITHIN-SESSION checkpoint — the snapshot
   * the user pressed "Save" on, verified against the backend at save time. Once
   * the session ends it must not outlive the session: keeping it would let a
   * stale snapshot shadow the backend on re-entry (the edit/paint baseline path
   * reads it before the datasource), reverting the visible canvas and risking a
   * silent overwrite of a concurrent external edit. So on exit we:
   *   1. evict every confirmed-saved chunk from the datasource render cache, so
   *      the render path (which reads `source.chunks` and never the saved
   *      baseline) refetches the saved+verified bytes fresh — replicating what a
   *      page reload does, scoped to just these chunks; and
   *   2. drop the saved-baseline snapshot, so the edit path also reconciles with
   *      the backend on re-entry.
   * Committed-but-unsaved chunks (held in `commitTarget`, NOT on the backend)
   * are EXCLUDED from eviction so their in-memory work is not refetched away.
   */
  private reconcileSavedChunksWithBackend(): void {
    const toInvalidate: SavedChunk[] = [];
    for (const c of this.verifiedSavedChunks.values()) {
      const committed = this.commitTarget.getChunk(
        c.layerId,
        c.resolution,
        c.chunkId,
      );
      if (committed !== undefined) continue; // in-memory commit — keep it
      toInvalidate.push(c);
    }
    this.verifiedSavedChunks.clear();
    if (toInvalidate.length > 0) {
      this.chunkSource.invalidateDatasourceChunks(toInvalidate);
    }
    this.chunkSource.clearSavedBaseline();
  }

  /**
   * Full teardown. Used by `discardActive` and the disposed path:
   *   - tools (pointer bridge, hotkey binder, cursor),
   *   - per-layer rendering (LocalPatchStore, PatchedSegmentationRenderLayer,
   *     PatchMirror),
   *   - session lock + state.
   */
  private finalizeTeardown(): void {
    this.tearDownSessionTools();
    this.teardownPerLayer();
    this.reconcileSavedChunksWithBackend();
    this.tearDownSessionState();
  }

  /**
   * Partial teardown for `commitActive` and `discardActive`. The library's
   * commit pipeline has already stashed the dirty chunks in
   * `NgCommitTarget` (the host-side in-memory committed buffer). We need
   * the painted result to stay VISIBLE on the canvas — it's the user's
   * client-side persistence — so keep the per-layer `LocalPatchStore` +
   * `PatchedSegmentationRenderLayer` alive. Everything else (session
   * tools, library lock, sidebar state, the per-layer active region) is
   * torn down so the editing UI exits cleanly and the bbox-clip shader
   * path deactivates on every render layer.
   *
   * Clearing `_activeRegionByLayer` is what flips `editBboxLoHi` back to
   * `undefined` on the per-layer watchables, which turns OFF the
   * `editBboxActive` shader gate. Without this, render layers stay stuck
   * in "clip outside the last-known bbox" mode even after the session
   * ends — which means the canvas continues to discard everything outside
   * the prior bbox.
   *
   * The `PatchMirror` instances are disposed (their backing session is
   * gone, no more `DirtyTracker` events will arrive) but the patch bytes
   * already mirrored into the GPU stores stay put.
   *
   * URL state is cleared because in-memory commits do not survive a
   * reload — they're per-client. A reload should start with a clean slate.
   */
  private commitTeardown(): void {
    this.tearDownSessionTools();
    // The 3D preview lives as long as the mirror: the next open builds a new
    // one for its own region (TM-490, Q16).
    this.paintedVolumeBinding.releaseAll();
    for (const entry of this.perLayer.values()) {
      if (entry.mirror !== undefined) {
        try {
          entry.mirror.dispose();
        } catch {
          // ignore
        }
        entry.mirror = undefined;
      }
    }
    this._activeRegionByLayer.clear();
    this._allowedResolutionsByLayer.clear();
    this._sessionResolutionsByLayer = new Map();
    this.toolMetadataByLayer.clear();
    this.toolAllowedResolutionsByLayer.clear();
    this.refreshEditBboxWatchables();
    this.refreshAllowedResolutionsWatchables();
    this.reconcileSavedChunksWithBackend();
    this.tearDownSessionState();
  }

  private tearDownSessionTools(): void {
    if (this.pointerEventBridge !== undefined) {
      try {
        this.pointerEventBridge.dispose();
      } catch {
        // ignore
      }
      this.pointerEventBridge = undefined;
    }
    // Stop persisting tool state, then dispose the binder (deactivates the
    // active tool → rolls back any in-flight stroke and clears `activeToolId`)
    // and release the consumer painting tools (TM-315) before the session is
    // cleared.
    for (const dispose of this.toolingSubscriptions) {
      try {
        dispose();
      } catch {
        // best-effort
      }
    }
    this.toolingSubscriptions = [];
    if (this.toolBinder !== undefined) {
      try {
        this.toolBinder.dispose();
      } catch {
        // ignore
      }
      this.toolBinder = undefined;
    }
    this._toolRegistry = undefined;
    this.paintingTools = undefined;
    this.editScope = undefined;
    this.zExtrapolationTool?.dispose();
    this.zExtrapolationTool = undefined;
    this.teardownHotkeyBinder();
    this.teardownCursorOverlays();
    // The registry is gone — let any live UI drop the tool buttons.
    this.toolingChanged.dispatch();
  }

  private tearDownSessionState(): void {
    this.sessionLock.clearActiveSession();
    if (this.sessionLockHandle !== undefined) {
      try {
        this.sessionLockHandle.release();
      } catch {
        // ignore
      }
      this.sessionLockHandle = undefined;
    }
    if (this.unsubscribePhaseChanged !== undefined) {
      try {
        this.unsubscribePhaseChanged();
      } catch {
        // ignore
      }
      this.unsubscribePhaseChanged = undefined;
    }
    this.state.value.value = null;
    this.activeSession.value = undefined;
    if (this.incompatibleLayers.value.size > 0) {
      this.incompatibleLayers.value = new Set();
    }
    for (const loc of this.allToolPanelLocations()) {
      loc.visible = false;
    }
    if (this.saveAbortController !== undefined) {
      try {
        this.saveAbortController.abort();
      } catch {
        // ignore
      }
      this.saveAbortController = undefined;
    }
    // Reset per-session save state so it never leaks into the next session: an
    // unconfirmed save the user discarded on exit must not keep
    // `hasUnconfirmedSaves()` true (which would wrongly arm the exit warning /
    // beforeunload on re-entry) or leave `saveProgress` stuck on `failed`
    // (TM-352). The patches/datasource for those chunks are handled by
    // `discardActive` / `reconcileSavedChunksWithBackend`.
    this.unconfirmedChunks.clear();
    this.saveProgress.value = { kind: "idle" };
  }

  private teardownPerLayer(): void {
    // Withdraw every texture cache from its editPatchOverlay watchable
    // BEFORE disposing the cache. Otherwise the base segmentation shader
    // could try to bind from a freed texture handle on the next redraw.
    // Recompiling the shader back to the no-hook variant happens on the
    // next render naturally because `editPatchOverlayActive` derives
    // from `editPatchOverlay.value !== undefined`.
    for (const watchable of this.patchOverlayByLayer.values()) {
      watchable.value = undefined;
    }
    this.paintedVolumeBinding.releaseAll();
    for (const entry of this.perLayer.values()) {
      if (entry.mirror !== undefined) {
        try {
          entry.mirror.dispose();
        } catch {
          // ignore
        }
      }
      try {
        entry.textureCache.dispose();
      } catch {
        // ignore
      }
      try {
        entry.patchStore.dispose();
      } catch {
        // ignore
      }
    }
    this.perLayer.clear();
    this._activeRegionByLayer.clear();
    this._allowedResolutionsByLayer.clear();
    this._sessionResolutionsByLayer = new Map();
    this.toolMetadataByLayer.clear();
    this.toolAllowedResolutionsByLayer.clear();
    // Stop tracking global-dimension changes — the session is ending.
    if (this.detachDisplayDimWatch !== undefined) {
      try {
        this.detachDisplayDimWatch();
      } catch {
        // ignore
      }
      this.detachDisplayDimWatch = undefined;
    }
    this.activeSessionConfig = undefined;
    // Flip subscribers from `defined` to `undefined`; this triggers the
    // bbox-dim shader path to recompile back to the no-session variant on
    // the next render and re-enables full resolution range on slice views.
    this.refreshEditBboxWatchables();
    this.refreshAllowedResolutionsWatchables();
  }

  private failRestore(message: string): void {
    StatusMessage.showTemporaryMessage(message, 8000);
    this.state.value.value = null;
  }
}

/** Layers that show past or `|versioned:` data cannot be edited or saved to. */
class PastDataError extends Error {
  constructor(refused: string, layerIds: readonly string[]) {
    super(
      `${refused}: ${layerIds.join(", ")} may show past data. Clear the layer's time and remove "|versioned:" from its URL.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Free-function helpers
// ---------------------------------------------------------------------------

function findBaseSegmentationRenderLayer(
  user: SegmentationUserLayer,
): SegmentationRenderLayer | undefined {
  for (const rl of user.renderLayers) {
    if (rl instanceof SegmentationRenderLayer) return rl;
  }
  return undefined;
}

/**
 * Widen a narrower typed-array voxel buffer into a `BigUint64Array` with
 * one BigUint64 per voxel (matching `LocalPatchStore`'s storage format).
 * Mirrors the conversion logic in `PatchMirror.toBigUint64Array` so that
 * discard-rollback writes are byte-compatible with live mirror writes.
 */
function computeOverallOutcome(
  outcomes: readonly SaveLayerOutcome[],
): SaveResult["overall"] {
  if (outcomes.length === 0) return "all-succeeded";
  let anySucceeded = false;
  let anyFailed = false;
  for (const o of outcomes) {
    if (o.status === "succeeded") anySucceeded = true;
    else anyFailed = true;
  }
  if (anySucceeded && !anyFailed) return "all-succeeded";
  if (anyFailed && !anySucceeded) return "all-failed";
  return "partial";
}

function widenToBigUint64(view: ArrayBufferView): BigUint64Array {
  const len = (view as unknown as { length: number }).length;
  const out = new BigUint64Array(len);
  if (
    view instanceof Uint8Array ||
    view instanceof Uint16Array ||
    view instanceof Uint32Array
  ) {
    for (let i = 0; i < len; ++i) out[i] = BigInt(view[i]);
    return out;
  }
  if (
    view instanceof Int8Array ||
    view instanceof Int16Array ||
    view instanceof Int32Array
  ) {
    for (let i = 0; i < len; ++i) out[i] = BigInt(view[i] >>> 0);
    return out;
  }
  // Unknown / unsupported types fall through as all-zero — safer than
  // misreading bytes.
  return out;
}
