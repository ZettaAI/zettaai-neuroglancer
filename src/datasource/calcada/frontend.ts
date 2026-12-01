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

import "#src/datasource/calcada/calcada.css";
import "#src/ui/segment_list.css";

import { debounce } from "lodash-es";

import {
  AnnotationDisplayState,
  AnnotationLayerState,
} from "#src/annotation/annotation_layer_state.js";
import type { MultiscaleAnnotationSource } from "#src/annotation/frontend_source.js";
import {
  type Annotation,
  type AnnotationPropertySpec,
  type AnnotationReference,
  type AnnotationSource,
  AnnotationType,
  type Line,
  LocalAnnotationSource,
  makeDataBoundsBoundingBoxAnnotationSet,
  type Point,
} from "#src/annotation/index.js";
import { LayerChunkProgressInfo } from "#src/chunk_manager/base.js";
import type { ChunkManager } from "#src/chunk_manager/frontend.js";
import { WithParameters } from "#src/chunk_manager/frontend.js";
import { makeIdentityTransform } from "#src/coordinate_transform.js";
import {
  AcceptedCandidatesTable,
  AcceptedLines,
} from "#src/datasource/calcada/accepted_candidates_table.js";
import {
  CalcadaAnnotationTablesSession,
  errorMessage,
  pinnedSelection,
} from "#src/datasource/calcada/annotation_tables/annotation_tables_session.js";
import { CalcadaAnnotationTablesState } from "#src/datasource/calcada/annotation_tables/annotation_tables_state.js";
import {
  ANNOTATION_TABLES_TAB_LABEL,
  CalcadaAnnotationTablesTab,
} from "#src/datasource/calcada/annotation_tables/annotation_tables_tab.js";
import { mountRowPayloadEditor } from "#src/datasource/calcada/annotation_tables/row_payload_editor.js";
import { CalcadaTableAnnotationSource } from "#src/datasource/calcada/annotation_tables/table_annotation_source.js";
import {
  TableLineTool,
  TablePointTool,
  tableStateOfTool,
} from "#src/datasource/calcada/annotation_tables/table_place_tools.js";
import type {
  ChunkedGraphChunkSource as ChunkedGraphChunkSourceInterface,
  ChunkedGraphChunkSpecification,
  HttpSource,
  MultiscaleMeshMetadata,
} from "#src/datasource/calcada/base.js";
import {
  CALCADA_BULK_LINK_RPC_ID,
  CALCADA_LUT_VIEW_RPC_ID,
  CALCADA_SKELETON_VERTEX_ATTRIBUTES,
  CHUNKED_GRAPH_LAYER_RPC_ID,
  CHUNKED_GRAPH_RENDER_LAYER_UPDATE_SOURCES_RPC_ID,
  ChunkedGraphSourceParameters,
  getCalcadaFragmentKey,
  getHttpSource,
  CALCADA_MESH_NEW_SEGMENT_RPC_ID,
  CALCADA_MESH_REFRESH_SEGMENT_RPC_ID,
  CALCADA_MESH_PREFETCH_SEGMENT_RPC_ID,
  isBaseSegmentId,
  makeChunkedGraphChunkSpecification,
  pieceIdOfFragment,
  MeshSourceParameters,
  parseCalcadaError,
  PYCG_APP_VERSION,
  RENDER_RATIO_LIMIT,
  SkeletonSourceParameters as CalcadaSkeletonSourceParameters,
  VolumeChunkSourceParameters as CalcadaVolumeChunkSourceParameters,
} from "#src/datasource/calcada/base.js";
import {
  BRANCH_PICKER_TITLE,
  MAIN_BRANCH_ID,
} from "#src/datasource/calcada/branch_picker_logic.js";
import {
  candidateDecisionBody,
  type CandidateDecisionRequest,
} from "#src/datasource/calcada/candidate_decision.js";
import type {
  GraphFacts,
  Verdict,
} from "#src/datasource/calcada/candidate_filter_tree.js";
import {
  semanticsKnown,
  subjectVerdict,
} from "#src/datasource/calcada/candidate_filter_tree.js";
import type { PieceOverview } from "#src/datasource/calcada/candidate_heat.js";
import {
  describeCandidateSides,
  edgeCandidateSubject,
  heatColorGlsl,
  parseClassCounts,
  parsePieceOverviews,
  partnersWithSemantics,
  rankFlaggedPieces,
  splitErrorColors,
} from "#src/datasource/calcada/candidate_heat.js";
import type { SplitDetectionFocus } from "#src/datasource/calcada/candidate_overview_state.js";
import {
  CalcadaOverviewState,
  SCORING_SEGMENT_STATUS,
  splitDetectionStatus,
  resumesAfterTrace,
  toggleSplitDetection,
} from "#src/datasource/calcada/candidate_overview_state.js";
import type { EdgeCandidate } from "#src/datasource/calcada/candidate_ranking.js";
import {
  bestAlternative,
  describePartnerChoice,
  formatScore,
} from "#src/datasource/calcada/candidate_ranking.js";
import type { PoolEntry } from "#src/datasource/calcada/candidate_traversal.js";
import {
  continueAt,
  nextDecidedEntry,
  nextEntry,
  prependChildren,
  refreshEntries,
  prunePool,
  remainingCount,
  seedPool,
} from "#src/datasource/calcada/candidate_traversal.js";
import {
  currentChunkRefreshNumber,
  startNextChunkRefresh,
} from "#src/datasource/calcada/chunk_refresh_number.js";
import type {
  DebugGraph,
  RootDebugGraph,
} from "#src/datasource/calcada/debug_graph.js";
import {
  debugEdgeLines,
  mergeDebugGraphs,
} from "#src/datasource/calcada/debug_graph.js";
import { DecisionClock } from "#src/datasource/calcada/decision_timing.js";
import { registerFilterEditorPanel } from "#src/datasource/calcada/filter_editor_panel.js";
import {
  browserDraftStore,
  FilterLibrary,
} from "#src/datasource/calcada/filter_library.js";
import { FilterPresetsClient } from "#src/datasource/calcada/filter_presets.js";
import { nanometresPerGlobalUnit } from "#src/datasource/calcada/global_nanometres.js";
import { appendCoordParams } from "#src/datasource/calcada/graph_coordinates.js";
import { editTookLabel } from "#src/datasource/calcada/graph_edit_duration.js";
import type { LutView } from "#src/datasource/calcada/graph_view_match.js";
import { isLiveView } from "#src/datasource/calcada/graph_view_match.js";
import { buildManifestPath } from "#src/datasource/calcada/manifest_path.js";
import { meshModelResolution } from "#src/datasource/calcada/mesh_model_resolution.js";
import type { PieceSphere } from "#src/datasource/calcada/piece_centers.js";
import {
  globalToNanometres,
  nanometresToGlobal,
  parsePieceSpheres,
} from "#src/datasource/calcada/piece_centers.js";
import { PieceGraphContextCache } from "#src/datasource/calcada/piece_graph_context.js";
import {
  PointPlacement,
  viewerPanelKind,
} from "#src/datasource/calcada/point_placement.js";
import { ProofreadSegment } from "#src/datasource/calcada/proofread_segment.js";
import { CalcadaBranchPicker } from "#src/datasource/calcada/react/branch_picker.js";
import {
  CalcadaLabeledTimestampPicker,
  LABELED_TIMESTAMP_CONTROL_TITLE,
} from "#src/datasource/calcada/react/labeled_timestamp_picker.js";
import {
  CalcadaTimestampPicker,
  TIMESTAMP_CONTROL_TITLE,
} from "#src/datasource/calcada/react/timestamp_picker.js";
import type {
  TraceEndActions,
  TraceNotice,
} from "#src/datasource/calcada/react/trace_notice.js";
import { RetiredRoots } from "#src/datasource/calcada/retired_roots.js";
import {
  interceptedRemovals,
  TRACE_CANDIDATE_COLOR_PACKED,
  TRACE_CANDIDATE_DIM_COLOR_PACKED,
  TRACE_SEED_COLOR_PACKED,
  TRACE_SEED_RGB,
  TRACE_SEED_DIM_COLOR_PACKED,
} from "#src/datasource/calcada/role_colors.js";
import {
  classifyCandidateEdit,
  piecesMergedIntoSeed,
  componentsWithCarvedParents,
  isStaleRoot,
} from "#src/datasource/calcada/root_resolution.js";
import { SegmentPairCandidates } from "#src/datasource/calcada/segment_pair_candidates.js";
import type { SegmentSkeleton } from "#src/datasource/calcada/segment_skeleton_ends.js";
import {
  decodeSegmentSkeleton,
  segmentEndsNm,
} from "#src/datasource/calcada/segment_skeleton_ends.js";
import { firstShownOverGraph } from "#src/datasource/calcada/shown_graph_layer.js";
import { buildSkeletonPath } from "#src/datasource/calcada/skeleton_path.js";
import type { CutLineNm } from "#src/datasource/calcada/split_cuts_table.js";
import {
  parseCutLinesNm,
  SplitCutRows,
  SplitCutsTable,
} from "#src/datasource/calcada/split_cuts_table.js";
import type { SplitErrorPoint } from "#src/datasource/calcada/split_error_points.js";
import { splitErrorPoints } from "#src/datasource/calcada/split_error_points.js";
import type { SplitStepUndo } from "#src/datasource/calcada/split_steps.js";
import {
  panelStages,
  splitStepUndone,
  stageBlockedReason,
  stageEnabled,
} from "#src/datasource/calcada/split_steps.js";
import type { EndSphere } from "#src/datasource/calcada/trace_cursor/end_sphere.js";
import { EndSphereView } from "#src/datasource/calcada/trace_cursor/end_sphere.js";
import { HeldKeyReveal } from "#src/datasource/calcada/trace_cursor/held_key_reveal.js";
import {
  END_SPHERE_RGB,
  TRACE_SPHERE_RGB,
} from "#src/datasource/calcada/trace_cursor/trace_sphere_appearance.js";
import {
  traceSphereSemiAxes,
  pointInsideSphere,
} from "#src/datasource/calcada/trace_cursor/trace_sphere_geometry.js";
import { TraceSpherePerspectiveOverlay } from "#src/datasource/calcada/trace_cursor/trace_sphere_perspective_overlay.js";
import { TraceSphereSliceOverlay } from "#src/datasource/calcada/trace_cursor/trace_sphere_slice_overlay.js";
import { TraceSphereState } from "#src/datasource/calcada/trace_cursor/trace_sphere_state.js";
import {
  endCheckVerdict,
  scoreFloor,
} from "#src/datasource/calcada/trace_end_check.js";
import type { TraceEndPromptView } from "#src/datasource/calcada/trace_end_controller.js";
import { TraceEndController } from "#src/datasource/calcada/trace_end_controller.js";
import {
  ambiguousEnd,
  TraceEndpointTable,
} from "#src/datasource/calcada/trace_endpoint_table.js";
import { followSavedTraceFilter } from "#src/datasource/calcada/trace_filter_choice.js";
import { framingZoom } from "#src/datasource/calcada/trace_focus.js";
import {
  AIM_KEYS_MODE,
  CALCADA_LIST_PAIR_CANDIDATES_ACTION,
  CALCADA_SPLIT_DETECTION_TOGGLE_ACTION,
  CALCADA_TRACE_AIM_INPUT_EVENT_MAP,
  CALCADA_TRACE_TOGGLE_ACTION,
  END_SPHERE_REVEAL_KEY,
  PROOFREAD_SEGMENT_PICK_INPUT_EVENT_MAP,
  SEED_SPHERE_REVEAL_KEY,
  SPLIT_DETECTION_INPUT_EVENT_MAP,
  SPLIT_DETECTION_KEYS_MODE,
  SPLIT_DETECTION_MODE_SHORTCUTS,
  TRACE_AIM_MODE_SHORTCUTS,
  TRACE_END_MODE_SHORTCUTS,
  TRACE_KEYS_MODE,
  TRACE_MODE_SHORTCUTS,
  ZETTA_TRACE_INPUT_EVENT_MAP,
} from "#src/datasource/calcada/trace_key_bindings.js";
import { TraceNoticeOverlay } from "#src/datasource/calcada/trace_notice_overlay.js";
import type {
  TraceKeyHandler,
  TracePromptKeyAction,
} from "#src/datasource/calcada/trace_prompt_keys.js";
import { traceKeyHandler } from "#src/datasource/calcada/trace_prompt_keys.js";
import {
  currentCandidateFilter,
  piecesPassing,
  splitPointsTarget,
  TraceSplitPoints,
} from "#src/datasource/calcada/trace_split_points.js";
import {
  withinScoreRange,
  ZettaTraceState,
} from "#src/datasource/calcada/trace_state.js";
import { CalcadaTraceTab } from "#src/datasource/calcada/trace_tab.js";
import {
  rootsKeptOnExit,
  rootsShownWhileTracing,
} from "#src/datasource/calcada/trace_view_roots.js";
import type { TraceTableOptions } from "#src/datasource/calcada/trace_written_table.js";
import { createSerialRunner } from "#src/datasource/calcada/undo_serialization.js";
import type {
  DataSource,
  DataSourceLookupResult,
  DataSubsourceEntry,
  GetKvStoreBasedDataSourceOptions,
  KvStoreBasedDataSourceProvider,
} from "#src/datasource/index.js";
import type { ShardingParameters } from "#src/datasource/precomputed/base.js";
import {
  DataEncoding,
  ShardingHashFunction,
} from "#src/datasource/precomputed/base.js";
import type { MultiscaleVolumeInfo } from "#src/datasource/precomputed/frontend.js";
import {
  getSegmentPropertyMap,
  parseMultiscaleVolumeInfo,
  PrecomputedMultiscaleVolumeChunkSource,
} from "#src/datasource/precomputed/frontend.js";
import { mountComponent } from "#src/editing/ui/interop/react/component_mount.js";
import { WithSharedKvStoreContext } from "#src/kvstore/chunk_source_frontend.js";
import type { SharedKvStoreContext } from "#src/kvstore/frontend.js";
import {
  ensureEmptyUrlSuffix,
  kvstoreEnsureDirectoryPipelineUrl,
  pipelineUrlJoin,
} from "#src/kvstore/url.js";
import type {
  LayerView,
  MouseSelectionState,
  VisibleLayerInfo,
} from "#src/layer/index.js";
import type { LoadedDataSubsource } from "#src/layer/layer_data_source.js";
import { LoadedLayerDataSource } from "#src/layer/layer_data_source.js";
import { SegmentationUserLayer } from "#src/layer/segmentation/index.js";
import { MeshSource } from "#src/mesh/frontend.js";
import type { DisplayDimensionRenderInfo } from "#src/navigation_state.js";
import { PerspectivePanel } from "#src/perspective_view/panel.js";
import { PerspectiveViewRenderLayer } from "#src/perspective_view/render_layer.js";
import type {
  ChunkTransformParameters,
  RenderLayerTransformOrError,
} from "#src/render_coordinate_transform.js";
import {
  getChunkPositionFromCombinedGlobalLocalPositions,
  getChunkTransformParameters,
} from "#src/render_coordinate_transform.js";
import type { RenderLayer } from "#src/renderlayer.js";
import { RenderLayerRole } from "#src/renderlayer.js";
import { getObjectKey } from "#src/segmentation_display_state/base.js";
import type {
  SegmentationDisplayState3D,
  SegmentationGroupState,
  Uint64MapEntry,
} from "#src/segmentation_display_state/frontend.js";
import {
  getBaseObjectColor,
  augmentSegmentId,
  bindSegmentListWidth,
  registerCallbackWhenSegmentationDisplayStateChanged,
  resetTemporaryVisibleSegmentsState,
  SegmentationLayerSharedObject,
  SegmentWidgetFactory,
} from "#src/segmentation_display_state/frontend.js";
import { registerSiblingAtGraphTime } from "#src/segmentation_display_state/graph_time_source.js";
import type { GroupGraphView } from "#src/segmentation_graph/graph_view.js";
import { VisibleSegmentEquivalencePolicy } from "#src/segmentation_graph/segment_id.js";
import type {
  ComputedSplit,
  SegmentationGraphSourceTab,
} from "#src/segmentation_graph/source.js";
import {
  SegmentationGraphSource,
  SegmentationGraphSourceConnection,
} from "#src/segmentation_graph/source.js";
import type { SharedDisjointUint64Sets } from "#src/shared_disjoint_sets.js";
import { SharedWatchableValue } from "#src/shared_watchable_value.js";
import { SkeletonSource } from "#src/skeleton/frontend.js";
import type {
  FrontendTransformedSource,
  SliceViewSingleResolutionSource,
} from "#src/sliceview/frontend.js";
import {
  getVolumetricTransformedSources,
  serializeAllTransformedSources,
  SliceViewChunkSource,
} from "#src/sliceview/frontend.js";
import {
  SliceViewPanelRenderLayer,
  SliceViewRenderLayer,
} from "#src/sliceview/renderlayer.js";
import type { VolumeSourceOptions } from "#src/sliceview/volume/base.js";
import { makeDefaultVolumeChunkSpecifications } from "#src/sliceview/volume/base.js";
import { VolumeChunkSource } from "#src/sliceview/volume/frontend.js";
import { StatusMessage } from "#src/status.js";
import {
  TrackableBoolean,
  TrackableBooleanCheckbox,
} from "#src/trackable_boolean.js";
import type {
  NestedStateManager,
  WatchableValueInterface,
} from "#src/trackable_value.js";
import {
  makeCachedDerivedWatchableValue,
  makeCachedLazyDerivedWatchableValue,
  registerNested,
  registerNestedSync,
  TrackableValue,
  WatchableSet,
  WatchableValue,
} from "#src/trackable_value.js";
import {
  AnnotationLayerView,
  annotationListDimensions,
  annotationListGridTemplate,
  makeAnnotationListElement,
  MergedAnnotationStates,
  moveToAnnotation,
  PlaceLineTool,
  renderAnnotationListHeader,
  selectedListAnnotation,
} from "#src/ui/annotations.js";
import {
  keysForCustomAction,
  keysForCustomTool,
} from "#src/ui/custom_keybinds.js";
import { getDefaultAnnotationListBindings } from "#src/ui/default_input_event_bindings.js";
import { makeKeyChips } from "#src/ui/key_chips.js";
import {
  preferredChord,
  shortcutAttributes,
} from "#src/ui/key_chord_format.js";
import { modeShortcuts, publishModeWhile } from "#src/ui/mode_shortcuts.js";
import { SidePanelManager } from "#src/ui/side_panel.js";
import type { Tool } from "#src/ui/tool.js";
import {
  LayerTool,
  ToolActivation,
  makeToolActivationStatusMessageWithHeader,
  makeToolButton,
  registerLegacyTool,
  registerTool,
} from "#src/ui/tool.js";
import { Uint64Set } from "#src/uint64_set.js";
import { transposeNestedArrays } from "#src/util/array.js";
import { setClipboard } from "#src/util/clipboard.js";
import { packColor, useWhiteBackground } from "#src/util/color.js";
import type { Owned } from "#src/util/disposable.js";
import { RefCounted } from "#src/util/disposable.js";
import { removeChildren } from "#src/util/dom.js";
import type { ValueOrError } from "#src/util/error.js";
import { makeValueOrError, valueOrThrow } from "#src/util/error.js";
import type { ActionEvent } from "#src/util/event_action_map.js";
import {
  EventActionMap,
  registerActionListener,
} from "#src/util/event_action_map.js";
import { mat4, vec3, vec4 } from "#src/util/geom.js";
import { fetchOk, HttpError } from "#src/util/http_request.js";
import {
  parseArray,
  parseFixedLengthArray,
  parseUint64,
  verify3dVec,
  verifyBoolean,
  verifyEnumString,
  verifyFiniteFloat,
  verifyFiniteNonNegativeFloat,
  verifyFinitePositiveFloat,
  verifyFloatArray,
  verifyInt,
  verifyIntegerArray,
  verifyNonnegativeInt,
  verifyObject,
  verifyObjectProperty,
  verifyOptionalObjectProperty,
  verifyOptionalString,
  verifyPositiveInt,
  verifyString,
  verifyStringArray,
} from "#src/util/json.js";
import { KeyboardEventBinder } from "#src/util/keyboard_bindings.js";
import { MouseEventBinder } from "#src/util/mouse_bindings.js";
import { getObjectId } from "#src/util/object_id.js";
import type { ProgressOptions } from "#src/util/progress_listener.js";
import { ProgressSpan } from "#src/util/progress_listener.js";
import { formatScaleWithUnitAsString } from "#src/util/si_units.js";
import { NullarySignal, Signal } from "#src/util/signal.js";
import type { Trackable } from "#src/util/trackable.js";
import { makeCopyButton } from "#src/widget/copy_button.js";
import { makeDeleteButton } from "#src/widget/delete_button.js";
import type { DependentViewContext } from "#src/widget/dependent_view_widget.js";
import { makeEyeButton } from "#src/widget/eye_button.js";
import { makeIcon } from "#src/widget/icon.js";
import type { LayerControlFactory } from "#src/widget/layer_control.js";
import {
  addLayerControlToOptionsTab,
  registerLayerControl,
} from "#src/widget/layer_control.js";
import { RangeWidget } from "#src/widget/range.js";
import { Tab } from "#src/widget/tab_view.js";
import type { RPC } from "#src/worker_rpc.js";
import { registerRPC } from "#src/worker_rpc.js";

function vec4FromVec3(vec: vec3, alpha = 0) {
  const res = vec4.clone([...vec]);
  res[3] = alpha;
  return res;
}

const RED_COLOR = vec3.fromValues(1, 0, 0);
const BLUE_COLOR = vec3.fromValues(0, 0, 1);
// Points the split placed itself. Still plainly the colour of their side — a
// lighter blue and a lighter red — because the side is the thing a proofreader
// reads off them; the lighter shade is what says the split placed it.
const ARTIFICIAL_RED_COLOR = vec3.fromValues(1, 0.45, 0.5);
const ARTIFICIAL_BLUE_COLOR = vec3.fromValues(0.45, 0.55, 1);
const RED_COLOR_SEGMENT = vec4FromVec3(RED_COLOR, 0.5);
const BLUE_COLOR_SEGMENT = vec4FromVec3(BLUE_COLOR, 0.5);
const RED_COLOR_HIGHLIGHT = vec4FromVec3(RED_COLOR, 0.25);
const BLUE_COLOR_HIGHTLIGHT = vec4FromVec3(BLUE_COLOR, 0.25);
const TRANSPARENT_COLOR = vec4.fromValues(0.5, 0.5, 0.5, 0.01);
const RED_COLOR_SEGMENT_PACKED = BigInt(packColor(RED_COLOR_SEGMENT));
const BLUE_COLOR_SEGMENT_PACKED = BigInt(packColor(BLUE_COLOR_SEGMENT));
const TRANSPARENT_COLOR_PACKED = BigInt(packColor(TRANSPARENT_COLOR));
// Cut-tool piece tints carry alpha 0 so the layer's own opacity stays in charge
// (see role_colors.ts). A piece holding BOTH colours is the split target — tint
// it green so it stands out as "this piece will be cut".
const RED_PIECE_COLOR_PACKED = BigInt(packColor(vec4FromVec3(RED_COLOR)));
const BLUE_PIECE_COLOR_PACKED = BigInt(packColor(vec4FromVec3(BLUE_COLOR)));
const SPLIT_TARGET_COLOR_PACKED = BigInt(
  packColor(vec4FromVec3(vec3.fromValues(0, 1, 0))),
);
// Distinct per-piece colours for the debug overlay. Green is left out: the cut
// tool tints its split target green.
const DEBUG_PIECE_PALETTE: bigint[] = (
  [
    [1, 0.5, 0],
    [0, 0.8, 0.8],
    [1, 0, 1],
    [1, 1, 0],
    [0.6, 0.2, 0.9],
    [0, 0.6, 0.5],
    [1, 0.4, 0.7],
    [0.6, 0.4, 0.2],
    [0.7, 0.9, 0.2],
    [0.3, 0.6, 1],
    [1, 0.5, 0.5],
    [0.9, 0.75, 0.1],
  ] as [number, number, number][]
).map((rgbColor) =>
  BigInt(packColor(vec4FromVec3(vec3.fromValues(...rgbColor), 0.6))),
);
const MULTICUT_OFF_COLOR = vec4.fromValues(0, 0, 0, 0.5);
const WHITE_COLOR = vec3.fromValues(1, 1, 1);
// Trace candidates get their own colour so they never read as pending merges,
// which are red.
const YELLOW_COLOR = vec3.fromValues(1, 1, 0);

class CalcadaSkeletonSource extends WithParameters(
  WithSharedKvStoreContext(SkeletonSource),
  CalcadaSkeletonSourceParameters,
) {
  private readonly liveBranchId: WatchableValueInterface<number> | undefined;

  // A source follows one live branch, so it is shared only by layers with the
  // same one, not by every layer whose branch was the same when it loaded.
  static encodeOptions(options: any) {
    return {
      ...super.encodeOptions(options),
      liveBranchId: getObjectId(options.branchId),
    };
  }

  constructor(chunkManager: ChunkManager, options: any) {
    super(chunkManager, options);
    this.liveBranchId = options.branchId;
  }

  initializeCounterpart(rpc: RPC, options: any) {
    if (this.liveBranchId !== undefined) {
      options.branchId = this.registerDisposer(
        SharedWatchableValue.makeFromExisting(rpc, this.liveBranchId),
      ).rpcId;
    }
    super.initializeCounterpart(rpc, options);
  }

  get skeletonVertexCoordinatesInVoxels() {
    return false;
  }

  get vertexAttributes() {
    return CALCADA_SKELETON_VERTEX_ATTRIBUTES;
  }
}

class CalcadaMeshSource extends WithParameters(
  WithSharedKvStoreContext(MeshSource),
  MeshSourceParameters,
) {
  // Live branch value shared with the backend counterpart. parameters.branchId
  // only captures the branch at datasource-creation time; switching branches
  // via the Graph-tab dropdown mutates CalcadaState.branchId on the same
  // datasource, and manifest requests must follow it or they resolve against
  // main and return empty piece lists for branch-only roots.
  private readonly liveBranchId: WatchableValueInterface<number> | undefined;

  // A source follows one live branch, so it is shared only by layers with the
  // same one, not by every layer whose branch was the same when it loaded.
  static encodeOptions(options: any) {
    return {
      ...super.encodeOptions(options),
      liveBranchId: getObjectId(options.branchId),
    };
  }

  constructor(chunkManager: ChunkManager, options: any) {
    super(chunkManager, options);
    this.liveBranchId = options.branchId;
  }

  initializeCounterpart(rpc: RPC, options: any) {
    if (this.liveBranchId !== undefined) {
      options.branchId = this.registerDisposer(
        SharedWatchableValue.makeFromExisting(rpc, this.liveBranchId),
      ).rpcId;
    }
    super.initializeCounterpart(rpc, options);
  }

  getFragmentKey(objectKey: string | null, fragmentId: string) {
    objectKey;
    return getCalcadaFragmentKey(fragmentId);
  }

  // What a root just made by an edit is drawn from until its own manifest
  // arrives. Fragments are keyed by piece alone, so the pieces the edit moved
  // are already on the GPU under the same keys; without this the merged or cut
  // segment vanished for as long as its manifest took, which after a merge
  // includes the server generating the mesh.
  private provisionalManifests = new Map<string, string[]>();

  provisionalFragmentIds(objectKey: string): string[] | undefined {
    return this.provisionalManifests.get(objectKey);
  }

  /**
   * Give each new root the fragments its pieces had under the roots it
   * replaced. `piecesOf` names a new root's pieces when the edit split one
   * root; a merge leaves it undefined and takes every old fragment.
   */
  provisionRoots(
    oldRoots: readonly bigint[],
    newRoots: readonly bigint[],
    piecesOf?: (newRoot: bigint) => ReadonlySet<bigint>,
  ) {
    const oldFragments = oldRoots.flatMap(
      (root) => this.chunks.get(getObjectKey(root))?.fragmentIds ?? [],
    );
    if (oldFragments.length === 0) return;
    this.forgetSettledProvisions();
    for (const root of newRoots) {
      const pieces = piecesOf?.(root);
      const fragments =
        pieces === undefined
          ? oldFragments
          : oldFragments.filter((fragment) =>
              pieces.has(this.getFragmentPickId(fragment)),
            );
      if (fragments.length !== 0) {
        this.provisionalManifests.set(getObjectKey(root), fragments);
      }
    }
  }

  // A provision is only wanted until the root's own non-empty manifest is in.
  private forgetSettledProvisions() {
    for (const key of [...this.provisionalManifests.keys()]) {
      if (this.chunks.get(key)?.fragmentIds.length) {
        this.provisionalManifests.delete(key);
      }
    }
  }

  // Calcada mesh fragments are per-piece (the manifest lists "{piece_id}:0" per
  // piece). Opt into per-fragment picking so a 3D mesh pick resolves to the
  // clicked piece; the layer's equivalences then map that piece to its current
  // root, giving segmentSelectionState { baseValue: piece, value: root }. This
  // lets merge/split send the exact piece instead of a (possibly stale) root and
  // avoids the backend's surface-voxel resolution.
  get pickFragments(): boolean {
    return true;
  }

  // Each fragment is a distinct piece, so while a split tool is active (it sets
  // the transient displayState.highlightColor) the 3D mesh tints each piece by its
  // own id (piece boundaries become visible). Calcada-only; graphene keeps the
  // root colour.
  get colorFragmentsBySegment(): boolean {
    return true;
  }

  getFragmentPickId(fragmentId: string): bigint {
    // Piece ids are always non-zero, so MeshLayer's `getFragmentPickId(...) ||
    // objectId` fallback only fires when a fragment genuinely has no id.
    return pieceIdOfFragment(fragmentId);
  }
}

class AppInfo {
  segmentationUrl: string;
  meshingUrl: string;
  l2CacheUrl: string;
  table: string;
  supported_api_versions: number[];
  constructor(infoUrl: string, obj: any) {
    // .../1.0/... is the legacy link style
    // .../table/... is the current, version agnostic link style (for retrieving the info file)
    const linkStyle =
      /^((?:middleauth\+)?)(https?:\/\/[.\w:\-/]+)\/segmentation\/(?:1\.0|table)\/([^/]+)\/?$/;
    const match = infoUrl.match(linkStyle);
    if (match === null) {
      throw Error(`Graph URL invalid: ${infoUrl}`);
    }
    this.table = match[3];
    const { table } = this;
    this.segmentationUrl = `${match[1]}${match[2]}/segmentation/api/v${PYCG_APP_VERSION}/table/${table}`;
    this.meshingUrl = `${match[1]}${match[2]}/meshing/api/v${PYCG_APP_VERSION}/table/${table}`;
    this.l2CacheUrl = `${match[2]}/l2cache/api/v${PYCG_APP_VERSION}`;

    try {
      verifyObject(obj);
      this.supported_api_versions = verifyObjectProperty(
        obj,
        "supported_api_versions",
        (x) => parseArray(x, verifyNonnegativeInt),
      );
    } catch {
      // Dealing with a prehistoric graph server with no version information
      this.supported_api_versions = [0];
    }
    if (this.supported_api_versions.includes(PYCG_APP_VERSION) === false) {
      const redirectMsg = `This Neuroglancer branch requires Graph Server version ${PYCG_APP_VERSION}, but the server only supports version(s) ${this.supported_api_versions}.`;
      throw new Error(redirectMsg);
    }
  }
}

const N_BITS_FOR_LAYER_ID_DEFAULT = 8;

class GraphInfo {
  chunkSize: vec3;
  nBitsForLayerId: number;
  constructor(obj: any) {
    verifyObject(obj);
    this.chunkSize = verifyObjectProperty(obj, "chunk_size", (x) =>
      parseFixedLengthArray(vec3.create(), x, verifyPositiveInt),
    );
    this.nBitsForLayerId = verifyOptionalObjectProperty(
      obj,
      "n_bits_for_layer_id",
      verifyPositiveInt,
      N_BITS_FOR_LAYER_ID_DEFAULT,
    );
  }
}

interface CalcadaMultiscaleVolumeInfo extends MultiscaleVolumeInfo {
  dataUrl: string;
  meshSourceUrl: string | undefined;
  app: AppInfo;
  graph: GraphInfo;
}

function parseCalcadaMultiscaleVolumeInfo(
  obj: unknown,
  url: string,
): CalcadaMultiscaleVolumeInfo {
  const volumeInfo = parseMultiscaleVolumeInfo(obj);
  const dataUrl = verifyObjectProperty(obj, "data_dir", verifyString);
  const meshSourceUrl = verifyObjectProperty(
    obj,
    "mesh_source_url",
    verifyOptionalString,
  );
  const app = verifyObjectProperty(obj, "app", (x) => new AppInfo(url, x));
  const graph = verifyObjectProperty(obj, "graph", (x) => new GraphInfo(x));
  return {
    ...volumeInfo,
    app,
    graph,
    dataUrl,
    meshSourceUrl,
  };
}

// Frontend chunk source that pairs with CalcadaVolumeChunkSource backend.
// Uses the calcada-specific RPC_ID ("calcada/VolumeChunkSource") so the
// backend can intercept downloads and extract the piece→root LUT trailer.
// This id MUST stay distinct from graphene's ("graphene/VolumeChunkSource"):
// both datasources register shared objects into one global last-write-wins
// map, so a shared id would make calcada silently shadow graphene (see the
// note in calcada/base.ts).
class CalcadaVolumeChunkSource extends WithParameters(
  WithSharedKvStoreContext(VolumeChunkSource),
  CalcadaVolumeChunkSourceParameters,
) {}

class CalcadaMultiscaleVolumeChunkSource extends PrecomputedMultiscaleVolumeChunkSource {
  // URL for the /precomputed_rp/ endpoint (piece_ids + LUT trailer)
  private rpUrl: string;

  // Keeps chunk loading in sync with the "zoom in to load" message: beyond
  // this ratio the slice view stops requesting /precomputed_rp/ chunks.
  override renderRatioLimit = RENDER_RATIO_LIMIT;

  branchId = 0;

  constructor(
    sharedKvStoreContext: SharedKvStoreContext,
    public info: CalcadaMultiscaleVolumeInfo,
  ) {
    super(sharedKvStoreContext, info.dataUrl, info);
    // Build /precomputed_rp/ URL from raw data URL
    this.rpUrl = info.dataUrl.replace("/precomputed", "/precomputed_rp");
  }

  // Override to use CalcadaVolumeChunkSource (with LUT trailer handling)
  // pointing to /precomputed_rp/ endpoint.
  //
  // The time and LUT revision come from the group of the layer that asks
  // (TM-485): layers of different groups can share this source. A caller
  // without a group reads the latest data.
  getSources(volumeSourceOptions: VolumeSourceOptions) {
    const modelResolution = this.info.scales[0].resolution;
    const { rank } = this;
    const { graphView } = volumeSourceOptions;
    const timestampMs = graphView?.timestamp ?? 0;
    const lutRevision = graphView?.lutRevision ?? 0;
    const generation = currentChunkRefreshNumber();
    // Voxels are always requested from calcada _rp: for main + branch the
    // backend fetches the chunk from _rp, which 302-redirects to the public
    // bucket by default (resolving base vs per-branch overlay server-side),
    // plus a separate ?lut_only=true trailer fetch for the mapping;
    // time-travel keeps the bundled _rp?timestamp= path.
    return transposeNestedArrays(
      this.info.scales
        .filter((x) => !x.hidden)
        .filter((x) => x.key !== "placeholder")
        .map((scaleInfo) => {
          const { resolution } = scaleInfo;
          const stride = rank + 1;
          const chunkToMultiscaleTransform = new Float32Array(stride * stride);
          chunkToMultiscaleTransform[chunkToMultiscaleTransform.length - 1] = 1;
          const { lowerBounds: baseLowerBound, upperBounds: baseUpperBound } =
            this.info.modelSpace.boundingBoxes[0].box;
          const lowerClipBound = new Float32Array(rank);
          const upperClipBound = new Float32Array(rank);
          for (let i = 0; i < 3; ++i) {
            const relativeScale = resolution[i] / modelResolution[i];
            chunkToMultiscaleTransform[stride * i + i] = relativeScale;
            const voxelOffsetValue = scaleInfo.voxelOffset[i];
            chunkToMultiscaleTransform[stride * rank + i] =
              voxelOffsetValue * relativeScale;
            lowerClipBound[i] =
              baseLowerBound[i] / relativeScale - voxelOffsetValue;
            upperClipBound[i] =
              baseUpperBound[i] / relativeScale - voxelOffsetValue;
          }
          return makeDefaultVolumeChunkSpecifications({
            rank,
            dataType: this.dataType,
            chunkToMultiscaleTransform,
            upperVoxelBound: scaleInfo.size,
            volumeType: this.volumeType,
            chunkDataSizes: scaleInfo.chunkSizes,
            baseVoxelOffset: scaleInfo.voxelOffset,
            compressedSegmentationBlockSize:
              scaleInfo.compressedSegmentationBlockSize,
            volumeSourceOptions,
          }).map(
            (spec): SliceViewSingleResolutionSource<VolumeChunkSource> => ({
              chunkSource: this.chunkManager.getChunkSource(
                CalcadaVolumeChunkSource,
                {
                  sharedKvStoreContext: this.sharedKvStoreContext,
                  spec,
                  parameters: {
                    url: kvstoreEnsureDirectoryPipelineUrl(
                      this.sharedKvStoreContext.kvStoreContext.resolveRelativePath(
                        this.rpUrl,
                        scaleInfo.key,
                      ),
                    ),
                    encoding: scaleInfo.encoding as number,
                    sharding: scaleInfo.sharding,
                    timestampMs,
                    branchId: this.branchId,
                    generation,
                    lutRevision,
                  },
                },
              ),
              chunkToMultiscaleTransform,
              lowerClipBound,
              upperClipBound,
            }),
          );
        }),
    );
  }

  getChunkedGraphSource() {
    const { rank } = this;
    const scaleInfo = this.info.scales[0];

    const spec = makeChunkedGraphChunkSpecification({
      rank,
      dataType: this.info.dataType,
      upperVoxelBound: scaleInfo.size,
      chunkDataSize: Uint32Array.from(this.info.graph.chunkSize),
      baseVoxelOffset: scaleInfo.voxelOffset,
    });

    const stride = rank + 1;
    const chunkToMultiscaleTransform = new Float32Array(stride * stride);
    chunkToMultiscaleTransform[chunkToMultiscaleTransform.length - 1] = 1;
    const { lowerBounds: baseLowerBound, upperBounds: baseUpperBound } =
      this.info.modelSpace.boundingBoxes[0].box;
    const lowerClipBound = new Float32Array(rank);
    const upperClipBound = new Float32Array(rank);

    for (let i = 0; i < 3; ++i) {
      const relativeScale = 1;
      chunkToMultiscaleTransform[stride * i + i] = relativeScale;
      chunkToMultiscaleTransform[stride * rank + i] = scaleInfo.voxelOffset[i];
      lowerClipBound[i] = baseLowerBound[i];
      upperClipBound[i] = baseUpperBound[i];
    }
    return {
      chunkSource: this.chunkManager.getChunkSource(
        CalcadaChunkedGraphChunkSource,
        {
          spec,
          sharedKvStoreContext: this.sharedKvStoreContext,
          parameters: { url: `${this.info.app!.segmentationUrl}/node` },
        },
      ),
      chunkToMultiscaleTransform,
      lowerClipBound,
      upperClipBound,
    };
  }
}

function parseTransform(data: any): mat4 {
  return verifyObjectProperty(data, "transform", (value) => {
    const transform = mat4.create();
    if (value !== undefined) {
      parseFixedLengthArray(
        transform.subarray(0, 12),
        value,
        verifyFiniteFloat,
      );
    }
    mat4.transpose(transform, transform);
    return transform;
  });
}

interface ParsedMeshMetadata {
  metadata: MultiscaleMeshMetadata | undefined;
  segmentPropertyMap?: string | undefined;
}

function parseMeshMetadata(data: any): ParsedMeshMetadata {
  verifyObject(data);
  const t = verifyObjectProperty(data, "@type", verifyString);
  let metadata: MultiscaleMeshMetadata | undefined;
  if (t === "neuroglancer_legacy_mesh") {
    metadata = undefined;
  } else if (t !== "neuroglancer_multilod_draco") {
    throw new Error(`Unsupported mesh type: ${JSON.stringify(t)}`);
  } else {
    const lodScaleMultiplier = verifyObjectProperty(
      data,
      "lod_scale_multiplier",
      verifyFinitePositiveFloat,
    );
    const vertexQuantizationBits = verifyObjectProperty(
      data,
      "vertex_quantization_bits",
      verifyPositiveInt,
    );
    const transform = parseTransform(data);
    const sharding = verifyObjectProperty(
      data,
      "sharding",
      parseShardingParameters,
    );
    metadata = {
      lodScaleMultiplier,
      transform,
      sharding,
      vertexQuantizationBits,
    };
  }
  const segmentPropertyMap = verifyObjectProperty(
    data,
    "segment_properties",
    verifyOptionalString,
  );
  return { metadata, segmentPropertyMap };
}

async function getMeshMetadata(
  sharedKvStoreContext: SharedKvStoreContext,
  url: string,
  options: Partial<ProgressOptions>,
): Promise<ParsedMeshMetadata> {
  const metadata = await getJsonMetadata(
    sharedKvStoreContext,
    url,
    /*required=*/ false,
    options,
  );
  if (metadata === undefined) {
    // If the info file is missing, assume it is the legacy
    // single-resolution mesh format.
    return { metadata: undefined };
  }
  return parseMeshMetadata(metadata);
}

function parseShardingEncoding(y: any): DataEncoding {
  if (y === undefined) return DataEncoding.RAW;
  return verifyEnumString(y, DataEncoding);
}

function parseShardingParameters(
  shardingData: any,
): ShardingParameters | undefined {
  if (shardingData === undefined) return undefined;
  verifyObject(shardingData);
  const t = verifyObjectProperty(shardingData, "@type", verifyString);
  if (t !== "neuroglancer_uint64_sharded_v1") {
    throw new Error(`Unsupported sharding format: ${JSON.stringify(t)}`);
  }
  const hash = verifyObjectProperty(shardingData, "hash", (y) =>
    verifyEnumString(y, ShardingHashFunction),
  );
  const preshiftBits = verifyObjectProperty(
    shardingData,
    "preshift_bits",
    verifyInt,
  );
  const shardBits = verifyObjectProperty(shardingData, "shard_bits", verifyInt);
  const minishardBits = verifyObjectProperty(
    shardingData,
    "minishard_bits",
    verifyInt,
  );
  const minishardIndexEncoding = verifyObjectProperty(
    shardingData,
    "minishard_index_encoding",
    parseShardingEncoding,
  );
  const dataEncoding = verifyObjectProperty(
    shardingData,
    "data_encoding",
    parseShardingEncoding,
  );
  return {
    hash,
    preshiftBits,
    shardBits,
    minishardBits,
    minishardIndexEncoding,
    dataEncoding,
  };
}

function getShardedMeshSource(
  sharedKvStoreContext: SharedKvStoreContext,
  parameters: MeshSourceParameters,
  branchId: WatchableValueInterface<number>,
) {
  // branchId rides alongside the mixin-typed options; the CalcadaMeshSource
  // constructor picks it up, but the WithParameters options type doesn't know
  // about it, hence the cast.
  return sharedKvStoreContext.chunkManager.getChunkSource(CalcadaMeshSource, {
    sharedKvStoreContext,
    parameters,
    branchId,
  } as never);
}

function getSkeletonSource(
  sharedKvStoreContext: SharedKvStoreContext,
  parameters: CalcadaSkeletonSourceParameters,
  branchId: WatchableValueInterface<number>,
) {
  // Cast for branchId, as in getShardedMeshSource.
  return sharedKvStoreContext.chunkManager.getChunkSource(
    CalcadaSkeletonSource,
    { sharedKvStoreContext, parameters, branchId } as never,
  );
}

async function getMeshSource(
  sharedKvStoreContext: SharedKvStoreContext,
  url: string,
  fragmentUrl: string,
  nBitsForLayerId: number,
  branchId: WatchableValueInterface<number>,
  options: ProgressOptions,
) {
  const { metadata, segmentPropertyMap } = await getMeshMetadata(
    sharedKvStoreContext,
    fragmentUrl,
    options,
  );
  // The mesh can be generated at a coarser mip than the graph's base
  // resolution; the transform's diagonal is the mesh model space's
  // nm-per-unit grid (see meshModelResolution), which already encodes that
  // mip — so it is used directly, not multiplied by the graph resolution.
  const transform = metadata?.transform || mat4.create();
  const parameters: MeshSourceParameters = {
    manifestUrl: url,
    fragmentUrl: fragmentUrl,
    // Only selects which manifest to fetch (see CalcadaMeshSource.download's
    // `/manifest/{objectId}:{lod}` path); the mesh detail level actually
    // rendered per piece is chosen dynamically in backend.ts's
    // downloadFragment via selectLodForPieceCount, not by this field.
    lod: 0,
    sharding: metadata?.sharding,
    vertexQuantizationBits: metadata?.vertexQuantizationBits ?? 16,
    nBitsForLayerId,
    branchId: branchId.value,
    meshModelResolution: meshModelResolution(transform),
  };
  const source = getShardedMeshSource(
    sharedKvStoreContext,
    parameters,
    branchId,
  );
  registerSiblingAtGraphTime(source, (timestampMs) =>
    getShardedMeshSource(
      sharedKvStoreContext,
      { ...parameters, timestampMs },
      branchId,
    ),
  );
  return {
    source,
    transform,
    segmentPropertyMap,
  };
}

export function getJsonMetadata(
  sharedKvStoreContext: SharedKvStoreContext,
  url: string,
  required: boolean,
  options: Partial<ProgressOptions>,
): Promise<any> {
  return sharedKvStoreContext.chunkManager.memoize.getAsync(
    {
      type: "precomputed:metadata",
      url,
    },
    options,
    async (options) => {
      const infoUrl = pipelineUrlJoin(url, "info");
      using _span = new ProgressSpan(options.progressListener, {
        message: `Reading calcada metadata from ${infoUrl}`,
      });
      const response = await sharedKvStoreContext.kvStoreContext.read(infoUrl, {
        ...options,
        throwIfMissing: required,
      });
      if (response === undefined) return undefined;
      return await response.response.json();
    },
  );
}

function getSubsourceToModelSubspaceTransform(info: MultiscaleVolumeInfo) {
  const m = mat4.create();
  const resolution = info.scales[0].resolution;
  for (let i = 0; i < 3; ++i) {
    m[5 * i] = 1 / resolution[i];
  }
  return m;
}

async function getVolumeDataSource(
  sharedKvStoreContext: SharedKvStoreContext,
  url: string,
  metadata: any,
  options: ProgressOptions,
  stateJson: any,
): Promise<DataSource> {
  const info = parseCalcadaMultiscaleVolumeInfo(metadata, url);
  const volume = new CalcadaMultiscaleVolumeChunkSource(
    sharedKvStoreContext,
    info,
  );
  const state = new CalcadaState();
  if (stateJson) {
    state.restoreState(stateJson);
  }
  // Sync the restored branchId onto the chunk source BEFORE NG starts
  // fetching chunks — otherwise the first /precomputed_rp/ requests go
  // out with branch_id=0 (the chunkSource default) and the user sees
  // main's view until refreshChunkSources() fires on a later UI toggle.
  volume.branchId = state.branchId.value;
  const segmentationGraph = new CalcadaGraphSource(info, volume, state);
  const { modelSpace } = info;
  const subsources: DataSubsourceEntry[] = [
    {
      id: "default",
      default: true,
      subsource: { volume },
    },
    {
      id: "graph",
      default: true,
      subsource: { segmentationGraph },
    },
    {
      id: "bounds",
      default: true,
      subsource: {
        staticAnnotations: makeDataBoundsBoundingBoxAnnotationSet(
          modelSpace.bounds,
        ),
      },
    },
  ];
  if (info.segmentPropertyMap !== undefined) {
    const mapUrl = kvstoreEnsureDirectoryPipelineUrl(
      sharedKvStoreContext.kvStoreContext.resolveRelativePath(
        url,
        info.segmentPropertyMap,
      ),
    );
    const metadata = await getJsonMetadata(
      sharedKvStoreContext,
      mapUrl,
      /*required=*/ true,
      options,
    );
    const segmentPropertyMap = getSegmentPropertyMap(metadata);
    subsources.push({
      id: "properties",
      default: true,
      subsource: { segmentPropertyMap },
    });
  }
  if (info.mesh !== undefined) {
    // Read sharded mesh bytes straight from the public bucket when calcada
    // advertises it (mesh_source_url) — avoids the per-shard 302 redirect.
    // Falls back to the data_dir-relative path (calcada _rp) otherwise.
    const meshFragmentUrl = kvstoreEnsureDirectoryPipelineUrl(
      info.meshSourceUrl ??
        sharedKvStoreContext.kvStoreContext.resolveRelativePath(
          info.dataUrl,
          info.mesh,
        ),
    );
    const { source: meshSource, transform } = await getMeshSource(
      sharedKvStoreContext,
      info.app!.meshingUrl,
      meshFragmentUrl,
      info.graph.nBitsForLayerId,
      state.branchId,
      options,
    );
    const subsourceToModelSubspaceTransform =
      getSubsourceToModelSubspaceTransform(info);
    mat4.multiply(
      subsourceToModelSubspaceTransform,
      subsourceToModelSubspaceTransform,
      transform,
    );
    subsources.push({
      id: "mesh",
      default: true,
      subsource: { mesh: meshSource },
      subsourceToModelSubspaceTransform,
    });
  }
  if (info.skeletons !== undefined) {
    // Served as one stitched skeleton per segment, in nm.
    const parameters: CalcadaSkeletonSourceParameters = {
      url: info.app!.meshingUrl,
      branchId: state.branchId.value,
    };
    const skeletonSource = getSkeletonSource(
      sharedKvStoreContext,
      parameters,
      state.branchId,
    );
    registerSiblingAtGraphTime(skeletonSource, (timestampMs) =>
      getSkeletonSource(
        sharedKvStoreContext,
        { ...parameters, timestampMs },
        state.branchId,
      ),
    );
    subsources.push({
      id: "skeletons",
      default: false,
      subsource: { mesh: skeletonSource },
      subsourceToModelSubspaceTransform:
        getSubsourceToModelSubspaceTransform(info),
    });
  }
  return {
    modelTransform: makeIdentityTransform(modelSpace),
    subsources,
    state,
  };
}

// Note: Calcada is not really a kvstore-based data source, since it relies on
// making arbitrary HTTP requests rather than just kvstore. It fails if the
// provided kvstore does not inherit from HttpKvStore.
export class CalcadaDataSource implements KvStoreBasedDataSourceProvider {
  get scheme() {
    return "calcada";
  }
  get description() {
    return "Calcada data source";
  }

  get(
    options: GetKvStoreBasedDataSourceOptions,
  ): Promise<DataSourceLookupResult> {
    ensureEmptyUrlSuffix(options.url);
    const url = kvstoreEnsureDirectoryPipelineUrl(options.kvStoreUrl);
    // Include options.state in the memoize key so two segmentation layers
    // sharing the same URL but different per-source state (e.g. main layer
    // with state={} and branch layer with state={calcadaBranch:N}) get
    // independent DataSource instances. Without this the second layer
    // silently reuses the first's CalcadaState/branchId and ignores its
    // restored state — the diff-link branch layer ends up showing "main".
    const stateKey = JSON.stringify(options.state ?? null);
    return options.registry.chunkManager.memoize.getAsync(
      { type: "calcada:get", url, stateKey },
      options,
      async (progressOptions) => {
        const metadata = await getJsonMetadata(
          options.registry.sharedKvStoreContext,
          url,
          /*required=*/ true,
          progressOptions,
        );
        verifyObject(metadata);
        const redirect = verifyOptionalObjectProperty(
          metadata,
          "redirect",
          verifyString,
        );
        const canonicalUrl = `${options.url.scheme}://${url}`;
        if (redirect !== undefined) {
          return { canonicalUrl, targetUrl: redirect };
        }
        const t = verifyOptionalObjectProperty(metadata, "@type", verifyString);
        switch (t) {
          case "neuroglancer_multiscale_volume":
          case undefined: {
            const dataSource = await getVolumeDataSource(
              options.registry.sharedKvStoreContext,
              url,
              metadata,
              progressOptions,
              options.state,
            );
            dataSource.canonicalUrl = canonicalUrl;
            return dataSource;
          }
          default:
            throw new Error(`Invalid type: ${JSON.stringify(t)}`);
        }
      },
    );
  }
}

/** Segments listed as selected or visible, each counted once. */
function listedSegmentCount({
  selectedSegments,
  visibleSegments,
}: {
  selectedSegments: Iterable<bigint>;
  visibleSegments: Iterable<bigint>;
}) {
  return new Set([...selectedSegments, ...visibleSegments]).size;
}

function getGraphLoadedSubsource(layer: SegmentationUserLayer) {
  for (const dataSource of layer.dataSources) {
    const { loadState } = dataSource;
    if (loadState === undefined || loadState.error !== undefined) continue;
    for (const subsource of loadState.subsources) {
      if (subsource.enabled && subsource.subsourceEntry.id === "graph") {
        return subsource;
      }
    }
  }
  return undefined;
}

const ASSOCIATED_SEGMENTS_RELATIONSHIP = "associated segments";

function makeColoredAnnotationState(
  layer: SegmentationUserLayer,
  loadedSubsource: LoadedDataSubsource,
  subsubsourceId: string,
  color: vec3,
  properties: AnnotationPropertySpec[] = [],
) {
  return makeAnnotationStateForSource(
    layer,
    loadedSubsource,
    subsubsourceId,
    color,
    new LocalAnnotationSource(
      loadedSubsource.loadedDataSource.transform,
      new WatchableValue(properties),
      [ASSOCIATED_SEGMENTS_RELATIONSHIP],
    ),
  );
}

/** The entry, and its column widths, that `AnnotationLayerView` would show. */
function makeTableListElement(
  layer: SegmentationUserLayer,
  state: AnnotationLayerState,
  annotation: Annotation,
) {
  const { globalDimensionIndices, localDimensionIndices } =
    annotationListDimensions(layer, [state]);
  // The row's payload is for the Selection panel, not the list.
  return makeAnnotationListElement(
    layer,
    { ...annotation, description: undefined },
    state,
    annotationListGridTemplate(
      globalDimensionIndices.length + localDimensionIndices.length,
    ),
    globalDimensionIndices,
    localDimensionIndices,
  );
}

function makeAnnotationStateForSource(
  layer: SegmentationUserLayer,
  loadedSubsource: LoadedDataSubsource,
  subsubsourceId: string,
  color: vec3,
  source: LocalAnnotationSource,
) {
  const { subsourceEntry } = loadedSubsource;
  const displayState = new AnnotationDisplayState();
  displayState.color.value.set(color);
  // prop_<name>() resolves against this list, not the one the source carries;
  // unset, any shader naming a property fails to parse and falls back to plain.
  displayState.annotationProperties.value = source.properties.value;

  displayState.relationshipStates.set(ASSOCIATED_SEGMENTS_RELATIONSHIP, {
    segmentationState: new WatchableValue(layer.displayState),
    showMatches: new TrackableBoolean(false),
  });

  const state = new AnnotationLayerState({
    localPosition: layer.localPosition,
    transform: loadedSubsource.getRenderLayerTransform(),
    source,
    displayState,
    dataSource: loadedSubsource.loadedDataSource.layerDataSource,
    subsourceIndex: loadedSubsource.subsourceIndex,
    subsourceId: subsourceEntry.id,
    subsubsourceId,
    role: RenderLayerRole.ANNOTATION,
  });
  layer.addAnnotationLayerState(state, loadedSubsource);
  return state;
}

function getOptionalUint64(obj: any, key: string) {
  return verifyOptionalObjectProperty(obj, key, parseUint64);
}

function getUint64(obj: any, key: string) {
  return verifyObjectProperty(obj, key, parseUint64);
}

function restoreSegmentSelection(obj: any): SegmentSelection {
  const segmentId = getUint64(obj, SEGMENT_ID_JSON_KEY);
  const rootId = getUint64(obj, ROOT_ID_JSON_KEY);
  const position = verifyObjectProperty(obj, POSITION_JSON_KEY, (value) => {
    return verify3dVec(value);
  });
  return {
    segmentId,
    rootId,
    position,
  };
}

const segmentSelectionToJSON = (x: SegmentSelection) => {
  return {
    [SEGMENT_ID_JSON_KEY]: x.segmentId.toString(),
    [ROOT_ID_JSON_KEY]: x.rootId.toString(),
    [POSITION_JSON_KEY]: [...x.position],
  };
};

const ID_JSON_KEY = "id";
const SEGMENT_ID_JSON_KEY = "segmentId";
const ROOT_ID_JSON_KEY = "rootId";
const POSITION_JSON_KEY = "position";
const SINK_JSON_KEY = "sink";
const SOURCE_JSON_KEY = "source";

const MULTICUT_JSON_KEY = "multicut";
const FOCUS_SEGMENT_JSON_KEY = "focusSegment";
const SINKS_JSON_KEY = "sinks";
const SOURCES_JSON_KEY = "sources";

const MERGE_JSON_KEY = "merge";
const MERGES_JSON_KEY = "merges";
const AUTOSUBMIT_JSON_KEY = "autosubmit";
const LOCKED_JSON_KEY = "locked";
const MERGED_ROOT_JSON_KEY = "mergedRoot";
const ERROR_JSON_KEY = "error";

const FIND_PATH_JSON_KEY = "findPath";
const TARGET_JSON_KEY = "target";
const CENTROIDS_JSON_KEY = "centroids";
const PRECISION_MODE_JSON_KEY = "precision";

const PIECE_SPLIT_JSON_KEY = "pieceSplit";
const ZETTA_TRACE_JSON_KEY = "zettaTrace";
const CALCADA_DEBUG_JSON_KEY = "debug";
const CALCADA_TRACE_TAB_ID = "calcada-trace";
const CALCADA_ANNOTATIONS_TAB_ID = "calcada-annotations";
const CALCADA_OVERVIEW_JSON_KEY = "candidateOverview";
const PROOFREAD_SEGMENT_JSON_KEY = "proofreadSegment";
const CALCADA_BRANCH_JSON_KEY = "calcadaBranch";
const ANNOTATION_TABLES_JSON_KEY = "annotationTables";
const ANNOTATION_TABLES_EXCLUDED_SEGMENTS_JSON_KEY =
  "annotationTablesExcludedSegments";

// Debugging more than a handful of segments at once is N whole-segment queries,
// each up to ~10K pieces. The cap keeps an accidental "select everything" from
// turning one keypress into a flood; the mode says plainly when it bites.
const DEBUG_MAX_ROOTS = 8;

const DEBUG_STATE_ACTIVE_KEY = "active";

// Double-click is bound at mode scope rather than inside a tool activation:
// the whole point of the mode is that it outlives whatever tool is held, and a
// binding that lives in an activation is dead the moment the tool changes.
const CALCADA_DEBUG_INPUT_EVENT_MAP = EventActionMap.fromObject({
  "at:dblclick0": { action: "calcada-debug-toggle-piece" },
});

// Row bindings for the Debug tab's piece list. Right button moves the viewer to
// the piece, the way the annotation list's own rows do — a left click would
// fight the selection gestures the surrounding lists already use for it.
const CALCADA_DEBUG_LIST_EVENT_MAP = EventActionMap.fromObject({
  mousedown2: "calcada-debug-go-to-piece",
});

// CalcadaDebugState is the debug overlay's own state. It lives on the connection
// rather than inside a tool activation because the overlay has to survive the
// proofreader picking up merge or cut to act on what it shows them — the same
// reason Zetta Trace is a mode rather than a tool.
class CalcadaDebugState extends RefCounted implements Trackable {
  readonly changed = new NullarySignal();
  active = new WatchableValue<boolean>(false);

  // Fires when an edit rewrote roots. The overlay is keyed on roots, so every
  // id it holds is stale and it has to be rebuilt from what is now visible.
  graphEdited = new NullarySignal();

  constructor() {
    super();
    this.registerDisposer(
      this.active.changed.add(() => this.changed.dispatch()),
    );
  }

  reset() {
    this.active.value = false;
  }

  replaceSegments(_oldValues: Uint64Set, _newValues: Uint64Set) {
    if (this.active.value) this.graphEdited.dispatch();
  }

  toJSON() {
    return this.active.value ? { [DEBUG_STATE_ACTIVE_KEY]: true } : undefined;
  }

  restoreState(value: unknown) {
    if (value === undefined || value === null) {
      this.reset();
      return;
    }
    verifyObject(value);
    verifyOptionalObjectProperty(value, DEBUG_STATE_ACTIVE_KEY, (active) => {
      this.active.value = verifyBoolean(active);
    });
  }
}

// CalcadaDebugTab is the layer's "Debug" tab: visible only while the
// piece-split tool's debug mode is active, it lists the debugged root's pieces
// with their overlay colours and per-piece mesh visibility — thin bridges
// between sub-pieces often run INSIDE a neighbouring piece's mesh, and hiding
// that piece is the only way to see them.
class CalcadaDebugTab extends Tab {
  // The chrome is built once and only the list is re-rendered. Rebuilding the
  // whole tab on every change would drop focus and the caret out of the filter
  // box between keystrokes.
  private readonly queryElement = document.createElement("input");
  private readonly statusMessage = document.createElement("span");
  private readonly copyAllButton: HTMLElement;
  private readonly copyVisibleButton: HTMLElement;
  private readonly toggleAllButton: HTMLElement;
  private readonly hintElement = document.createElement("div");
  private readonly modeElement = document.createElement("div");
  private readonly listElement = document.createElement("div");
  private query = "";

  constructor(private connection: GraphConnection) {
    super();
    const { element } = this;
    element.classList.add("calcada-debug-tab");

    this.modeElement.className = "calcada-debug-tab-mode";
    element.appendChild(this.modeElement);

    this.hintElement.className = "calcada-debug-tab-hint";
    element.appendChild(this.hintElement);

    const { queryElement } = this;
    queryElement.classList.add("neuroglancer-segment-list-query");
    queryElement.autocomplete = "off";
    queryElement.spellcheck = false;
    // Deliberately not the Seg. tab's wording: pieces carry no names, so
    // promising a name prefix here would be a lie.
    queryElement.placeholder = "Filter piece IDs, or /regexp";
    const applyQuery = this.registerCancellable(
      debounce(() => {
        this.query = queryElement.value.trim();
        this.render();
      }, 150),
    );
    queryElement.addEventListener("input", () => applyQuery());
    element.appendChild(queryElement);

    this.copyAllButton = makeCopyButton({
      onClick: (event) => {
        event.stopPropagation();
        setClipboard(this.listedPieces().join("\n"));
      },
    });
    this.copyVisibleButton = makeCopyButton({
      onClick: (event) => {
        event.stopPropagation();
        setClipboard(this.listedPieces(true).join("\n"));
      },
    });
    // Deliberately NOT neuroglancer-segment-list-entry-copy: that class is
    // `visibility: hidden` until its ROW is hovered, which is right for a row
    // and makes a toolbar button permanently invisible. The rows read
    // [copy][eye][id] and this row reads the same, so the eyes line up anyway.
    this.toggleAllButton = makeEyeButton({
      title: "Show or hide every piece's mesh",
      onClick: (event) => {
        event.stopPropagation();
        this.connection.setAllPieceMeshesHidden(
          !this.connection.allPieceMeshesHidden(),
        );
      },
    });
    const status = document.createElement("div");
    status.classList.add("neuroglancer-segment-list-status");
    this.statusMessage.classList.add(
      "neuroglancer-segment-list-status-message",
    );
    status.appendChild(this.copyAllButton);
    status.appendChild(this.toggleAllButton);
    status.appendChild(this.copyVisibleButton);
    status.appendChild(this.statusMessage);
    element.appendChild(status);

    this.listElement.className = "calcada-debug-piece-list";
    this.registerDisposer(
      new MouseEventBinder(this.listElement, CALCADA_DEBUG_LIST_EVENT_MAP),
    );
    element.appendChild(this.listElement);

    this.registerDisposer(
      connection.debugPiecesChanged.add(() => this.render()),
    );
    // The mode's counts change without the piece colours changing — a segment
    // added to the comparison repaints the header long before its pieces land.
    this.registerDisposer(
      connection.debugSession.changed.add(() => this.render()),
    );
    this.render();
  }

  // Plain text matches anywhere in the id; a leading slash is a regexp, the same
  // two forms the Seg. tab's filter accepts.
  private matches(piece: bigint): boolean {
    const { query } = this;
    if (query === "") return true;
    const text = piece.toString();
    if (query.startsWith("/")) {
      try {
        return new RegExp(query.slice(1)).test(text);
      } catch {
        // A half-typed regexp is not an error worth showing; match nothing until
        // it parses.
        return false;
      }
    }
    return text.includes(query);
  }

  private listedPieces(onlyVisible = false): string[] {
    const colors = this.connection.debugPiecesColors;
    if (colors === undefined) return [];
    return [...colors.keys()]
      .filter((piece) => this.matches(piece))
      .filter(
        (piece) => !onlyVisible || !this.connection.pieceMeshHidden(piece),
      )
      .map((piece) => piece.toString());
  }

  private render() {
    const session = this.connection.debugSession;
    const colors = this.connection.debugPiecesColors;
    const hasPieces = colors !== undefined;
    this.queryElement.style.display = hasPieces ? "" : "none";
    this.listElement.style.display = hasPieces ? "" : "none";
    removeChildren(this.listElement);

    // What the mode used to say in a banner over the viewer. It is here instead
    // because one banner existed per calcada layer and they stacked until there
    // was nothing left to work in, while this tab already belongs to one layer.
    this.modeElement.textContent = session.active
      ? `Debug mode \u00b7 ${session.status} \u00b7 D to exit`
      : "";
    this.modeElement.style.display = session.active ? "" : "none";

    if (colors === undefined) {
      // Nothing here when the mode is on: the line above already says to select
      // a segment, and saying it twice reads like two different instructions.
      this.hintElement.textContent = session.active
        ? ""
        : 'Press "D" (or the Debug button in the Graph tab) and select a segment ' +
          "to inspect its pieces here.";
      this.statusMessage.textContent = "";
      this.toggleAllButton.style.display = "none";
      this.copyAllButton.style.display = "none";
      this.copyVisibleButton.style.display = "none";
      return;
    }
    this.toggleAllButton.style.display = "";
    this.copyAllButton.style.display = "";
    this.copyVisibleButton.style.display = "";
    this.hintElement.textContent =
      `Root ${this.connection.debugPiecesRoot?.toString() ?? "?"} \u2014 ` +
      `${colors.size} piece(s). Double-click a piece (in 3D or below) to ` +
      "hide/show its mesh.";

    const shown = [...colors].filter(([piece]) => this.matches(piece));
    const visible = shown.filter(
      ([piece]) => !this.connection.pieceMeshHidden(piece),
    ).length;
    this.statusMessage.textContent = `${visible}/${shown.length} visible`;
    const filtered = this.query !== "";
    this.copyAllButton.title = `Copy all ${shown.length} ${filtered ? "matching " : ""}piece ID(s)`;
    this.copyVisibleButton.title = `Copy ${visible} visible ${
      filtered ? "matching " : ""
    }piece ID(s)`;
    this.toggleAllButton.classList.toggle(
      "neuroglancer-visible",
      !this.connection.allPieceMeshesHidden(),
    );

    for (const [piece, packedColor] of shown) {
      // Mirror the native segment-list row (same classes and widgets) so the
      // debug piece list reads exactly like the Seg. tab, with the eye wired
      // to per-piece mesh visibility instead of visibleSegments.
      const row = document.createElement("div");
      row.classList.add("neuroglancer-segment-list-entry");
      const sticky = document.createElement("div");
      sticky.classList.add("neuroglancer-segment-list-entry-sticky");
      row.appendChild(sticky);
      const copyContainer = document.createElement("div");
      copyContainer.classList.add(
        "neuroglancer-segment-list-entry-copy-container",
      );
      const copyButton = makeCopyButton({
        title: "Copy piece ID",
        onClick: (copyEvent) => {
          copyEvent.stopPropagation();
          setClipboard(piece.toString());
        },
      });
      copyButton.classList.add("neuroglancer-segment-list-entry-copy");
      copyContainer.appendChild(copyButton);
      sticky.appendChild(copyContainer);
      const hidden = this.connection.pieceMeshHidden(piece);
      const eye = makeEyeButton({
        title: hidden
          ? "Show this piece's mesh"
          : "Hide this piece's mesh (reveals bridges behind it)",
        onClick: (eyeEvent) => {
          eyeEvent.stopPropagation();
          this.connection.togglePieceMesh(piece);
        },
      });
      eye.classList.add("neuroglancer-segment-list-entry-visible-checkbox");
      eye.classList.toggle("neuroglancer-visible", !hidden);
      sticky.appendChild(eye);
      const idContainer = document.createElement("div");
      idContainer.classList.add("neuroglancer-segment-list-entry-id-container");
      sticky.appendChild(idContainer);
      const idElement = document.createElement("div");
      idElement.classList.add("neuroglancer-segment-list-entry-id");
      idElement.textContent = piece.toString();
      // packColor packs (a<<24)|(b<<16)|(g<<8)|r — red is the LOW byte, the
      // same layout getBaseObjectColor decodes for stated colors.
      const packed = Number(packedColor);
      const r = packed & 0xff;
      const g = (packed >> 8) & 0xff;
      const b = (packed >> 16) & 0xff;
      const color = vec3.fromValues(r / 255, g / 255, b / 255);
      idElement.style.backgroundColor = `rgb(${r}, ${g}, ${b})`;
      idElement.style.color = useWhiteBackground(color) ? "white" : "black";
      idContainer.appendChild(idElement);
      row.addEventListener("action:calcada-debug-go-to-piece", () =>
        this.connection.goToPiece(piece),
      );
      row.addEventListener("dblclick", () =>
        this.connection.togglePieceMesh(piece),
      );
      this.listElement.appendChild(row);
    }
  }
}

class CalcadaState extends RefCounted implements Trackable {
  changed = new NullarySignal();

  public multicutState = new MulticutState();
  public mergeState = new MergeState();
  public findPathState = new FindPathState();
  public pieceSplitState = new PieceSplitState();
  public zettaTraceState = new ZettaTraceState();
  public calcadaDebugState = new CalcadaDebugState();
  public overviewState = new CalcadaOverviewState();
  public proofreadSegment = new ProofreadSegment();
  public annotationTables = new CalcadaAnnotationTablesState();
  public branchId = new TrackableValue<number>(0, (x) =>
    typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : 0,
  );

  constructor() {
    super();
    this.registerDisposer(
      this.multicutState.changed.add(() => {
        this.changed.dispatch();
      }),
    );
    this.registerDisposer(
      this.mergeState.changed.add(() => {
        this.changed.dispatch();
      }),
    );
    this.registerDisposer(
      this.findPathState.changed.add(() => {
        this.changed.dispatch();
      }),
    );
    this.registerDisposer(
      this.pieceSplitState.changed.add(() => {
        this.changed.dispatch();
      }),
    );
    this.registerDisposer(
      this.calcadaDebugState.changed.add(() => this.changed.dispatch()),
    );
    this.registerDisposer(
      this.overviewState.changed.add(() => this.changed.dispatch()),
    );
    this.registerDisposer(
      this.proofreadSegment.changed.add(() => this.changed.dispatch()),
    );
    this.registerDisposer(
      this.annotationTables.changed.add(() => this.changed.dispatch()),
    );
    this.registerDisposer(
      this.zettaTraceState.changed.add(() => {
        this.changed.dispatch();
      }),
    );
    this.registerDisposer(
      this.branchId.changed.add(() => {
        this.changed.dispatch();
      }),
    );
  }

  replaceSegments(oldValues: Uint64Set, newValues: Uint64Set) {
    this.multicutState.replaceSegments(oldValues, newValues);
    this.mergeState.replaceSegments(oldValues, newValues);
    this.findPathState.replaceSegments(oldValues, newValues);
    this.pieceSplitState.replaceSegments(oldValues, newValues);
    this.zettaTraceState.replaceSegments(oldValues, newValues);
    this.calcadaDebugState.replaceSegments(oldValues, newValues);
  }

  reset() {
    this.multicutState.reset();
    this.mergeState.reset();
    this.findPathState.reset();
    this.pieceSplitState.reset();
    this.zettaTraceState.reset();
    this.calcadaDebugState.reset();
  }

  toJSON() {
    return {
      [MULTICUT_JSON_KEY]: this.multicutState.toJSON(),
      [MERGE_JSON_KEY]: this.mergeState.toJSON(),
      [FIND_PATH_JSON_KEY]: this.findPathState.toJSON(),
      [PIECE_SPLIT_JSON_KEY]: this.pieceSplitState.toJSON(),
      [ZETTA_TRACE_JSON_KEY]: this.zettaTraceState.toJSON(),
      [CALCADA_DEBUG_JSON_KEY]: this.calcadaDebugState.toJSON(),
      [CALCADA_OVERVIEW_JSON_KEY]: this.overviewState.toJSON(),
      [PROOFREAD_SEGMENT_JSON_KEY]: this.proofreadSegment.toJSON(),
      [CALCADA_BRANCH_JSON_KEY]: this.branchId.toJSON(),
      [ANNOTATION_TABLES_JSON_KEY]: this.annotationTables.toJSON(),
      [ANNOTATION_TABLES_EXCLUDED_SEGMENTS_JSON_KEY]:
        this.annotationTables.excludedSegmentsToJSON(),
    };
  }

  restoreState(x: any) {
    verifyOptionalObjectProperty(x, MULTICUT_JSON_KEY, (value) => {
      this.multicutState.restoreState(value);
    });
    verifyOptionalObjectProperty(x, MERGE_JSON_KEY, (value) => {
      this.mergeState.restoreState(value);
    });
    verifyOptionalObjectProperty(x, FIND_PATH_JSON_KEY, (value) => {
      this.findPathState.restoreState(value);
    });
    verifyOptionalObjectProperty(x, PIECE_SPLIT_JSON_KEY, (value) => {
      this.pieceSplitState.restoreState(value);
    });
    verifyOptionalObjectProperty(x, CALCADA_DEBUG_JSON_KEY, (value) => {
      this.calcadaDebugState.restoreState(value);
    });
    verifyOptionalObjectProperty(x, PROOFREAD_SEGMENT_JSON_KEY, (value) => {
      this.proofreadSegment.restoreState(value);
    });
    verifyOptionalObjectProperty(x, CALCADA_OVERVIEW_JSON_KEY, (value) => {
      this.overviewState.restoreState(value);
    });
    verifyOptionalObjectProperty(x, ZETTA_TRACE_JSON_KEY, (value) => {
      this.zettaTraceState.restoreState(value);
    });
    verifyOptionalObjectProperty(x, CALCADA_BRANCH_JSON_KEY, (value) => {
      this.branchId.restoreState(value);
    });
    verifyOptionalObjectProperty(x, ANNOTATION_TABLES_JSON_KEY, (value) => {
      this.annotationTables.restoreState(value);
    });
    verifyOptionalObjectProperty(
      x,
      ANNOTATION_TABLES_EXCLUDED_SEGMENTS_JSON_KEY,
      (value) => this.annotationTables.restoreExcludedSegments(value),
    );
  }
}

export interface SegmentSelection {
  segmentId: bigint;
  rootId: bigint;
  position: Float32Array;
  annotationReference?: AnnotationReference;
}

class MergeState extends RefCounted implements Trackable {
  changed = new NullarySignal();
  merges = new WatchableValue<MergeSubmission[]>([]);
  autoSubmit = new TrackableBoolean(false);

  constructor() {
    super();
    this.registerDisposer(this.merges.changed.add(this.changed.dispatch));
  }

  replaceSegments(oldValues: Uint64Set, newValues: Uint64Set) {
    const {
      merges: { value: merges },
    } = this;
    const newValue = newValues.size === 1 ? [...newValues][0] : undefined;
    for (const merge of merges) {
      if (merge.source && oldValues.has(merge.source.rootId)) {
        if (newValue) {
          merge.source.rootId = newValue;
        } else {
          this.reset();
          return;
        }
      }
      if (merge.sink && oldValues.has(merge.sink.rootId)) {
        if (newValue) {
          merge.sink.rootId = newValue;
        } else {
          this.reset();
          return;
        }
      }
    }
  }

  reset() {
    this.merges.value = [];
    this.autoSubmit.reset();
  }

  toJSON() {
    const { merges, autoSubmit } = this;

    const mergeToJSON = (x: MergeSubmission) => {
      const res: any = {
        [ID_JSON_KEY]: x.id,
        [LOCKED_JSON_KEY]: x.locked,
        [SINK_JSON_KEY]: segmentSelectionToJSON(x.sink),
        [SOURCE_JSON_KEY]: segmentSelectionToJSON(x.source!),
      };
      if (x.mergedRoot) {
        res[MERGED_ROOT_JSON_KEY] = x.mergedRoot.toString();
      }
      if (x.error) {
        res[ERROR_JSON_KEY] = x.error;
      }
      return res;
    };
    return {
      [MERGES_JSON_KEY]: merges.value.filter((x) => x.source).map(mergeToJSON),
      [AUTOSUBMIT_JSON_KEY]: autoSubmit.toJSON(),
    };
  }

  restoreState(x: any) {
    function restoreSubmission(obj: any): MergeSubmission {
      const mergedRoot = getOptionalUint64(obj, MERGED_ROOT_JSON_KEY);
      const id = verifyObjectProperty(obj, ID_JSON_KEY, verifyString);
      const error = verifyOptionalObjectProperty(
        obj,
        ERROR_JSON_KEY,
        verifyString,
      );
      const locked = false; // TODO(chrisj) verifyObjectProperty(obj, LOCKED_JSON_KEY, verifyBoolean);
      const sink = restoreSegmentSelection(obj[SINK_JSON_KEY]);
      const source = restoreSegmentSelection(obj[SOURCE_JSON_KEY]);
      return {
        id,
        locked,
        sink,
        source,
        mergedRoot,
        error,
      };
    }

    const submissionsValidator = (value: any) => {
      return parseArray(value, (x) => {
        return restoreSubmission(x);
      });
    };

    this.merges.value = verifyObjectProperty(
      x,
      MERGES_JSON_KEY,
      submissionsValidator,
    );
    this.autoSubmit.restoreState(
      verifyOptionalObjectProperty(x, AUTOSUBMIT_JSON_KEY, verifyBoolean),
    );
  }
}

class FindPathState extends RefCounted implements Trackable {
  changed = new NullarySignal();
  triggerPathUpdate = new NullarySignal();
  source = new TrackableValue<SegmentSelection | undefined>(
    undefined,
    (x) => x,
  );
  target = new TrackableValue<SegmentSelection | undefined>(
    undefined,
    (x) => x,
  );
  centroids = new TrackableValue<number[][]>([], (x) => x);
  precisionMode = new TrackableBoolean(true);

  constructor() {
    super();
    this.registerDisposer(
      this.source.changed.add(() => {
        this.centroids.reset();
        this.changed.dispatch();
      }),
    );
    this.registerDisposer(
      this.target.changed.add(() => {
        this.centroids.reset();
        this.changed.dispatch();
      }),
    );
    this.registerDisposer(this.centroids.changed.add(this.changed.dispatch));
  }

  get path() {
    const path: Line[] = [];
    const {
      source: { value: source },
      target: { value: target },
      centroids: { value: centroids },
    } = this;
    if (!source || !target || centroids.length === 0) {
      return path;
    }
    for (let i = 0; i < centroids.length - 1; i++) {
      const pointA = centroids[i];
      const pointB = centroids[i + 1];
      const line: Line = {
        pointA: vec3.fromValues(pointA[0], pointA[1], pointA[2]),
        pointB: vec3.fromValues(pointB[0], pointB[1], pointB[2]),
        id: "",
        type: AnnotationType.LINE,
        properties: [],
      };
      path.push(line);
    }
    const firstLine: Line = {
      pointA: source.position,
      pointB: path[0].pointA,
      id: "",
      type: AnnotationType.LINE,
      properties: [],
    };
    const lastLine: Line = {
      pointA: path[path.length - 1].pointB,
      pointB: target.position,
      id: "",
      type: AnnotationType.LINE,
      properties: [],
    };

    return [firstLine, ...path, lastLine];
  }

  replaceSegments(oldValues: Uint64Set, newValues: Uint64Set) {
    const {
      source: { value: source },
      target: { value: target },
    } = this;
    const newValue = newValues.size === 1 ? [...newValues][0] : undefined;
    const sourceChanged = !!source && oldValues.has(source.rootId);
    const targetChanged = !!target && oldValues.has(target.rootId);
    if (newValue) {
      if (sourceChanged) {
        source.rootId = newValue;
      }
      if (targetChanged) {
        target.rootId = newValue;
      }
      // don't want to fire off multiple changed
      if (sourceChanged || targetChanged) {
        if (this.centroids.value.length) {
          this.centroids.reset();
          this.triggerPathUpdate.dispatch();
        } else {
          this.changed.dispatch();
        }
      }
    } else {
      if (sourceChanged || targetChanged) {
        this.reset();
      }
    }
  }

  reset() {
    this.source.reset();
    this.target.reset();
    this.centroids.reset();
    this.precisionMode.reset();
  }

  toJSON() {
    const {
      source: { value: source },
      target: { value: target },
      centroids,
      precisionMode,
    } = this;
    return {
      [SOURCE_JSON_KEY]: source ? segmentSelectionToJSON(source) : undefined,
      [TARGET_JSON_KEY]: target ? segmentSelectionToJSON(target) : undefined,
      [CENTROIDS_JSON_KEY]: centroids.toJSON(),
      [PRECISION_MODE_JSON_KEY]: precisionMode.toJSON(),
    };
  }

  restoreState(x: any) {
    verifyOptionalObjectProperty(x, SOURCE_JSON_KEY, (value) => {
      this.source.restoreState(restoreSegmentSelection(value));
    });
    verifyOptionalObjectProperty(x, TARGET_JSON_KEY, (value) => {
      this.target.restoreState(restoreSegmentSelection(value));
    });
    verifyOptionalObjectProperty(x, CENTROIDS_JSON_KEY, (value) => {
      this.centroids.restoreState(value);
    });
    verifyOptionalObjectProperty(x, PRECISION_MODE_JSON_KEY, (value) => {
      this.precisionMode.restoreState(value);
    });
  }
}

class MulticutState extends RefCounted implements Trackable {
  changed = new NullarySignal();

  sinks = new WatchableSet<SegmentSelection>();
  sources = new WatchableSet<SegmentSelection>();

  constructor(
    public focusSegment = new TrackableValue<bigint | undefined>(
      undefined,
      (x) => x,
    ),
    public blueGroup = new WatchableValue<boolean>(false),
  ) {
    super();

    const maybeResetFocusSegemnt = () => {
      if (this.sinks.size === 0 && this.sources.size === 0) {
        this.focusSegment.value = undefined;
      }
    };

    this.registerDisposer(focusSegment.changed.add(this.changed.dispatch));
    this.registerDisposer(this.sinks.changed.add(maybeResetFocusSegemnt));
    this.registerDisposer(this.sources.changed.add(maybeResetFocusSegemnt));

    this.registerDisposer(this.blueGroup.changed.add(this.changed.dispatch));
    this.registerDisposer(this.sinks.changed.add(this.changed.dispatch));
    this.registerDisposer(this.sources.changed.add(this.changed.dispatch));
  }

  replaceSegments(oldValues: Uint64Set, newValues: Uint64Set) {
    const newValue = newValues.size === 1 ? [...newValues][0] : undefined;
    const {
      focusSegment: { value: focusSegment },
    } = this;
    if (focusSegment && oldValues.has(focusSegment)) {
      if (newValue) {
        this.focusSegment.value = newValue;
        for (const sink of this.sinks) {
          sink.rootId = newValue;
        }
        for (const source of this.sources) {
          source.rootId = newValue;
        }
        this.changed.dispatch();
      } else {
        this.reset();
      }
    }
  }

  reset() {
    this.focusSegment.reset();
    this.blueGroup.value = false;
    this.sinks.clear();
    this.sources.clear();
  }

  toJSON() {
    const { focusSegment, sinks, sources } = this;
    return {
      [FOCUS_SEGMENT_JSON_KEY]: focusSegment.toJSON()?.toString(),
      [SINKS_JSON_KEY]: [...sinks].map(segmentSelectionToJSON),
      [SOURCES_JSON_KEY]: [...sources].map(segmentSelectionToJSON),
    };
  }

  restoreState(x: any) {
    const segmentSelectionsValidator = (value: any) => {
      return parseArray(value, (x) => {
        return restoreSegmentSelection(x);
      });
    };

    verifyOptionalObjectProperty(x, FOCUS_SEGMENT_JSON_KEY, (value) => {
      this.focusSegment.restoreState(parseUint64(value));
    });
    const sinks = verifyObjectProperty(
      x,
      SINKS_JSON_KEY,
      segmentSelectionsValidator,
    );
    const sources = verifyObjectProperty(
      x,
      SOURCES_JSON_KEY,
      segmentSelectionsValidator,
    );

    for (const sink of sinks) {
      this.sinks.add(sink);
    }

    for (const source of sources) {
      this.sources.add(source);
    }
  }

  swapGroup() {
    this.blueGroup.value = !this.blueGroup.value;
  }

  get activeGroup() {
    return this.blueGroup.value ? this.sources : this.sinks;
  }

  // following three functions are used to render multicut pieces in 2d (color them red/blue)
  get segments() {
    return [...this.redSegments, ...this.blueSegments];
  }

  get redSegments() {
    return [...this.sinks]
      .filter((x) => x.segmentId !== x.rootId)
      .map((x) => x.segmentId);
  }

  get blueSegments() {
    return [...this.sources]
      .filter((x) => x.segmentId !== x.rootId)
      .map((x) => x.segmentId);
  }
}

// VoxelPoint is an integer voxel coordinate placed by the user during piece
// split. We keep these in voxel-space (after the nm → voxel conversion using
// the graph's resolution) because the backend operates in voxel-space.
type VoxelPoint = [number, number, number];

// PointEntry stores both the voxel-space integer coordinate (used in the POST
// body) and the layer-space float coordinate (used for the 3D annotation
// marker shown in the viewer). The layer-space form is also persisted to JSON
// so reloads keep the markers exactly where they were placed.
interface PointEntry {
  voxel: VoxelPoint;
  layer: [number, number, number];
  // The piece (super-voxel) the point was placed on, and whether it was placed
  // in a 2D cross-section (exact voxel) or a 3D mesh view (backend snaps to the
  // nearest in-piece voxel).
  pieceId: bigint;
  origin: "2d" | "3d";
  // Set only on points the split placed itself, naming the side it put them on.
  // Absent on a point the proofreader placed.
  artificialColor?: "blue" | "red";
}

const PIECE_SPLIT_BLUE_KEY = "blue";
const PIECE_SPLIT_RED_KEY = "red";
const PIECE_SPLIT_USE_IMAGE_KEY = "useImage";
const PIECE_SPLIT_BRIGHTNESS_WEIGHT_KEY = "brightnessWeight";
// Mirrors the server's default and bound for brightness_weight.
const DEFAULT_BRIGHTNESS_WEIGHT = 10;
const MIN_BRIGHTNESS_WEIGHT = 1;
const MAX_BRIGHTNESS_WEIGHT = 20;
const BRIGHTNESS_WEIGHT_STEP = 1;
const PIECE_SPLIT_Z_IMAGE_DISCOUNT_KEY = "zImageDiscount";
// Mirrors the server's default and bounds for z_image_discount.
const DEFAULT_Z_IMAGE_DISCOUNT = 0;
const MAX_Z_IMAGE_DISCOUNT = 1;
const Z_IMAGE_DISCOUNT_STEP = 0.05;

// How the server prices the voxel min-cut. A field left undefined takes the
// server's own default.
interface CutPricing {
  useImage: boolean;
  brightnessWeight?: number;
  zImageDiscount?: number;
}

// PieceSplitState holds the working state of the point-driven piece split tool:
// the two coloured point lists and the active colour. The focused segment is not
// held here — it is derived from the points' current root when needed, so it can
// never go stale against the graph.
class PieceSplitState extends RefCounted implements Trackable {
  changed = new NullarySignal();

  blueGroup = new WatchableValue<boolean>(true);
  bluePoints = new WatchableValue<PointEntry[]>([]);
  redPoints = new WatchableValue<PointEntry[]>([]);
  // Price the cut from the EM image (dark membranes cheap to cut). Off by
  // default: the image volume is then never read, which makes the split
  // several seconds faster; the cut runs on geometry and the data term alone.
  useImage = new WatchableValue<boolean>(false);
  // How far the cut may leave the midpoint between the points to follow a dark
  // boundary: the image's weight against the pull toward that midpoint. Only
  // advanced mode offers it; otherwise every cut uses the default.
  brightnessWeight = new WatchableValue<number>(DEFAULT_BRIGHTNESS_WEIGHT);
  // How much cheaper a cut between z slices is than the image says. An object
  // running obliquely through z leaves its boundary between slices, so the cut
  // there has to cross bright voxels. Advanced mode only, like the weight.
  zImageDiscount = new WatchableValue<number>(DEFAULT_Z_IMAGE_DISCOUNT);
  // Whether the Cut tool is open. Session-only, never serialised: the point
  // markers belong to the act of cutting, so nothing should draw them once the
  // tool is put down.
  active = new WatchableValue<boolean>(false);
  // Step the split one stage at a time instead of running it whole. Session
  // only: it is a way of working, not part of the cut being described, and a
  // saved state that reopened in advanced mode would surprise.
  advanced = new WatchableValue<boolean>(false);
  // Off keeps the points through Apply, so one cut can be undone and re-run
  // with other settings. Advanced mode only; session only, like advanced.
  clearPointsAfterApply = new WatchableValue<boolean>(true);
  // Points the last step placed. Session only and never serialised: they are
  // derived from the graph, so a saved state that restored them could restore
  // points the graph no longer justifies.
  artificialPoints = new WatchableValue<PointEntry[]>([]);

  constructor() {
    super();
    const reemit = () => this.changed.dispatch();
    this.registerDisposer(this.blueGroup.changed.add(reemit));
    this.registerDisposer(this.bluePoints.changed.add(reemit));
    this.registerDisposer(this.redPoints.changed.add(reemit));
    this.registerDisposer(this.useImage.changed.add(reemit));
    this.registerDisposer(this.brightnessWeight.changed.add(reemit));
    this.registerDisposer(this.zImageDiscount.changed.add(reemit));
    this.registerDisposer(this.advanced.changed.add(reemit));
    this.registerDisposer(this.artificialPoints.changed.add(reemit));
  }

  get cutPricing(): CutPricing {
    return {
      useImage: this.useImage.value,
      brightnessWeight: this.advanced.value
        ? this.brightnessWeight.value
        : DEFAULT_BRIGHTNESS_WEIGHT,
      zImageDiscount: this.advanced.value
        ? this.zImageDiscount.value
        : DEFAULT_Z_IMAGE_DISCOUNT,
    };
  }

  reset() {
    this.blueGroup.value = true;
    this.bluePoints.value = [];
    this.redPoints.value = [];
    this.artificialPoints.value = [];
  }

  swapGroup() {
    this.blueGroup.value = !this.blueGroup.value;
  }

  // Returns a *new* array — callers should not mutate the existing value array.
  addPoint(p: PointEntry) {
    if (this.blueGroup.value) {
      this.bluePoints.value = [...this.bluePoints.value, p];
    } else {
      this.redPoints.value = [...this.redPoints.value, p];
    }
  }

  removePoint(group: "blue" | "red", index: number) {
    const src = group === "blue" ? this.bluePoints : this.redPoints;
    if (index < 0 || index >= src.value.length) return;
    const next = [...src.value];
    next.splice(index, 1);
    src.value = next;
    // Removing the last point releases the focus segment implicitly: with no
    // points left there is nothing to derive a focus from.
  }

  // replaceSegments mirrors the contract of MulticutState.replaceSegments. Points
  // are voxel-space and their pieces outlive a re-rooting, and the focus is
  // derived from them rather than stored, so an external merge or split needs no
  // fixup here — the focus follows the segment on its own.
  replaceSegments(_oldValues: Uint64Set, _newValues: Uint64Set) {}

  toJSON() {
    return {
      [PIECE_SPLIT_BLUE_KEY]: this.bluePoints.value.map(entryToJSON),
      [PIECE_SPLIT_RED_KEY]: this.redPoints.value.map(entryToJSON),
      [PIECE_SPLIT_USE_IMAGE_KEY]: this.useImage.value ? true : undefined,
      [PIECE_SPLIT_BRIGHTNESS_WEIGHT_KEY]:
        this.brightnessWeight.value === DEFAULT_BRIGHTNESS_WEIGHT
          ? undefined
          : this.brightnessWeight.value,
      [PIECE_SPLIT_Z_IMAGE_DISCOUNT_KEY]:
        this.zImageDiscount.value === DEFAULT_Z_IMAGE_DISCOUNT
          ? undefined
          : this.zImageDiscount.value,
    };
  }

  restoreState(x: any) {
    // A "focusRootId" from an older state is intentionally ignored: it is now
    // derived from the points.
    verifyOptionalObjectProperty(x, PIECE_SPLIT_BLUE_KEY, (value) => {
      this.bluePoints.value = parseArray(value, parseEntry);
    });
    verifyOptionalObjectProperty(x, PIECE_SPLIT_RED_KEY, (value) => {
      this.redPoints.value = parseArray(value, parseEntry);
    });
    verifyOptionalObjectProperty(x, PIECE_SPLIT_USE_IMAGE_KEY, (value) => {
      this.useImage.value = verifyBoolean(value);
    });
    verifyOptionalObjectProperty(
      x,
      PIECE_SPLIT_BRIGHTNESS_WEIGHT_KEY,
      (value) => {
        this.brightnessWeight.value = Math.min(
          verifyFinitePositiveFloat(value),
          MAX_BRIGHTNESS_WEIGHT,
        );
      },
    );
    verifyOptionalObjectProperty(
      x,
      PIECE_SPLIT_Z_IMAGE_DISCOUNT_KEY,
      (value) => {
        this.zImageDiscount.value = Math.min(
          verifyFiniteNonNegativeFloat(value),
          MAX_Z_IMAGE_DISCOUNT,
        );
      },
    );
  }
}

const VOXEL_KEY = "voxel";
const LAYER_KEY = "layer";

function entryToJSON(e: PointEntry) {
  return {
    [VOXEL_KEY]: e.voxel,
    [LAYER_KEY]: e.layer,
    piece_id: e.pieceId.toString(),
    origin: e.origin,
  };
}

function parseEntry(value: any): PointEntry {
  // Tolerate the older JSON shape that stored just a voxel triplet at the top
  // level — fall back to using it for both fields so reloads from earlier
  // sessions don't lose data.
  if (Array.isArray(value)) {
    const arr = parseFixedLengthArray(
      [0, 0, 0] as VoxelPoint,
      value,
      verifyInt,
    );
    return {
      voxel: arr,
      layer: [arr[0], arr[1], arr[2]],
      pieceId: 0n,
      origin: "2d",
    };
  }
  const voxel = verifyObjectProperty(value, VOXEL_KEY, (v) =>
    parseFixedLengthArray([0, 0, 0] as VoxelPoint, v, verifyInt),
  );
  const layer = verifyObjectProperty(value, LAYER_KEY, (v) =>
    parseFixedLengthArray(
      [0, 0, 0] as [number, number, number],
      v,
      verifyFiniteFloat,
    ),
  );
  let pieceId = 0n;
  if (value.piece_id !== undefined) {
    pieceId = parseUint64(value.piece_id);
  }
  const origin: "2d" | "3d" = value.origin === "3d" ? "3d" : "2d";
  return { voxel, layer, pieceId, origin };
}

/**
 * Zoom the 3D view onto what lies between two global points.
 *
 * Recentring alone leaves the target a few pixels wide at a zoom that fits a
 * whole neuron, which is not a view anyone can judge from. Only the 3D panel is
 * touched: the slice panels are where a proofreader sets a working scale and
 * keeps it, and yanking that around on every step would cost more than it
 * gives.
 */
function framePerspective(
  layer: SegmentationUserLayer,
  pointA: ArrayLike<number>,
  pointB: ArrayLike<number>,
) {
  for (const panel of layer.manager.root.display.panels) {
    if (!(panel instanceof PerspectivePanel)) continue;
    const { navigationState } = panel;
    navigationState.zoomFactor.value = framingZoom(
      pointA,
      pointB,
      navigationState.displayDimensionRenderInfo.value,
    );
    return;
  }
}

/**
 * Binds a mode's keys for as long as the returned object lives.
 *
 * The same binder a tool activation uses, but scoped to the mode, so the keys
 * keep working while merge or cut holds the active-tool slot. That binder only
 * reaches the data panels, so the keys went dead the moment focus moved to the
 * side panel — a proofreader who had just clicked a segment in the list had to
 * click back onto the image before an arrow did anything. A document-level
 * binder covers the rest of the viewer; it steps aside over a data panel so
 * the two never both fire, and KeyboardEventBinder already ignores keys typed
 * into form fields.
 */
function bindModeInputs(
  layer: SegmentationUserLayer,
  inputEventMap: EventActionMap,
  handlers: Record<string, (event: ActionEvent<unknown>) => void>,
): RefCounted {
  const bindings = new RefCounted();
  layer.toolBinder.globalBinder.inputEventMapBinder(inputEventMap, bindings);
  const documentKeys = bindings.registerDisposer(
    new KeyboardEventBinder(document, inputEventMap),
  );
  documentKeys.shouldIgnore = (event: KeyboardEvent) =>
    (event.target as HTMLElement | null)?.closest?.(
      ".neuroglancer-rendered-data-panel",
    ) != null;
  for (const [action, handler] of Object.entries(handlers)) {
    bindings.registerDisposer(
      registerActionListener(window, action, (event: ActionEvent<unknown>) => {
        event.stopPropagation();
        handler(event);
      }),
    );
  }
  return bindings;
}

const PAST_TIME_MESSAGE =
  "Not available at a past time: it would use or change the live graph. Clear the time first.";
const TRACE_IDLE_STATUS = "Press T to start a trace";
const TRACE_END_CHECKING_STATUS = "Checking around the trace end…";
// The undo mark of an endpoint written before any graph edit.
const NO_GRAPH_EDIT = Symbol("no graph edit");
const PICK_SEGMENT_MESSAGE = "Ctrl+click the segment to proofread in a 2D view";
const SPHERE_OFF_SEGMENT_MESSAGE = "Place the sphere on the selected segment.";
const SEGMENT_NOT_FOUND_MESSAGE =
  "The selected segment is not on this branch — select it again.";
const NO_SEGMENT_STATUS = "No segment selected";
const SEGMENT_PICK_IN_2D_MESSAGE = "Select the segment in a 2D view.";
const MESSAGE_DURATION_MS = 4000;

// + / − in every trace and detection map, each map with actions of its own,
// all ending in stepPlusMinus. Two maps can be bound at once (aiming over a
// trace, or with detection on) and each has a document binder, so one press
// can arrive more than once; the press itself, the action's detail, is what
// is counted. The keys are the brush's own (the edit session's sizeIncrease /
// sizeDecrease defaults), deliberately rather than a second vocabulary for the
// gesture.
// Which keys the strip shows when modes overlap: aiming is the narrowest, and an
// edit tool (priority 1) yields to all of them.
const SPLIT_DETECTION_MODE_PRIORITY = 2;
let traceModeInstances = 0;
let splitDetectionModeInstances = 0;
const TRACE_MODE_PRIORITY = 3;
const TRACE_END_MODE_PRIORITY = 4;
const TRACE_AIM_MODE_PRIORITY = 5;

const steppedPresses = new WeakSet<object>();

function plusMinusHandlers(mode: string, state: ZettaTraceState) {
  const step = (direction: 1 | -1) => (event: ActionEvent<unknown>) => {
    const press = event.detail;
    if (typeof press === "object" && press !== null) {
      if (steppedPresses.has(press)) return;
      steppedPresses.add(press);
    }
    state.stepPlusMinus(direction);
  };
  return { [`${mode}-plus`]: step(1), [`${mode}-minus`]: step(-1) };
}

// A merge is not instantly visible to a read that lands on another replica, so
// the enlarged segment can come back empty for a moment. Asking the server for
// a consistent read fixes that but measures 10x slower on this dataset
// (1.2s -> 13s), which is unusable between swipes. Retrying an empty result
// costs nothing in the common case.
const EMPTY_RETRY_DELAYS_MS = [300, 700, 1500];

/**
 * Drives the debug overlay: fetching each visible segment's piece graph, tinting
 * every piece distinctly and drawing a line per edge.
 *
 * Like the trace, this lives on the GraphConnection rather than in a tool: the
 * whole point of looking at a segment's pieces is to then act on them, and a
 * tool activation would be torn down the moment the proofreader picked up merge
 * or cut, taking the overlay with it.
 */

class CalcadaDebugSession extends RefCounted {
  readonly changed = new NullarySignal();
  private priorBaseSegmentHighlighting = false;
  private priorHighlightColor: vec4 | undefined;
  private priorHideSegmentZero = false;
  private saved = false;
  // Read by CalcadaDebugTab, which is where this is shown. Kept on the session
  // rather than in the tab because a tab is built lazily and thrown away when
  // the panel switches, while the mode's state outlives both.
  private statusText = "Select a segment to debug it";
  // Selecting a segment fires once per id, and showing a segment made of many
  // pieces fires once per piece; refetching on each would be a burst of whole
  // -segment queries for one user action.
  private readonly refetch = this.registerCancellable(
    debounce(() => void this.enter(), 150),
  );
  private watchingSelection: RefCounted | undefined;
  // One entry per SELECTED id, keyed by what was asked for rather than by the
  // root it resolved to: deselecting a segment then has nothing to refetch, and
  // the ids that stayed selected are served from here.
  private readonly graphCache = new Map<bigint, RootDebugGraph>();
  // A refresh landing after the mode was switched off would repaint an overlay
  // nothing is going to clear.
  private fetchToken = 0;
  // Which layer over this graph is on screen. Debug is a mode on the graph, but
  // it is run by one layer.
  private readonly shownLayer: WatchableValueInterface<SegmentationUserLayer>;
  private engaged = false;

  constructor(
    private connection: GraphConnection,
    private layer: SegmentationUserLayer,
    private state: CalcadaDebugState,
  ) {
    super();
    this.shownLayer = activeCalcadaLayer(layer, this);
    this.registerDisposer(this.shownLayer.changed.add(() => this.syncMode()));
    this.registerDisposer(state.active.changed.add(() => this.syncMode()));
    this.registerDisposer(
      state.graphEdited.add(() => {
        // An edit rewrites the very piece ids the cache holds. Drop them
        // whatever this layer is doing — a layer brought back on screen must
        // not paint from a cache the edit invalidated — but only refetch when
        // the layer is the one being looked at.
        this.graphCache.clear();
        if (this.engaged) void this.enter();
      }),
    );
    this.syncMode();
    this.registerDisposer(() => this.exit());
  }

  private get segmentsState() {
    return this.layer.displayState.segmentationGroupState.value;
  }

  private saveDisplayState() {
    if (this.saved) return;
    const { displayState } = this.layer;
    this.priorBaseSegmentHighlighting =
      displayState.baseSegmentHighlighting.value;
    this.priorHighlightColor = displayState.highlightColor.value;
    this.priorHideSegmentZero = displayState.hideSegmentZero.value;
    this.saved = true;
  }

  private restoreDisplayState() {
    if (!this.saved) return;
    const { displayState } = this.layer;
    displayState.baseSegmentHighlighting.value =
      this.priorBaseSegmentHighlighting;
    displayState.highlightColor.value = this.priorHighlightColor;
    displayState.hideSegmentZero.value = this.priorHideSegmentZero;
    this.saved = false;
  }

  // Turning the mode on is not the same as having something to draw: the panel
  // goes up immediately and the overlay follows whatever gets selected, so the
  // mode can be armed before picking a segment.
  private enterMode() {
    // Reveal on entering, not on the first successful paint: with nothing
    // selected the paint returns early, and the mode would then be on with
    // nothing anywhere on screen to say so.
    this.selectLayerPanelTab("calcada-debug");
    const watcher = new RefCounted();
    watcher.registerDisposer(
      this.segmentsState.visibleSegments.changed.add(() => this.refetch()),
    );
    this.layer.toolBinder.globalBinder.inputEventMapBinder(
      CALCADA_DEBUG_INPUT_EVENT_MAP,
      watcher,
    );
    watcher.registerDisposer(
      registerActionListener(
        window,
        "calcada-debug-toggle-piece",
        (event: ActionEvent<unknown>) => {
          // Only swallow the gesture when the mode actually acts on it. Debug
          // sits alongside whatever else the proofreader is doing, and taking
          // every double-click leaves them unable to select a segment the mode
          // knows nothing about — with nothing on screen to say why.
          if (this.toggleUnderCursor()) event.stopPropagation();
        },
      ),
    );
    this.watchingSelection = watcher;
    void this.enter();
  }

  /**
   * Double-click on the segmentation. A segment that is not on screen yet is
   * brought in — that is the gesture for adding one to the comparison — and
   * only once it is does the same gesture start acting on its individual
   * pieces. Removing a segment stays with the Seg. tab, so this gesture can
   * never take one away by surprise.
   *
   * Returns whether the mode acted. A piece it is not drawing is none of its
   * business: hiding that mesh does nothing anybody can see, and swallowing
   * the gesture to do it stops the segment being selected at all.
   */
  private toggleUnderCursor(): boolean {
    const selection = this.layer.displayState.segmentSelectionState;
    const piece = selection.baseValue;
    if (piece === undefined || piece === null || piece === 0n) return false;
    const { visibleSegments } = this.segmentsState;
    const segment = selection.hasSelectedSegment
      ? selection.selectedSegment
      : undefined;
    if (
      segment !== undefined &&
      !visibleSegments.has(segment) &&
      !visibleSegments.has(piece)
    ) {
      visibleSegments.add(segment);
      return true;
    }
    if (!this.isDebuggedPiece(piece)) return false;
    this.connection.togglePieceMesh(piece);
    return true;
  }

  /** Whether the overlay is drawing this piece, and so has a mesh to toggle. */
  private isDebuggedPiece(piece: bigint): boolean {
    for (const graph of this.graphCache.values()) {
      if (graph.pieces.some((p) => p.id === piece)) return true;
    }
    return false;
  }

  private async enter() {
    const selected = [...this.segmentsState.visibleSegments];
    if (selected.length === 0) {
      this.clearOverlay();
      this.setStatus("Select a segment to debug it");
      return;
    }
    const capped = selected.slice(0, DEBUG_MAX_ROOTS);
    const wanted = new Set(capped);
    for (const cached of this.graphCache.keys()) {
      if (!wanted.has(cached)) this.graphCache.delete(cached);
    }
    const missing = capped.filter((id) => !this.graphCache.has(id));
    const token = ++this.fetchToken;
    try {
      if (missing.length > 0) {
        const timestamp = this.segmentsState.timestamp.value ?? 0;
        const branchId = this.connection.graph.branchId.value;
        const fetched = await Promise.all(
          missing.map((id) =>
            this.connection.graph.graphServer.debugGraph(
              id,
              timestamp,
              branchId,
            ),
          ),
        );
        // engaged, not state.active: a fetch in flight when the layer goes off
        // screen would otherwise land and paint an overlay nobody can see.
        if (token !== this.fetchToken || !this.engaged) return;
        missing.forEach((id, i) => this.graphCache.set(id, fetched[i]));
      }
      const graphs = capped
        .map((id) => this.graphCache.get(id))
        .filter((graph): graph is RootDebugGraph => graph !== undefined);
      if (token !== this.fetchToken || !this.engaged) return;
      // Two selected ids can resolve to one segment -- a click that landed on a
      // piece, or two pieces of the same root -- so the roots are taken from
      // what the server resolved, not from what was asked for.
      const roots = [...new Set(graphs.map((graph) => graph.rootId))];
      this.paint(roots, mergeDebugGraphs(graphs));
      if (selected.length > capped.length) {
        this.setStatus(
          `${this.status} \u2014 first ${DEBUG_MAX_ROOTS} of ` +
            `${selected.length} selected`,
        );
      }
    } catch (e: unknown) {
      if (token !== this.fetchToken) return;
      // A failed fetch leaves the mode on: the usual cause is a segment that an
      // edit has just superseded, and switching the mode off would make the
      // next selection need two keypresses instead of one.
      this.setStatus(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private paint(roots: bigint[], graph: DebugGraph) {
    const { displayState } = this.layer;
    const { segmentsState } = this;
    this.saveDisplayState();

    const colors = new Map<bigint, bigint>();
    const centerById = new Map<bigint, [number, number, number]>();
    let owned = 0;
    let bboxAnchored = 0;
    for (const piece of graph.pieces) {
      centerById.set(piece.id, piece.center);
      if (piece.anchor === "bbox") bboxAnchored++;
      if (piece.external) continue;
      colors.set(
        piece.id,
        DEBUG_PIECE_PALETTE[owned % DEBUG_PIECE_PALETTE.length],
      );
      owned++;
    }

    // What a segment looked like before the mode recoloured its pieces. Reading
    // the colour off the root rather than a piece is what makes it the pre-D
    // colour: the temporary stated colours applied below are keyed by piece.
    const segmentColor = new Map<bigint, number>();
    const colorOfRoot = (root: bigint) => {
      let packed = segmentColor.get(root);
      if (packed === undefined) {
        // getBaseObjectColor writes into a shared scratch buffer typed as a
        // plain Float32Array; packColor wants a vec3, and the first three
        // components are exactly that.
        const rgb = getBaseObjectColor(displayState, root);
        packed = packColor(vec3.fromValues(rgb[0], rgb[1], rgb[2]));
        segmentColor.set(root, packed);
      }
      return packed;
    };

    const { lines, undrawable } = debugEdgeLines(
      graph,
      colorOfRoot,
      packColor(WHITE_COLOR),
    );
    this.connection.setDebugEdges(
      lines.map(
        ({ from, to, color }): Line => ({
          pointA: vec3.fromValues(...from),
          pointB: vec3.fromValues(...to),
          id: "",
          type: AnnotationType.LINE,
          properties: [color],
        }),
      ),
    );
    this.connection.setDebugPieces(roots[0], colors, centerById);

    // Piece view: 2D hover picks out a single piece and MeshLayer colours each
    // fragment separately. Both are display-only and restored on exit.
    displayState.baseSegmentHighlighting.value = true;
    displayState.highlightColor.value = BLUE_COLOR_HIGHTLIGHT;
    displayState.hideSegmentZero.value = false;

    resetTemporaryVisibleSegmentsState(segmentsState);
    displayState.tempSegmentStatedColors2d.value.clear();
    displayState.tempSegmentDefaultColor2d.value = undefined;
    segmentsState.useTemporaryVisibleSegments.value = true;
    segmentsState.useTemporarySegmentEquivalences.value = true;
    for (const root of roots) segmentsState.temporaryVisibleSegments.add(root);
    for (const [piece, color] of colors) {
      // Skip the ones already hidden, colour included: a refetch on a selection
      // change would otherwise put every hidden piece back on screen, and the
      // colour alone is enough to do that.
      if (this.connection.pieceMeshHidden(piece)) continue;
      segmentsState.temporaryVisibleSegments.add(piece);
      displayState.tempSegmentStatedColors2d.value.set(piece, color);
    }
    displayState.useTempSegmentStatedColors2d.value = true;

    this.changed.dispatch();

    this.setStatus(
      `${roots.length} segment(s), ${graph.pieces.length} pieces, ` +
        `${graph.edges.length} edges` +
        (undrawable > 0 ? `, ${undrawable} not drawable` : "") +
        (bboxAnchored > 0
          ? `, ${bboxAnchored} on bbox centre (no rep point)`
          : ""),
    );
  }

  // Drops everything the overlay draws but leaves the mode armed.
  private clearOverlay() {
    this.fetchToken++;
    const { displayState } = this.layer;
    this.connection.clearDebugEdges();
    this.connection.setDebugPieces(undefined, undefined);
    resetTemporaryVisibleSegmentsState(this.segmentsState);
    displayState.useTempSegmentStatedColors2d.value = false;
    displayState.tempSegmentStatedColors2d.value.clear();
    displayState.tempSegmentDefaultColor2d.value = undefined;
    this.restoreDisplayState();
    this.changed.dispatch();
  }

  private exit() {
    this.refetch.cancel();
    this.watchingSelection?.dispose();
    this.watchingSelection = undefined;
    this.clearOverlay();
    this.selectLayerPanelTab("segments", "calcada-debug");
  }

  // Both read by CalcadaDebugTab: the mode has no on-screen presence of its own
  // any more, so the tab is where it says what it is doing.
  get active() {
    return this.engaged;
  }

  get status() {
    return this.statusText;
  }

  private setStatus(text: string) {
    this.statusText = text;
    this.changed.dispatch();
  }

  /**
   * Runs the mode on the layer that is on screen, and only there.
   *
   * A connection, a session and a window-level D listener exist per calcada
   * layer, and subsource activation ignores visibility — so a graph opened as
   * main plus two branches answers one D press with three sessions. All three
   * painted a banner, each reporting its own layer's counts and none saying
   * which layer it spoke for, and the status list stacked them until there was
   * nothing left to work in. All three also fetched: whole-segment debug graphs
   * for layers nobody was looking at, refetched on every edit anyone made.
   *
   * Engaging on the shown layer alone fixes both. A layer brought back on
   * screen fetches then, which is the first moment its overlay can be seen.
   */
  private syncMode() {
    // The visibility term is not redundant: activeCalcadaLayer falls back to the
    // layer it was asked about when no layer over the graph is on screen, so
    // with every layer hidden each session would name itself and all of them
    // would engage at once — the exact per-layer duplication this avoids.
    const want =
      this.state.active.value &&
      this.shownLayer.value === this.layer &&
      this.layer.managedLayer.visible;
    if (want === this.engaged) return;
    this.engaged = want;
    if (want) {
      // Before entering, so the tab exists to be selected — and so the mode is
      // visible from the moment it is switched on. The fetch that fills the tab
      // can take seconds, and a segment has to be selected before there is
      // anything to fetch at all; until then this is the only sign the mode is
      // on. Leaving it hidden until pieces arrive is what made D look dead.
      this.connection.debugTabHidden.value = false;
      this.enterMode();
    } else {
      this.exit();
    }
  }

  // Shows a tab, optionally only when the panel is currently on another named
  // one — so leaving debug mode returns to Segments without hijacking a panel
  // the proofreader has moved elsewhere.
  private selectLayerPanelTab(id: string, onlyIfCurrent?: string) {
    for (const panel of this.layer.panels.panels) {
      if (!panel.tabs.includes(id)) continue;
      if (
        onlyIfCurrent !== undefined &&
        panel.selectedTab.value !== onlyIfCurrent
      ) {
        return;
      }
      panel.selectedTab.value = id;
      return;
    }
  }
}

// The server walks history per root; it refuses more than this at once.
const LATEST_ROOTS_BATCH = 200;

// A branch that cannot be read is a branch with no children, not a failed
// merge: the merge has already happened by the time this is awaited.
function childrenOrNone(
  read: Promise<EdgeCandidate[]>,
): Promise<EdgeCandidate[]> {
  return read.catch(() => []);
}

/** Whether a candidate is bound to any of these pieces, on either end. */
function namesAny(candidate: EdgeCandidate, pieces: ReadonlySet<bigint>) {
  return (
    pieces.has(candidate.partnerPieceId) || pieces.has(candidate.selfPieceId)
  );
}

const FILTER_INPUT_DEBOUNCE_MS = 400;

/**
 * Drives Zetta Trace: fetching candidates for the seed segment, drawing the
 * one under review, and applying the proofreader's verdict.
 *
 * This lives on the GraphConnection rather than in a tool because the trace has
 * to survive the user picking up the merge or cut tool mid-review — a tool
 * activation would be torn down at that moment, taking the seed and the
 * candidate list with it. The keys are bound for as long as the mode is on,
 * over whatever tool happens to be active.
 */
const GRAPH_TRUNCATED_MESSAGE_MS = 6000;
const FILTER_DRAFTS_STORAGE_KEY = "calcada-filter-drafts";

/** Neighbour counts from a cut-short graph can only be too low; say so. */
function warnIfGraphTruncated(pieceGraph: PieceGraphContextCache) {
  if (!pieceGraph.truncated) return;
  StatusMessage.showTemporaryMessage(
    "The piece graph was cut short — neighbour conditions saw only part of it",
    GRAPH_TRUNCATED_MESSAGE_MS,
  );
}

class ZettaTraceSession extends RefCounted {
  // The panel reads these; it re-renders on `changed`.
  readonly changed = new NullarySignal();
  status = TRACE_IDLE_STATUS;
  // What the viewer overlay announces; unset while a candidate is on screen.
  notice: TraceNotice | undefined;
  current: EdgeCandidate | undefined;
  remaining = 0;

  // The seed's own piece. Root ids die on every merge and cut; this does not,
  // so it is what the trace re-resolves itself from afterwards.
  private seedPieceId: bigint | undefined;
  // The newest edit made before the current seed: undo stops above it.
  private undoFloor: UndoableEdit | undefined;
  // Ordered depth-first: accepting a candidate puts the segment it merged at
  // the head, so its own candidates come before anything the seed offered.
  private pool: PoolEntry[] = [];
  private currentDepth = 0;
  private clock: DecisionClock | undefined;
  private readonly onVisibilityChange = () => {
    this.clock?.setHidden(document.hidden);
  };
  // Candidates accepted this session, newest last, so an undo can offer the top
  // one again and take its line out of the accepted candidates table.
  private readonly acceptedLines: AcceptedLines;
  // Rejections and skips both land here so neither comes back this session.
  // Skips are memory-only by design: they mean "not now", and a proofreader
  // starting a fresh session should see them again.
  private decided = new Set<bigint>();
  private savedVisible: bigint[] = [];
  private savedSelected: bigint[] = [];
  // A merge is not instant, and a candidate that has not visibly changed
  // invites a second press that would submit the same merge twice.
  private busy = false;
  // Re-seeding while a fetch is in flight would otherwise let the older
  // response land last and repopulate the list for the previous segment.
  private fetchToken = 0;
  // Not fetchToken: a filter reload mid-merge must not drop its end check.
  private traceGeneration = 0;
  private graphToken = 0;
  private graphFailed = false;
  // The candidate last put on screen, so one that comes back after waiting on
  // the graph does not move the camera again.
  private shownLineId: bigint | undefined;
  private annotationIds: string[] = [];
  // The current partner's own candidates: warmed for the accept branch, and
  // read for the merge it would rather make elsewhere.
  private partnerCandidates:
    | { root: bigint; fetched: Promise<EdgeCandidate[]> }
    | undefined;
  private bindings: RefCounted | undefined;
  private aimBindings: RefCounted | undefined;
  // Role segments the proofreader toggled "off": they stay visible but faint
  // rather than disappearing, so the comparison never loses a side.
  private readonly dimmed = new Set<bigint>();
  // Roots this session's edits retired. Exiting must not put them back on
  // screen: they no longer exist in the graph, and the segment that replaced
  // them is already visible.
  private readonly retired = new RetiredRoots();
  // Roots cuts made during this trace: shown alongside the roles when the
  // proofreader keeps the parts of a split on screen.
  private readonly splitParts = new Set<bigint>();
  // Detection's points on the seed's and the candidate's segments, when asked.
  private readonly splitPoints: TraceSplitPoints;
  private priorUseTempSegmentStatedColors2d = false;
  private reassertingRoleColors = false;
  // After each accept or reject: either the place goes on, or the prompt asks
  // whether the neuron ends there.
  private readonly endController: TraceEndController;
  private readonly endPromptOpen = new WatchableValue(false);
  readonly endSphere = new WatchableValue<EndSphere | undefined>(undefined);
  readonly endInQuestion = new WatchableValue(false);
  private framedEndPoint: Float32Array | undefined;
  // What the end check found to go on with; shown even below the filters,
  // since look deeper finds exactly that.
  private continuationLineId: bigint | undefined;
  // A just-placed sphere with nothing passing in it asks for an end at its
  // centre, once; after that, running out is the usual empty notice. Kept
  // until the first pick, which may wait for the piece graph.
  private seedEndPending = false;
  readonly endActions: TraceEndActions = {
    certain: () => this.endController.answer("certain"),
    uncertain: () => this.endController.answer("uncertain"),
    deeper: () => void this.endController.deeper(),
    back: () => void this.endController.back(),
    shrink: () => void this.endController.shrink(),
    grow: () => void this.endController.grow(),
  };

  constructor(
    private connection: GraphConnection,
    private layer: SegmentationUserLayer,
    private state: ZettaTraceState,
    private segmentSession: ProofreadSegmentSession,
  ) {
    super();
    this.acceptedLines = new AcceptedLines(
      {
        write: (branchId, row) =>
          connection.acceptedCandidates.write(branchId, row),
        remove: (branchId, rowId) =>
          connection.acceptedCandidates.remove(branchId, rowId),
      },
      (message) =>
        StatusMessage.showTemporaryMessage(message, MESSAGE_DURATION_MS),
    );
    // A trace belongs to the segment it started on.
    this.registerDisposer(
      segmentSession.segment.piece.changed.add(() => this.clearSeed()),
    );
    this.splitPoints = new TraceSplitPoints({
      fetchOverview: (root) =>
        this.graphServer.fetchCandidateOverview(root, {
          branchId: this.branchId,
          minPieceVoxels: state.minPieceVoxels.value,
          rejectedBy: state.rejectedBy.value,
        }),
      passesOn: async (pieces) => {
        const { pieceGraph } = connection;
        const filter = currentCandidateFilter(state);
        await pieceGraph.fill((graph) => {
          const passes = piecesPassing(pieces, filter, graph);
          for (const piece of pieces) {
            if (piece.candidateCount > 0) passes(piece);
          }
        });
        return piecesPassing(pieces, filter, pieceGraph);
      },
      draw: (points) => connection.setSplitErrorPoints(points),
      reportError: (e) =>
        StatusMessage.showTemporaryMessage(
          `Could not score for split error points: ${e}`,
          MESSAGE_DURATION_MS,
        ),
    });
    this.registerDisposer(() => this.splitPoints.clear());
    this.endController = new TraceEndController({
      fetchAround: (seedRoot, center, radiusNm) => {
        const semiAxes = traceSphereSemiAxes(
          radiusNm,
          layer.manager.root.coordinateSpace.value,
        );
        if (semiAxes === undefined) {
          return Promise.reject(
            new Error("the layer's coordinate space is unusable"),
          );
        }
        return this.fetchInSphere(seedRoot, center, semiAxes);
      },
      insideEndSphere: (point, center, radiusNm) => {
        const semiAxes = traceSphereSemiAxes(
          radiusNm,
          layer.manager.root.coordinateSpace.value,
        );
        return (
          semiAxes !== undefined && pointInsideSphere(point, center, semiAxes)
        );
      },
      verdict: (threshold) => this.endCheckVerdicts(threshold),
      fillGraph: async (candidates, threshold) => {
        await connection.pieceGraph.fill((graph) => {
          const verdict = this.endCheckVerdicts(threshold, graph);
          for (const candidate of candidates) verdict(candidate);
        });
      },
      startThreshold: () =>
        scoreFloor(state.filter.value, state.scoreRange.value),
      radiusNm: () => state.endRadiusNm.value,
      seedRoot: () => state.seedRoot.value,
      decided: () => this.decided,
      branchId: () => this.branchId,
      write: (row, branchId) => connection.traceEndpoints.write(branchId, row),
      remove: (rowId, status, branchId) =>
        connection.traceEndpoints.remove(branchId, status, rowId),
      continueWith: (candidate, depth) => {
        const passes = this.candidateVerdicts()(candidate) === true;
        this.pool = continueAt(this.pool, candidate, depth, passes);
        this.continuationLineId = passes ? undefined : candidate.lineId;
        this.showCurrent();
      },
      showNext: () => this.showCurrent(),
      undoMark: () => connection.undoTop() ?? NO_GRAPH_EDIT,
      changed: () => this.onEndPromptChanged(),
      reportError: (message) =>
        StatusMessage.showTemporaryMessage(message, MESSAGE_DURATION_MS),
    });
    this.registerDisposer(() => this.resetEndCheck());
    // Switching the points on or off shows at once, not with the next
    // candidate. The server-side filters change the scores themselves.
    const rescoreSplitPoints = () => {
      this.splitPoints.clear();
      this.showSplitPoints();
    };
    this.registerDisposer(
      state.showSplitPoints.changed.add(rescoreSplitPoints),
    );
    this.registerDisposer(state.minPieceVoxels.changed.add(rescoreSplitPoints));
    this.registerDisposer(state.rejectedBy.changed.add(rescoreSplitPoints));
    for (const signal of state.candidateFilterSignals) {
      this.registerDisposer(
        signal.changed.add(() => void this.splitPoints.refresh()),
      );
    }
    // Each layer's trace is its own entry, so ending one leaves another's.
    const traceModeInstance = ++traceModeInstances;
    this.registerDisposer(
      publishModeWhile(modeShortcuts, state.active, {
        id: `trace-${traceModeInstance}`,
        title: "Trace",
        priority: TRACE_MODE_PRIORITY,
        shortcuts: TRACE_MODE_SHORTCUTS,
      }),
    );
    this.registerDisposer(
      publishModeWhile(modeShortcuts, this.endPromptOpen, {
        id: `trace-end-${traceModeInstance}`,
        title: "End",
        priority: TRACE_END_MODE_PRIORITY,
        shortcuts: TRACE_END_MODE_SHORTCUTS,
      }),
    );
    this.registerDisposer(
      publishModeWhile(modeShortcuts, state.aiming, {
        id: `trace-aim-${traceModeInstance}`,
        title: "Aiming",
        priority: TRACE_AIM_MODE_PRIORITY,
        shortcuts: TRACE_AIM_MODE_SHORTCUTS,
      }),
    );
    this.registerDisposer(
      state.active.changed.add(() => {
        if (state.active.value) {
          if (connection.refusesAtPastTime()) {
            state.active.value = false;
            return;
          }
          this.enter();
        } else {
          this.exit();
        }
      }),
    );
    this.registerDisposer(
      state.aiming.changed.add(() => {
        if (state.aiming.value) {
          if (connection.refusesAtPastTime()) {
            state.aiming.value = false;
            return;
          }
          this.bindAiming();
          this.showSplitPoints();
        } else {
          this.aimBindings?.dispose();
          this.aimBindings = undefined;
          // Placing the sphere puts the sights down a moment before the
          // trace starts; only an aim that ends in nothing takes its points.
          void Promise.resolve().then(() => {
            if (this.splitPointsTarget() === "none" && !state.active.value) {
              this.splitPoints.clear();
            }
          });
        }
      }),
    );
    this.registerDisposer(() => {
      this.aimBindings?.dispose();
      this.aimBindings = undefined;
    });
    this.registerDisposer(
      state.graphEdited.add((oldRoots, newRoots) =>
        this.onGraphEdited(oldRoots, newRoots),
      ),
    );
    this.registerDisposer(
      connection.graph.branchId.changed.add(() => {
        void this.followSeedToBranch();
      }),
    );
    this.registerDisposer(
      this.segmentsState.timestamp.changed.add(() =>
        this.forgetPendingAnswers(),
      ),
    );
    // Turning the parts of a split on or off shows the change at once, not
    // with the next candidate.
    this.registerDisposer(
      state.keepSplitParts.changed.add(() => {
        const seedRoot = state.seedRoot.value;
        if (!state.active.value || seedRoot === undefined) return;
        this.showOnly(seedRoot, this.current?.partnerRootId);
      }),
    );
    const refetchOnFilterChange = () => {
      if (state.active.value) void this.loadCandidates();
    };
    // Widening the seed's own sphere is one of the answers to running out of
    // candidates, so the radius stays live once the seed is down. Debounced
    // because the field fires on every keystroke.
    const refetchOnRadiusChange = this.registerCancellable(
      debounce(() => {
        if (state.active.value && state.sphereCenter.value !== undefined) {
          void this.loadCandidates();
        }
      }, FILTER_INPUT_DEBOUNCE_MS),
    );
    this.registerDisposer(
      state.sphereRadiusNm.changed.add(() => refetchOnRadiusChange()),
    );
    // Typed fields fire on every keystroke; each keystroke here would be a
    // whole-segment query.
    const refetchOnSizeChange = this.registerCancellable(
      debounce(refetchOnFilterChange, FILTER_INPUT_DEBOUNCE_MS),
    );
    this.registerDisposer(
      state.minPieceVoxels.changed.add(() => refetchOnSizeChange()),
    );
    this.registerDisposer(state.rejectedBy.changed.add(refetchOnFilterChange));
    // Score and class filters only hide queued entries, so they need a repick,
    // not a refetch: loosening one brings back what it skipped, in stack order.
    const repickOnFilterChange = this.registerCancellable(
      debounce(() => {
        if (state.active.value && !this.busy) {
          this.showCurrent();
          void this.refreshGraphContext();
        }
      }, FILTER_INPUT_DEBOUNCE_MS),
    );
    for (const signal of state.candidateFilterSignals) {
      this.registerDisposer(signal.changed.add(() => repickOnFilterChange()));
    }
    // A link can carry a running trace onto main or to a past time; it is not
    // resumed there: its merges would change the live graph.
    if (
      state.active.value &&
      (this.branchId === MAIN_BRANCH_ID || connection.isAtPastTime)
    ) {
      state.active.value = false;
    }
    if (state.active.value) this.enter();
  }

  private get segmentsState() {
    return this.layer.displayState.segmentationGroupState.value;
  }

  private get graphServer() {
    return this.connection.graph.graphServer;
  }

  private get branchId() {
    return this.connection.graph.branchId.value;
  }

  get endPrompt(): TraceEndPromptView | undefined {
    return this.endController.prompt;
  }

  /** Answers still on their way are about the view before (TM-485). */
  private forgetPendingAnswers() {
    ++this.fetchToken;
    ++this.graphToken;
    ++this.traceGeneration;
    this.resetEndCheck();
  }

  private resetEndCheck() {
    this.continuationLineId = undefined;
    this.seedEndPending = false;
    this.endController.reset();
  }

  private onEndPromptChanged() {
    const prompt = this.endController.prompt;
    this.endPromptOpen.value = prompt?.phase === "open";
    this.endSphere.value = this.endController.endSphere;
    this.endInQuestion.value = this.endController.endInQuestion;
    if (prompt === undefined) {
      this.framedEndPoint = undefined;
      this.changed.dispatch();
      return;
    }
    this.showCurrent();
  }

  private setStatus(text: string, notice?: TraceNotice) {
    this.status = text;
    this.notice = notice;
    this.changed.dispatch();
  }

  private setProgress(text: string) {
    this.setStatus(text, { kind: "loading", title: text });
  }

  private setFailure(text: string) {
    this.setStatus(text, { kind: "error", title: text });
  }

  /**
   * Keys and the click that live only while the sights are up. Structured like
   * `enter()` — the same two binders, because the panel-focus gap that made the
   * arrows go dead applies to the size keys too.
   */
  private bindAiming() {
    if (this.aimBindings !== undefined) return;
    this.revealTraceTab();
    this.aimBindings = bindModeInputs(
      this.layer,
      CALCADA_TRACE_AIM_INPUT_EVENT_MAP,
      {
        ...plusMinusHandlers(AIM_KEYS_MODE, this.state),
        "trace-place-sphere": () => void this.placeSphere(),
        // Cancels the aim, not the trace: a live session has to survive a
        // stray T in the middle of a review, because exit() restores the
        // segment snapshot and drops the seed.
        "trace-cancel-aim": () => this.state.cancelInnermost(),
      },
    );
  }

  private splitPointsTarget() {
    return splitPointsTarget({
      showSplitPoints: this.state.showSplitPoints.value,
      tracing: this.state.active.value,
      aiming: this.state.aiming.value,
      detectionActive: this.connection.state.overviewState.active.value,
    });
  }

  private showSplitPoints(
    seedRoot = this.state.seedRoot.value,
    candidateRoot = this.current?.partnerRootId,
  ) {
    const target = this.splitPointsTarget();
    if (target === "segment") {
      void this.showSegmentPoints();
      return;
    }
    if (target !== "trace" || seedRoot === undefined) return;
    void this.splitPoints.show(
      candidateRoot === undefined ? [seedRoot] : [seedRoot, candidateRoot],
    );
  }

  // While aiming there is no seed yet: the sphere goes on the selected
  // segment, so that is the segment whose points are shown.
  private async showSegmentPoints() {
    let root: bigint | undefined;
    try {
      root = await this.segmentSession.root();
    } catch {
      return;
    }
    if (root === undefined || this.splitPointsTarget() !== "segment") return;
    await this.splitPoints.show([root]);
  }

  /** T: put the sights down, or start a trace on the selected segment. */
  toggleAim() {
    if (this.state.aiming.value) {
      this.state.aiming.value = false;
      return;
    }
    this.start();
  }

  /**
   * Without a segment, select one first. The whole segment needs no sphere;
   * otherwise the sights go up for it.
   */
  start() {
    if (this.connection.refusesAtPastTime()) return;
    const { segmentSession } = this;
    if (segmentSession.piece === undefined) {
      segmentSession.pick();
      return;
    }
    if (this.state.scope.value === "segment") {
      void this.startOnSegment();
      return;
    }
    this.state.aiming.value = true;
  }

  private async startOnSegment() {
    const root = await this.segmentRoot();
    if (root === undefined) return;
    this.state.sphereCenter.value = undefined;
    this.seedOnSegment(root);
  }

  /**
   * Pin the sphere where the cursor is, if that is on the selected segment.
   * The seed stays the segment's own piece, not the one under the sphere: an
   * edit that cuts the sphere's piece off must not take the trace with it.
   */
  private async placeSphere() {
    const { mouseState } = this.layer.manager.root.layerSelectedValues;
    const position = mouseState.unsnappedPosition;
    if (position === undefined || position.length < 3) return;
    const center = Float32Array.of(position[0], position[1], position[2]);
    const underCursor = this.layer.displayState.segmentSelectionState.value;
    const root = await this.segmentRoot();
    if (root === undefined) return;
    if (underCursor !== root) {
      StatusMessage.showTemporaryMessage(
        SPHERE_OFF_SEGMENT_MESSAGE,
        MESSAGE_DURATION_MS,
      );
      return;
    }
    this.state.sphereCenter.value = center;
    this.state.aiming.value = false;
    this.seedOnSegment(root);
  }

  private async segmentRoot(): Promise<bigint | undefined> {
    const { viewChange } = this.connection;
    try {
      const root = await this.segmentSession.root();
      if (root !== undefined) return root;
    } catch {
      // Reported below, like a segment that is not on this branch.
    }
    if (!this.connection.isCurrentView(viewChange)) return undefined;
    StatusMessage.showTemporaryMessage(
      SEGMENT_NOT_FOUND_MESSAGE,
      MESSAGE_DURATION_MS,
    );
    return undefined;
  }

  // `active` goes on before the seed: `setSeed` fetches candidates, and that
  // fetch has to see the sphere already placed.
  private seedOnSegment(root: bigint) {
    if (!this.state.active.value) this.state.active.value = true;
    this.setSeed(root, this.segmentSession.piece);
  }

  enter() {
    if (this.bindings !== undefined) return;
    this.clock = new DecisionClock();
    this.clock.setHidden(document.hidden);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    // Detection hands over what it already scored, so its points need not
    // be asked for again.
    const scored = this.connection.overviewSession?.scored;
    if (scored !== undefined)
      this.splitPoints.prime(scored.root, scored.pieces);
    // Snapshot before the first mutation: restoring what the user was looking
    // at is this mode's exit contract.
    this.savedVisible = [...this.segmentsState.visibleSegments];
    this.savedSelected = [...this.segmentsState.selectedSegments];
    // A trace resumed from a link has no seed placement to mark history at;
    // what was edited before entering is not this trace's to undo.
    this.undoFloor = this.connection.undoTop();
    this.priorUseTempSegmentStatedColors2d =
      this.layer.displayState.useTempSegmentStatedColors2d.value;
    this.dimmed.clear();
    this.retired.clear();
    this.splitParts.clear();

    // Arrows review candidates instead of panning until the mode ends.
    const keyHandlers: Record<TraceKeyHandler, () => void> = {
      ...this.endActions,
      dismiss: () => this.endController.dismiss(),
      reject: () => this.reject(),
      accept: () => void this.accept(),
      skip: () => this.skip(),
      ambiguous: () => this.markAmbiguous(),
      cancel: () => this.state.cancelInnermost(),
    };
    const routed = (action: TracePromptKeyAction) => () => {
      const handler = traceKeyHandler(action, this.endController.prompt?.phase);
      if (handler !== undefined) keyHandlers[handler]();
    };
    const bindings = bindModeInputs(this.layer, ZETTA_TRACE_INPUT_EVENT_MAP, {
      "reject-candidate": routed("reject-candidate"),
      "accept-candidate": routed("accept-candidate"),
      "skip-candidate": routed("skip-candidate"),
      "ambiguous-candidate": routed("ambiguous-candidate"),
      "trace-undo": () => void this.undoLast(),
      "exit-trace": routed("exit-trace"),
      ...plusMinusHandlers(TRACE_KEYS_MODE, this.state),
    });
    this.bindings = bindings;

    // Toggling a role segment off would drop half the comparison. Put it back
    // and record it as dimmed instead, so it renders faint rather than gone.
    bindings.registerDisposer(
      this.segmentsState.visibleSegments.changed.add((ids, add) => {
        if (add !== false || ids === null) return;
        const seedRoot = this.state.seedRoot.value;
        if (seedRoot === undefined) return;
        const roleRoots = new Set<bigint>([seedRoot]);
        if (this.current !== undefined) {
          roleRoots.add(this.current.partnerRootId);
        }
        const removedIds = typeof ids === "bigint" ? [ids] : Array.from(ids);
        const removed = interceptedRemovals(removedIds, roleRoots).filter(
          // A root an edit retired is being removed because it no longer
          // exists, not because the proofreader hid it; putting it back would
          // leave an id on screen that renders nothing.
          (id) => !this.retired.has(id),
        );
        if (removed.length === 0) return;
        for (const id of removed) {
          // Toggle, not latch: hiding a dimmed role segment brings it back to
          // full strength — otherwise a second double-click did nothing.
          if (this.dimmed.has(id)) {
            this.dimmed.delete(id);
          } else {
            this.dimmed.add(id);
          }
          this.segmentsState.visibleSegments.add(id);
        }
        this.applyRoleColors(seedRoot, this.current?.partnerRootId);
      }),
    );

    // A graph tool activating (multicut, merge) resets the shared temp color
    // map for its own display, and the role colors vanish with it — pressing C
    // made the mode look like it had ended. Refill whatever went missing; a
    // tool that painted a role segment itself (the focus of a cut renders
    // transparent) keeps its own entry because refilling never overwrites.
    bindings.registerDisposer(
      this.layer.displayState.tempSegmentStatedColors2d.value.changed.add(() =>
        this.reassertRoleColors(),
      ),
    );
    bindings.registerDisposer(
      this.layer.displayState.useTempSegmentStatedColors2d.changed.add(() =>
        this.reassertRoleColors(),
      ),
    );

    this.revealTraceTab();
    if (this.state.seedRoot.value !== undefined) {
      void this.loadCandidates();
    } else {
      this.setStatus(TRACE_IDLE_STATUS);
    }
  }

  // Raising the sights or starting a trace from a keybinding would otherwise
  // leave the proofreader looking at a tab that says nothing about what just
  // happened. Only ever called on the way IN: leaving is not a reason to drag
  // the panel away from wherever they have since moved it.
  revealTraceTab() {
    for (const panel of this.layer.panels.panels) {
      if (panel.tabs.includes(CALCADA_TRACE_TAB_ID)) {
        panel.selectedTab.value = CALCADA_TRACE_TAB_ID;
      }
    }
  }

  exit() {
    if (this.bindings === undefined) return;
    const exitRoots = {
      retired: this.retired,
      candidateRoot: this.current?.partnerRootId,
      seedRoot: this.state.seedRoot.value,
    };
    this.bindings.dispose();
    this.bindings = undefined;
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.clock = undefined;
    this.resetEndCheck();
    this.clearAnnotation();
    this.pool = [];
    this.current = undefined;
    this.decided.clear();
    this.acceptedLines.clear();
    this.partnerCandidates = undefined;
    this.seedPieceId = undefined;
    ++this.fetchToken;
    ++this.traceGeneration;

    // The seed does not outlive the mode: leaving means done with that segment.
    // Keeping it made re-entry snap the view back to the old candidate and wipe
    // whatever the proofreader had just selected to trace next. The placed
    // sphere goes with it, and the next trace's sphere starts at the default.
    this.state.seedRoot.value = undefined;
    this.state.dropSphere();

    this.dimmed.clear();
    this.clearRoleColors();
    this.splitPoints.clear();

    // Leaving keeps what the review built rather than rewinding to the entry
    // snapshot; see rootsKeptOnExit for what goes.
    const { segmentsState } = this;
    const visible = rootsKeptOnExit(
      [...this.savedVisible, ...segmentsState.visibleSegments],
      exitRoots,
    );
    const selected = rootsKeptOnExit(
      [...this.savedSelected, ...segmentsState.selectedSegments],
      exitRoots,
    );
    segmentsState.visibleSegments.clear();
    segmentsState.selectedSegments.clear();
    for (const id of selected) segmentsState.selectedSegments.add(id);
    for (const id of visible) segmentsState.visibleSegments.add(id);
    this.setStatus("");
  }

  private clearAnnotation() {
    // Synchronous on purpose: a lingering line reads as backend latency.
    const { source } = this.connection.traceAnnotationState;
    for (const id of this.annotationIds.splice(0)) {
      source.delete(source.getReference(id));
    }
  }

  /** Drop the seed. No seed is the same thing as no trace. */
  /**
   * Stay on the same segment across a branch switch — the usual one being "I
   * started on main, now make a branch". The seed is found again by its piece,
   * which is what survives into a branch; its root and its candidates are read
   * afresh there, since both differ per branch. The camera stays where it is.
   */
  private async followSeedToBranch() {
    if (this.branchId === MAIN_BRANCH_ID) {
      this.state.aiming.value = false;
      this.state.active.value = false;
      return;
    }
    if (!this.state.active.value) return;
    const seedPiece = this.seedPieceId ?? this.current?.selfPieceId;
    this.forgetPendingAnswers();
    const token = this.fetchToken;
    this.current = undefined;
    this.clearAnnotation();
    this.pool = [];
    this.setProgress("Switching branch…");
    let seedRoot: bigint | undefined;
    try {
      if (seedPiece !== undefined) {
        seedRoot = await this.graphServer.getRoot(seedPiece, 0, this.branchId);
      }
    } catch {
      seedRoot = undefined;
    }
    if (token !== this.fetchToken) return;
    if (seedRoot === undefined) {
      this.clearSeed();
      StatusMessage.showTemporaryMessage(
        "The seed does not exist on this branch — place a new one.",
        6000,
      );
      return;
    }
    this.state.seedRoot.value = seedRoot;
    await this.loadCandidates({ moveCamera: false });
  }

  clearSeed() {
    this.resetEndCheck();
    this.state.aiming.value = false;
    this.state.active.value = false;
  }

  setSeed(rootId: bigint, pieceId?: bigint) {
    this.clock?.markAction();
    this.state.seedRoot.value = rootId;
    this.seedPieceId = pieceId;
    ++this.traceGeneration;
    this.splitParts.clear();
    this.undoFloor = this.connection.undoTop();
    this.resetEndCheck();
    this.current = undefined;
    this.pool = [];
    this.dimmed.clear();
    this.clearAnnotation();
    this.showOnly(rootId);
    void this.loadCandidates({ askAtSeed: true });
  }

  // Accepting or rejecting clears whatever the proofreader had selected for
  // context: the next candidate is a fresh question, and leaving the previous
  // comparison on screen is what made merges look like they had done nothing.
  private showOnly(seedRoot: bigint, candidateRoot?: bigint) {
    const { segmentsState } = this;
    const wanted = rootsShownWhileTracing(seedRoot, candidateRoot, {
      splitParts: this.splitParts,
      keepSplitParts: this.state.keepSplitParts.value,
      retired: this.retired,
    });
    const unchanged = (set: { size: number; has(id: bigint): boolean }) =>
      set.size === wanted.length && wanted.every((id) => set.has(id));
    if (
      !unchanged(segmentsState.visibleSegments) ||
      !unchanged(segmentsState.selectedSegments)
    ) {
      // The trace swaps what is on screen by itself; the connection's "Hid all
      // segment(s)" notices are for a proofreader clearing the list, and here
      // they fired on every threshold or radius change.
      this.connection.withoutSegmentMessages(() => {
        segmentsState.visibleSegments.clear();
        segmentsState.selectedSegments.clear();
        for (const id of wanted) {
          segmentsState.visibleSegments.add(id);
          segmentsState.selectedSegments.add(id);
        }
      });
    }
    this.applyRoleColors(seedRoot, candidateRoot);
  }

  // Blue seed, yellow candidate. Written into the temporary stated-color map
  // only: the persistent one serializes into the layer JSON and would leak
  // these role colors into shared links.
  private applyRoleColors(seedRoot: bigint, candidateRoot?: bigint) {
    this.showSplitPoints(seedRoot, candidateRoot);
    const { displayState } = this.layer;
    this.reassertingRoleColors = true;
    try {
      const temp = displayState.tempSegmentStatedColors2d.value;
      temp.clear();
      temp.set(seedRoot, this.roleColor(seedRoot, "seed"));
      if (candidateRoot !== undefined) {
        temp.set(candidateRoot, this.roleColor(candidateRoot, "candidate"));
      }
      displayState.useTempSegmentStatedColors2d.value = true;
      displayState.honorTempStatedColorAlpha.value = true;
    } finally {
      this.reassertingRoleColors = false;
    }
  }

  private roleColor(rootId: bigint, role: "seed" | "candidate"): bigint {
    if (role === "seed") {
      return this.dimmed.has(rootId)
        ? TRACE_SEED_DIM_COLOR_PACKED
        : TRACE_SEED_COLOR_PACKED;
    }
    return this.dimmed.has(rootId)
      ? TRACE_CANDIDATE_DIM_COLOR_PACKED
      : TRACE_CANDIDATE_COLOR_PACKED;
  }

  // See the listener registration in enter(): puts the role colors back after
  // a tool activation resets the shared temp color map. Only fills entries
  // that are absent, so an active tool's own painting always wins.
  private reassertRoleColors() {
    if (this.reassertingRoleColors) return;
    if (!this.state.active.value) return;
    const seedRoot = this.state.seedRoot.value;
    if (seedRoot === undefined) return;
    const { displayState } = this.layer;
    const temp = displayState.tempSegmentStatedColors2d.value;
    const candidateRoot = this.current?.partnerRootId;
    const seedMissing = !temp.has(seedRoot);
    const candidateMissing =
      candidateRoot !== undefined && !temp.has(candidateRoot);
    if (
      !seedMissing &&
      !candidateMissing &&
      displayState.useTempSegmentStatedColors2d.value &&
      displayState.honorTempStatedColorAlpha.value
    ) {
      return;
    }
    this.reassertingRoleColors = true;
    try {
      if (seedMissing) {
        temp.set(seedRoot, this.roleColor(seedRoot, "seed"));
      }
      if (candidateRoot !== undefined && candidateMissing) {
        temp.set(candidateRoot, this.roleColor(candidateRoot, "candidate"));
      }
      displayState.useTempSegmentStatedColors2d.value = true;
      displayState.honorTempStatedColorAlpha.value = true;
    } finally {
      this.reassertingRoleColors = false;
    }
  }

  private clearRoleColors() {
    const { displayState } = this.layer;
    displayState.tempSegmentStatedColors2d.value.clear();
    displayState.useTempSegmentStatedColors2d.value =
      this.priorUseTempSegmentStatedColors2d;
    displayState.honorTempStatedColorAlpha.value = false;
  }

  /**
   * `moveCamera` is off when the queue changed under the proofreader rather than
   * by their hand — an edit made with another tool. Their view is where they
   * were working; following the queue to its next candidate there is exactly
   * the teleport a cut in debug mode used to cause.
   */
  private showCurrent({
    moveCamera = true,
    keepCameraOnSame = false,
  }: { moveCamera?: boolean; keepCameraOnSame?: boolean } = {}) {
    this.clearAnnotation();
    const seedRoot = this.state.seedRoot.value;
    if (seedRoot === undefined) return;
    this.dimmed.clear();
    const prompt = this.endController.prompt;
    if (prompt !== undefined) {
      this.showEndPrompt(seedRoot, prompt);
      return;
    }
    if (
      this.continuationLineId !== undefined &&
      this.decided.has(this.continuationLineId)
    ) {
      this.continuationLineId = undefined;
    }
    const traceVerdict = this.candidateVerdicts();
    const verdict = (candidate: EdgeCandidate) =>
      candidate.lineId === this.continuationLineId || traceVerdict(candidate);
    const shown = (candidate: EdgeCandidate) => verdict(candidate) === true;
    const pick = nextDecidedEntry(this.pool, this.decided, verdict);
    // The view is left as it is: after an edit it is the proofreader's, and
    // the candidate it waits on is usually the one already on screen.
    if (pick === "waiting") {
      this.current = undefined;
      this.remaining = remainingCount(this.pool, this.decided, shown);
      if (this.graphFailed) {
        this.setFailure(
          "Could not load the piece graph — neighbour and bond conditions hide every candidate",
        );
      } else {
        this.setProgress("Loading graph…");
      }
      return;
    }
    const entry = pick;
    const previousLineId = this.shownLineId;
    this.shownLineId = entry?.candidate.lineId;
    // Never trust the root a queued candidate was fetched with. Roots are
    // replaced by every merge and every split, while the piece survives both,
    // so the root is resolved from the piece at the moment of showing it.
    // Without this a split leaves the queue pointing at a segment that no
    // longer exists, and the view only recovers on a reload.
    this.current =
      entry === undefined
        ? undefined
        : {
            ...entry.candidate,
            partnerRootId: this.rootOfPiece(entry.candidate),
          };
    this.currentDepth = entry?.depth ?? 0;
    if (entry !== undefined) this.clock?.markShown(entry.candidate.lineId);
    if (
      this.current !== undefined &&
      this.current.lineId !== previousLineId &&
      this.branchId !== MAIN_BRANCH_ID
    ) {
      this.endController.prepare(this.current, seedRoot);
    }
    this.remaining = remainingCount(this.pool, this.decided, shown);
    const seedCenter = this.state.sphereCenter.value;
    const askAtSeed = this.seedEndPending && seedCenter !== undefined;
    this.seedEndPending = false;
    if (this.current === undefined) {
      this.showOnly(seedRoot);
      if (askAtSeed) {
        void this.endController.atSeed(seedCenter, seedRoot, this.decided);
        return;
      }
      const hidden = remainingCount(this.pool, this.decided);
      if (hidden > 0) {
        this.setStatus(
          `No candidates pass the filters — ${hidden} more hidden by them`,
          {
            kind: "empty",
            title: "No candidates pass the filters",
            details: [
              `${hidden} more hidden by them — loosen them in the Trace tab`,
            ],
          },
        );
      } else {
        this.setStatus(
          "No candidates left — widen the sphere with + or press T to place a new one",
          {
            kind: "empty",
            title: "No candidates left",
            details: ["Widen the sphere with + or press T to place a new one"],
          },
        );
      }
      return;
    }
    const candidate = this.current;
    this.showOnly(seedRoot, candidate.partnerRootId);

    const contactIsAPoint =
      candidate.pointA[0] === candidate.pointB[0] &&
      candidate.pointA[1] === candidate.pointB[1] &&
      candidate.pointA[2] === candidate.pointB[2];
    const line: Line = {
      id: "",
      type: AnnotationType.LINE,
      pointA: vec3.fromValues(
        candidate.pointA[0],
        candidate.pointA[1],
        candidate.pointA[2],
      ),
      pointB: vec3.fromValues(
        candidate.pointB[0],
        candidate.pointB[1],
        candidate.pointB[2],
      ),
      // The source is built with one relationship ("associated segments"), so
      // every annotation must carry a matching relatedSegments entry or the add
      // throws while indexing it. Each side's root followed by its piece.
      relatedSegments: [
        BigUint64Array.of(
          seedRoot,
          candidate.selfPieceId,
          candidate.partnerRootId,
          candidate.partnerPieceId,
        ),
      ],
      properties: [],
    };
    const { source } = this.connection.traceAnnotationState;
    // The two ends of a contact are the same voxel whenever the ingest gave the
    // candidate no spread, which is every candidate in the current wave. A line
    // between them draws nothing at all, so mark the contact instead.
    const annotation: Annotation = contactIsAPoint
      ? {
          id: "",
          type: AnnotationType.POINT,
          point: line.pointA as Float32Array,
          relatedSegments: line.relatedSegments,
          properties: [],
        }
      : line;
    this.annotationIds.push(source.add(annotation, true).id);

    if (keepCameraOnSame && candidate.lineId === previousLineId) {
      moveCamera = false;
    }
    if (moveCamera) this.frameView(candidate.pointA, candidate.pointB);

    this.reportCandidate(candidate);
    this.prefetchNext(candidate);
  }

  private showEndPrompt(seedRoot: bigint, prompt: TraceEndPromptView) {
    this.current = undefined;
    this.showOnly(seedRoot);
    if (prompt.phase === "open" && this.framedEndPoint !== prompt.endPoint) {
      this.framedEndPoint = prompt.endPoint;
      this.frameView(prompt.endPoint, prompt.endPoint);
    }
    this.setStatus(
      prompt.phase === "checking"
        ? TRACE_END_CHECKING_STATUS
        : `No candidate passes the filters within ${Math.round(prompt.radiusNm)} nm`,
    );
  }

  private frameView(pointA: Float32Array, pointB: Float32Array) {
    // Assumes the layer's three dimensions are the global ones, which holds for
    // a calcada layer. Position.value ignores an array whose length does not
    // match the coordinate space rank, so on a higher-rank space this simply
    // does not move rather than moving somewhere wrong.
    if (this.state.centreOnCandidate.value) {
      const midpoint = vec3.create();
      vec3.add(midpoint, pointA as vec3, pointB as vec3);
      vec3.scale(midpoint, midpoint, 0.5);
      this.layer.manager.root.globalPosition.value =
        Float32Array.from(midpoint);
    }
  }

  // The banner keeps to what a verdict turns on; interfaces and depth stay in
  // the Trace tab. Whether the candidate would rather join something else
  // follows once its own candidates are known.
  private reportCandidate(
    candidate: EdgeCandidate,
    alternative?: EdgeCandidate | null,
  ) {
    const score = `score ${formatScore(candidate.score, candidate.label)}`;
    const left = `${this.remaining} left`;
    const choice =
      alternative === undefined
        ? undefined
        : describePartnerChoice(candidate.score, alternative ?? undefined);
    const choiceText = choice === undefined ? [] : [choice.text];
    this.setStatus(
      [
        score,
        ...choiceText,
        `${candidate.nInterfaces} interface(s)`,
        `depth ${this.currentDepth}`,
        left,
      ].join(" · "),
      {
        kind: "candidate",
        title: `${score} · ${left}`,
        headline: choice && { text: choice.text, bold: choice.seedIsBest },
        details: describeCandidateSides(candidate),
      },
    );
    if (alternative === undefined) void this.reportAlternative(candidate);
  }

  private async reportAlternative(candidate: EdgeCandidate) {
    const seedRoot = this.state.seedRoot.value;
    if (seedRoot === undefined) return;
    const partnerCandidates = await this.partnerCandidatesOf(
      candidate.partnerRootId,
    );
    if (this.current !== candidate) return;
    this.reportCandidate(
      candidate,
      bestAlternative(partnerCandidates, seedRoot) ?? null,
    );
  }

  private partnerCandidatesOf(partnerRoot: bigint) {
    if (this.partnerCandidates?.root !== partnerRoot) {
      this.partnerCandidates = {
        root: partnerRoot,
        fetched: this.graphServer
          .fetchCandidates(partnerRoot, {
            limit: CANDIDATE_FETCH_LIMIT,
            minPieceVoxels: this.state.minPieceVoxels.value,
            rejectedBy: this.state.rejectedBy.value,
            branchId: this.branchId,
            priority: "low",
          })
          .catch(() => []),
      };
    }
    return this.partnerCandidates.fetched;
  }

  /**
   * Warm what either answer will need, while the proofreader is still deciding.
   *
   * Both outcomes are knowable now: rejecting shows the next candidate in the
   * list, and accepting continues from the merged segment, whose candidates
   * include the partner's own. Fetching each ahead of time turns the wait after
   * a keypress into no wait at all.
   *
   * Deliberately fire-and-forget: a prefetch that fails costs nothing, because
   * the real path re-requests anyway.
   */
  private prefetchNext(current: EdgeCandidate) {
    // The reject branch: the mesh of whichever candidate comes next.
    const decidedAfterThis = new Set(this.decided);
    decidedAfterThis.add(current.lineId);
    const next = nextEntry(this.pool, decidedAfterThis, this.shownCandidates());
    if (next !== undefined) {
      this.connection.meshPrefetchSegments([next.candidate.partnerRootId]);
    }

    // The accept branch cannot be prefetched by url: the merged root does not
    // exist until the merge returns, so the post-merge request asks about an id
    // nothing can know yet. What this warms instead is the server's read of the
    // partner's pieces — the merged root contains them, so the same rows are on
    // the path of the query that follows. A cache keyed on the root id in the
    // path would not be hit; this is worth its cost only for the row-level
    // caching underneath.
    void this.partnerCandidatesOf(current.partnerRootId);
  }

  private fetchOnce(seedRoot: bigint) {
    const sphere = this.sphereQuery();
    if (
      this.state.scope.value === "sphere" &&
      this.state.sphereCenter.value !== undefined &&
      sphere === undefined
    ) {
      // The centre is placed but could not be turned into a query, which means
      // the coordinate space is unusable. Fetching anyway would quietly answer
      // over the whole segment.
      StatusMessage.showTemporaryMessage(
        "Cannot apply the sphere: the layer's coordinate space is unusable.",
        8000,
      );
    }
    return this.graphServer.fetchCandidates(seedRoot, {
      limit: sphere === undefined ? CANDIDATE_FETCH_LIMIT : SPHERE_FETCH_LIMIT,
      minPieceVoxels: this.state.minPieceVoxels.value,
      rejectedBy: this.state.rejectedBy.value,
      branchId: this.branchId,
      ...sphere,
    });
  }

  /**
   * The placed sphere as the server takes it. The semi-axes come from the same
   * conversion that builds the sphere's model matrix, so what is drawn and what
   * is selected cannot drift apart.
   */
  private sphereQuery() {
    if (this.state.scope.value === "segment") return undefined;
    const center = this.state.sphereCenter.value;
    if (center === undefined) return undefined;
    const semiAxes = traceSphereSemiAxes(
      this.state.sphereRadiusNm.value,
      this.layer.manager.root.coordinateSpace.value,
    );
    if (semiAxes === undefined) return undefined;
    return {
      center: [center[0], center[1], center[2]] as const,
      radius: [semiAxes[0], semiAxes[1], semiAxes[2]] as const,
    };
  }

  private async loadCandidates({
    retryWhenEmpty = false,
    moveCamera = true,
    askAtSeed = false,
  }: {
    retryWhenEmpty?: boolean;
    moveCamera?: boolean;
    /** Whether an empty sphere asks for an end at its centre. */
    askAtSeed?: boolean;
  } = {}) {
    const seedRoot = this.state.seedRoot.value;
    if (seedRoot === undefined) return;
    const token = ++this.fetchToken;
    // The prepared end check was fetched under the filters being replaced.
    this.endController.forgetPrepared();
    this.setProgress("Loading candidates…");

    let fetched: EdgeCandidate[];
    try {
      fetched = await this.fetchOnce(seedRoot);
    } catch (e) {
      if (token === this.fetchToken) {
        this.setFailure(`Failed to fetch candidates: ${e}`);
      }
      return;
    }
    if (token !== this.fetchToken) return;

    if (fetched.length === 0 && retryWhenEmpty) {
      for (const delay of EMPTY_RETRY_DELAYS_MS) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (token !== this.fetchToken) return;
        fetched = await this.fetchOnce(seedRoot).catch(
          () => [] as EdgeCandidate[],
        );
        if (token !== this.fetchToken) return;
        if (fetched.length > 0) break;
      }
    }

    this.pool = seedPool(fetched);
    this.seedEndPending = askAtSeed && this.sphereQuery() !== undefined;
    this.warnIfSphereWasIgnored(fetched);
    this.showCurrent({ moveCamera });
    void this.refreshGraphContext();
  }

  /**
   * Fetch the piece graph the filter's neighbour and bond conditions read,
   * for every piece in the queue. A candidate on screen was decided without
   * it, so only a trace waiting on the graph picks again.
   */
  private async refreshGraphContext() {
    const { pieceGraph } = this.connection;
    const token = ++this.graphToken;
    this.graphFailed = false;
    try {
      const filled = await pieceGraph.fill((graph) => {
        const verdict = this.candidateVerdicts(graph);
        for (const { candidate } of this.pool) verdict(candidate);
      });
      if (!filled) return;
      warnIfGraphTruncated(pieceGraph);
    } catch (e) {
      if (token !== this.graphToken) return;
      this.graphFailed = true;
      StatusMessage.showTemporaryMessage(
        `Could not load the piece graph: ${e}`,
        GRAPH_TRUNCATED_MESSAGE_MS,
      );
    }
    const waiting = this.current === undefined;
    if (token === this.graphToken && waiting && this.state.active.value) {
      if (!this.busy) this.showCurrent({ keepCameraOnSame: true });
    }
  }

  /**
   * Say so when a sphere was asked for and the answer plainly does not respect
   * it. Without this the failure is invisible: an older server ignores the two
   * unknown parameters and answers over the whole segment, which looks exactly
   * like a sphere that did not work.
   *
   * Every single candidate has to be outside before this fires. One outside is
   * not evidence — a candidate whose contact points coincide has both ends
   * replaced by its pieces' representative points, which sit wherever the
   * pieces do, not at the contact the filter matched.
   */
  private warnIfSphereWasIgnored(fetched: EdgeCandidate[]) {
    const sphere = this.sphereQuery();
    if (sphere === undefined || fetched.length === 0) return;
    const anyInside = fetched.some((candidate) =>
      pointInsideSphere(candidate.pointA, sphere.center, sphere.radius),
    );
    if (anyInside) return;
    StatusMessage.showTemporaryMessage(
      "The server returned no candidate inside the sphere — it may not support " +
        "the radius filter yet.",
      8000,
    );
  }

  reject() {
    this.recordVerdict("reject", "rejection", () => this.forgetSeedPoints());
  }

  /** A hidden candidate leaves the seed's points too. */
  private forgetSeedPoints() {
    const seedRoot = this.state.seedRoot.value;
    if (seedRoot !== undefined) void this.splitPoints.forget(seedRoot);
  }

  skip() {
    this.recordVerdict("defer", "skip");
  }

  /** Impossible to tell: an uncertain end goes where the two pieces touch. */
  markAmbiguous() {
    if (this.connection.refusesAtPastTime()) return;
    const candidate = this.current;
    if (this.busy || candidate === undefined) return;
    this.recordVerdict("ambiguous", "ambiguous mark", () =>
      this.forgetSeedPoints(),
    );
    const { state } = this;
    const threshold = scoreFloor(state.filter.value, state.scoreRange.value);
    this.connection.traceEndpoints
      .write(
        this.branchId,
        ambiguousEnd(candidate.lineId, candidate.pointA, threshold),
      )
      .catch((e: unknown) => {
        StatusMessage.showTemporaryMessage(
          `Could not write the trace end: ${e}`,
          5000,
        );
      });
  }

  private recordVerdict(
    decision: "reject" | "defer" | "ambiguous",
    noun: string,
    onRecorded?: () => void,
  ) {
    if (this.busy || this.current === undefined) return;
    if (this.connection.refusesAtPastTime()) return;
    const decided = this.current;
    const depth = this.currentDepth;
    const timing = this.clock?.decide();
    this.decided.add(decided.lineId);
    const seedRoot = this.state.seedRoot.value;
    if (decision === "reject" && seedRoot !== undefined) {
      void this.endController.afterReject(
        decided,
        seedRoot,
        depth,
        this.decided,
      );
    } else {
      this.showCurrent();
    }
    this.graphServer
      .postCandidateDecision(
        { lineId: decided.lineId, decision, timing, depth },
        this.branchId,
      )
      .then(onRecorded)
      .catch((e: unknown) => {
        StatusMessage.showTemporaryMessage(
          `Failed to record ${noun}: ${e}`,
          5000,
        );
      });
  }

  async accept() {
    const seedRoot = this.state.seedRoot.value;
    if (this.busy || this.current === undefined || seedRoot === undefined) {
      return;
    }
    const accepted = this.current;
    const acceptedDepth = this.currentDepth;
    const timing = this.clock?.decide();
    // Leaving the trace or switching branch mid-merge: the end check belongs
    // to the trace this accept started in.
    const generation = this.traceGeneration;
    const sameTrace = () => generation === this.traceGeneration;
    this.setBusy(true);
    this.clearAnnotation();
    this.setProgress("Merging…");

    // Started before the merge on purpose: the partner root stops existing the
    // moment it is absorbed, so afterwards there is no id left to ask about.
    const childrenRead = this.readChildren(accepted.partnerRootId);
    const children = childrenOrNone(childrenRead);
    // Read before the merge for the same reason; an unreadable skeleton asks about no end.
    const ends = this.partnerEnds(accepted).catch(() => []);

    let merged: { root: bigint; operationId: number };
    try {
      merged = await this.connection.mergeSelections(
        {
          rootId: seedRoot,
          segmentId: accepted.selfPieceId,
          position: accepted.pointA,
        },
        {
          rootId: accepted.partnerRootId,
          segmentId: accepted.partnerPieceId,
          position: accepted.pointB,
        },
      );
    } catch (e) {
      // The candidate stays current so the right arrow retries it; a locked
      // root usually frees up within seconds.
      this.setFailure(`Merge failed: ${e}`);
      this.setBusy(false);
      return;
    }
    this.decided.add(accepted.lineId);
    this.acceptedLines.record(this.branchId, {
      score: accepted.score,
      lineId: accepted.lineId,
      depth: acceptedDepth,
      operationId: merged.operationId > 0 ? merged.operationId : undefined,
      pieceA: accepted.selfPieceId,
      pieceB: accepted.partnerPieceId,
      pointA: accepted.pointA,
      pointB: accepted.pointB,
    });
    if (sameTrace()) this.endController.noteAccept(accepted);
    // The edit handler skips the trace's own merges (the trace is busy), so the
    // roots they retire are recorded here. Without this, leaving the trace put
    // the pre-merge seed back on screen: a dead id still drawn from cached mesh
    // and chunks, which no click in 3D could deselect.
    this.retired.retireAccept(
      [seedRoot, accepted.partnerRootId].filter((root) => root !== merged.root),
    );
    this.state.seedRoot.value = merged.root;
    this.showOnly(merged.root);

    this.graphServer
      .postCandidateDecision(
        {
          lineId: accepted.lineId,
          decision: "accept",
          operationId: merged.operationId > 0 ? merged.operationId : undefined,
          timing,
          depth: acceptedDepth,
        },
        this.branchId,
      )
      .catch((e: unknown) => {
        StatusMessage.showTemporaryMessage(
          `Failed to record acceptance: ${e}`,
          5000,
        );
      });

    this.pool = prependChildren(
      this.prunedPool(),
      await children,
      acceptedDepth,
      this.decided,
    );
    if (sameTrace()) {
      void this.endController.afterAccept(
        accepted,
        childrenRead,
        ends,
        seedRoot,
        acceptedDepth,
        this.decided,
      );
    }
    this.setBusy(false);
    void this.refreshGraphContext();
  }

  /**
   * Where the segment about to be merged in ends, farthest from the contact
   * first; none when the graph has no skeletons or this one is unreadable.
   */
  private async partnerEnds(accepted: EdgeCandidate): Promise<Float32Array[]> {
    const coordinateSpace = this.layer.manager.root.coordinateSpace.value;
    const contactNm = globalToNanometres(accepted.pointB, coordinateSpace);
    if (contactNm === undefined) return [];
    const skeleton = await this.connection.graph.fetchSegmentSkeleton(
      accepted.partnerRootId,
    );
    return segmentEndsNm(skeleton, contactNm).flatMap((endNm) => {
      const end = nanometresToGlobal(endNm, coordinateSpace);
      return end === undefined ? [] : [end];
    });
  }

  /**
   * The candidates of a segment about to be merged in — the next level down.
   *
   * No sphere: the sphere seeds the trace and nothing more. Once a direction is
   * taken, following it is the whole point, and the branch may well leave the
   * region it started in.
   */
  private readChildren(
    partnerRoot: bigint,
    { consistent = false }: { consistent?: boolean } = {},
  ): Promise<EdgeCandidate[]> {
    return this.graphServer.fetchCandidates(partnerRoot, {
      limit: CANDIDATE_FETCH_LIMIT,
      minPieceVoxels: this.state.minPieceVoxels.value,
      rejectedBy: this.state.rejectedBy.value,
      branchId: this.branchId,
      consistent,
    });
  }

  /**
   * Drop what the graph has answered for us, on positive evidence only.
   *
   * Equivalences arrive with the chunks that are loaded, so a piece far from
   * the camera commonly resolves to nothing at all. Treating that silence as
   * "not in my segment" would quietly delete the far half of the queue, which
   * is exactly the part a depth-first walk is heading towards.
   */
  /**
   * The current versions of the candidates a carve touched.
   *
   * Asked per candidate, in a small sphere around its own contact point: a
   * re-bind keeps the contact and only changes the piece, so the answer there is
   * exactly the re-bound candidate. Asking for the seed's whole candidate list
   * instead returns its top scores only, and on a large neuron the candidate
   * under review is often not among them — it was then dropped and the trace
   * moved on to another. Consistent reads, because a plain one goes to a replica
   * that has not seen the carve yet.
   */
  private async fetchAfterCarve(
    seedRoot: bigint,
    affected: readonly EdgeCandidate[],
    carved: ReadonlySet<bigint>,
  ): Promise<EdgeCandidate[]> {
    const radius = traceSphereSemiAxes(
      CARVE_REFRESH_RADIUS_NM,
      this.layer.manager.root.coordinateSpace.value,
    );
    const around = async (candidate: EdgeCandidate) => {
      if (radius === undefined) {
        return childrenOrNone(
          this.readChildren(seedRoot, { consistent: true }),
        );
      }
      try {
        return await this.fetchInSphere(seedRoot, candidate.pointA, radius);
      } catch {
        return [];
      }
    };
    const targets = affected.slice(0, CARVE_REFRESH_MAX_CANDIDATES);
    const wanted = new Set(targets.map((candidate) => candidate.lineId));
    let fresh = (await Promise.all(targets.map(around))).flat();
    // A fallback, not the mechanism: the consistent read should already see
    // the re-bind.
    for (const delayMs of EMPTY_RETRY_DELAYS_MS) {
      const stale = fresh.some(
        (candidate) =>
          wanted.has(candidate.lineId) && namesAny(candidate, carved),
      );
      if (!stale) break;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      fresh = (await Promise.all(targets.map(around))).flat();
    }
    return fresh;
  }

  // Consistent: straight after an edit the roots asked about are brand new.
  private fetchInSphere(
    seedRoot: bigint,
    center: ArrayLike<number>,
    semiAxes: ArrayLike<number>,
  ): Promise<EdgeCandidate[]> {
    return this.graphServer.fetchCandidates(seedRoot, {
      limit: SPHERE_FETCH_LIMIT,
      minPieceVoxels: this.state.minPieceVoxels.value,
      rejectedBy: this.state.rejectedBy.value,
      branchId: this.branchId,
      consistent: true,
      center: [center[0], center[1], center[2]],
      radius: [semiAxes[0], semiAxes[1], semiAxes[2]],
    });
  }

  /**
   * Whether a queued candidate passes the shared filters, as far as the queue
   * can answer: a side none of them has semantics for is not filtered.
   */
  private shownCandidates(): (candidate: EdgeCandidate) => boolean {
    const verdict = this.candidateVerdicts();
    return (candidate) => verdict(candidate) === true;
  }

  private candidateVerdicts(
    graph: GraphFacts = this.connection.pieceGraph,
  ): (candidate: EdgeCandidate) => Verdict {
    const tree = this.state.filter.value;
    const range = this.state.scoreRange.value;
    const known = this.poolSemanticsKnown();
    return (candidate) =>
      withinScoreRange(candidate.score, range)
        ? subjectVerdict(edgeCandidateSubject(candidate), tree, known, graph)
        : false;
  }

  /** undefined = the trace's own filters, as the end check's `verdict` dep. */
  private endCheckVerdicts(
    threshold: number | undefined,
    graph: GraphFacts = this.connection.pieceGraph,
  ): (candidate: EdgeCandidate) => Verdict {
    if (threshold === undefined) return this.candidateVerdicts(graph);
    return endCheckVerdict(
      this.state.filter.value,
      this.state.scoreRange.value,
      threshold,
      this.poolSemanticsKnown(),
      graph,
    );
  }

  private poolSemanticsKnown() {
    return semanticsKnown(
      this.pool.map((entry) => edgeCandidateSubject(entry.candidate)),
    );
  }

  /** The candidate partner's current root, or the one it was fetched with. */
  private rootOfPiece(candidate: EdgeCandidate): bigint {
    const root = this.segmentsState.segmentEquivalences.get(
      candidate.partnerPieceId,
    );
    return root === candidate.partnerPieceId ? candidate.partnerRootId : root;
  }

  private prunedPool(): PoolEntry[] {
    const seedRoot = this.state.seedRoot.value;
    if (seedRoot === undefined) return [];
    const { segmentEquivalences } = this.segmentsState;
    const rootOf = (piece: bigint) => {
      const root = segmentEquivalences.get(piece);
      return root === piece ? undefined : root;
    };
    return prunePool(this.pool, (candidate) => {
      // The partner is already inside: that merge has happened, by our hand or
      // someone else's, and the question is gone with it.
      if (rootOf(candidate.partnerPieceId) === seedRoot) return false;
      // Our own side left the segment: a split cut it away, and its candidates
      // went with it.
      const selfRoot = rootOf(candidate.selfPieceId);
      return selfRoot === undefined || selfRoot === seedRoot;
    });
  }

  private setBusy(value: boolean) {
    this.busy = value;
    this.changed.dispatch();
  }

  get isBusy() {
    return this.busy;
  }

  // A read that comes back as one of the roots the edit just retired is a
  // lagging replica, not an answer. Retry on the same ladder the empty-candidate
  // refetch uses.
  private async getRootRetrying(pieceId: bigint, oldRoots: Uint64Set) {
    const retired = new Set<bigint>(oldRoots);
    let resolved = await this.graphServer.getRoot(pieceId, 0, this.branchId);
    for (const delayMs of EMPTY_RETRY_DELAYS_MS) {
      if (!isStaleRoot(resolved, retired)) break;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      resolved = await this.graphServer.getRoot(pieceId, 0, this.branchId);
    }
    return resolved;
  }

  /**
   * Re-resolve the trace after someone edited the graph — a manual merge, or a
   * cut of the candidate segment, which is the workflow when a candidate turns
   * out to contain a merger. Both the seed and the partner get new root ids, so
   * the trace follows their pieces, which survive re-rooting.
   */
  private async onGraphEdited(oldRoots: Uint64Set, newRoots: Uint64Set) {
    if (this.bindings === undefined || this.busy) return;
    // A graph answer landing mid-refresh would re-pick against a cleared cache.
    ++this.graphToken;
    this.endController.forgetPrepared();
    this.retired.retire([...oldRoots].filter((id) => !newRoots.has(id)));
    // Taken now, synchronously: the notification that fired this is the edit
    // the carved pieces belong to.
    const carved = this.connection.takeCarvedPieces();
    if (carved.size > 0) {
      for (const id of newRoots) this.splitParts.add(id);
    }
    // Likewise which pieces each retired root held. A merge notifies before it
    // rewrites the equivalences, so this is the last moment the map can say
    // which pieces the segment merged into the seed brought with it.
    const { segmentEquivalences } = this.segmentsState;
    const piecesBefore = new Map<bigint, ReadonlySet<bigint>>();
    for (const root of oldRoots) {
      piecesBefore.set(root, new Set(segmentEquivalences.setElements(root)));
    }
    await this.refreshFromSeedPiece(oldRoots, newRoots, carved, piecesBefore);
    void this.refreshGraphContext();
  }

  /**
   * Take back the last graph edit and put its candidate back on the table.
   *
   * Undo is graph-wide, not trace-local: control+Z takes back whatever was
   * edited last, which is what a proofreader who just made a mistake expects.
   * The candidate popped here is therefore the trace's last accept, which is the
   * same thing only when the accept was also the last edit — the common case,
   * and an over-eager offer is cheaper than a candidate that can never be
   * revisited.
   */
  /**
   * Undo reaches back to the current seed and no further. Each seed is its own
   * piece of work; pressing Ctrl+Z once too often used to start taking back
   * the edits of the seed before.
   */
  canUndo(): boolean {
    return (
      this.connection.canUndo() && this.connection.undoTop() !== this.undoFloor
    );
  }

  async undoLast() {
    if (this.bindings === undefined || this.busy) return;
    const endpointMark = this.endController.newestEndpointMark();
    const editedSinceEndpoint =
      endpointMark !== (this.connection.undoTop() ?? NO_GRAPH_EDIT);
    if (
      endpointMark !== undefined &&
      !editedSinceEndpoint &&
      (await this.endController.undo())
    ) {
      return;
    }
    if (!this.canUndo()) {
      this.setStatus("Nothing to undo for this seed");
      return;
    }
    this.endController.interrupt();
    this.setBusy(true);
    this.setProgress("Undoing…");
    try {
      // Only forget an accept when something actually reverted. An empty undo
      // stack and a failed revert both leave the graph as it was, and popping
      // then would re-offer a candidate whose merge is still in place while
      // quietly draining the list.
      if (await this.connection.undo()) {
        const lastAccepted = this.acceptedLines.forgetNewest();
        this.endController.forgetAccept();
        if (lastAccepted !== undefined) {
          this.decided.delete(lastAccepted);
          // Undo revives the seed and candidate that accept retired: hiding
          // them again has to dim them, not drop them.
          this.retired.undoAccept();
        }
      }
    } finally {
      // Undo does not carry the retired root set the way a graph edit
      // notification does, so there is nothing to retry a stale read
      // against here.
      await this.refreshFromSeedPiece(new Uint64Set());
      this.setBusy(false);
      void this.refreshGraphContext();
    }
  }

  private async refreshFromSeedPiece(
    oldRoots: Uint64Set,
    newRoots?: Uint64Set,
    carved: ReadonlySet<bigint> = new Set(),
    piecesBefore: ReadonlyMap<bigint, ReadonlySet<bigint>> = new Map(),
  ) {
    // piece -> root reads go through a materialized view that lags an edit by
    // a moment, so a merge can keep answering with a root it just retired even
    // after getRootRetrying has exhausted its retries. Showing that id renders
    // nothing: both originals are gone and the segment that replaced them was
    // never made visible. When the edit produced exactly one root — every
    // merge — that root is the answer the lookup is failing to give.
    const replacement =
      newRoots !== undefined && newRoots.size === 1
        ? [...newRoots][0]
        : undefined;
    const retiredByEdit = new Set<bigint>(oldRoots);
    // An edit is not a reason to throw away what the proofreader has on screen.
    // showOnly() is for deliberate resets (seeding, accepting, rejecting); here
    // the view is reconciled instead: drop the roots this edit retired, show
    // the roots it created, keep everything else, and make sure the role
    // segments are present.
    const reconcile = (seed: bigint, candidate?: bigint) => {
      const { segmentsState } = this;
      for (const id of oldRoots) {
        if (newRoots !== undefined && newRoots.has(id)) continue;
        segmentsState.visibleSegments.delete(id);
        segmentsState.selectedSegments.delete(id);
      }
      for (const id of newRoots ?? []) {
        segmentsState.visibleSegments.add(id);
        segmentsState.selectedSegments.add(id);
      }
      for (const id of candidate === undefined ? [seed] : [seed, candidate]) {
        segmentsState.visibleSegments.add(id);
        segmentsState.selectedSegments.add(id);
      }
      this.applyRoleColors(seed, candidate);
    };
    const resolveRoot = async (pieceId: bigint) => {
      // The edit's own response has already rewritten piece -> root in the
      // equivalences: a split applies its components, a merge its pieces. That
      // is the answer. The server is asked only for a piece the map does not
      // hold, because its replica can lag the write — which is how a split of
      // the seed left the trace on a dead root and painted the halves yellow.
      const known = this.segmentsState.segmentEquivalences.get(pieceId);
      if (known !== pieceId && !retiredByEdit.has(known)) return known;
      const resolved = await this.getRootRetrying(pieceId, oldRoots);
      return replacement !== undefined && isStaleRoot(resolved, retiredByEdit)
        ? replacement
        : resolved;
    };
    // The edit notification fires before a merge has applied its pieces to the
    // equivalences; letting its synchronous remainder run first is what makes
    // the map above the current answer.
    await Promise.resolve();
    // Prefer the seed's own piece; the candidate's is the fallback for a trace
    // restored from a link, which carries no piece.
    const seedPiece = this.seedPieceId ?? this.current?.selfPieceId;
    const seedRoot = this.state.seedRoot.value;
    if (seedRoot === undefined) return;
    const token = ++this.fetchToken;
    this.setProgress("Refreshing after edit…");
    try {
      // Resolving the seed's own piece is what makes a cut safe: whichever side
      // of the cut that piece landed on is the segment the proofreader is on.
      if (seedPiece !== undefined) {
        const resolved = await resolveRoot(seedPiece);
        if (token !== this.fetchToken) return;
        this.state.seedRoot.value = resolved;
      }
    } catch (e) {
      if (token !== this.fetchToken) return;
      this.setFailure(`Failed to re-resolve the seed: ${e}`);
      return;
    }
    if (token !== this.fetchToken) return;
    const resolvedSeedRoot = this.state.seedRoot.value!;

    // An edit that only re-rooted the candidate under review is not a reason to
    // throw away the review queue: follow the partner's piece and redraw in
    // place, so the proofreader keeps their position.
    // A carve's response already says whether it cut the candidate, and asking
    // the server instead is asking a view that lags the write: straight after
    // the cut it still answers the carved piece with its old root, which read
    // as a candidate merely re-rooted and drew it uncut.
    const candidateWasCut =
      this.current !== undefined &&
      (carved.has(this.current.partnerPieceId) ||
        carved.has(this.current.selfPieceId));
    if (this.current !== undefined) {
      let newPartnerRoot: bigint;
      try {
        newPartnerRoot = candidateWasCut
          ? 0n
          : await resolveRoot(this.current.partnerPieceId);
      } catch (e) {
        if (token !== this.fetchToken) return;
        this.setFailure(`Failed to re-resolve the candidate: ${e}`);
        return;
      }
      if (token !== this.fetchToken) return;
      const outcome = classifyCandidateEdit(
        resolvedSeedRoot !== seedRoot,
        resolvedSeedRoot,
        newPartnerRoot,
      );
      if (outcome === "superseded") {
        // A cut replaced one of the two pieces. Which half now holds the
        // candidate is the server's answer, not a guess worth making here. The
        // queue keeps its order, but every entry is swapped for the server's
        // current version: the queued copy still names the retired piece and
        // its old root, which is what drew the candidate uncut until a reload.
        this.setProgress("Segment was cut — reloading candidates…");
        // The candidate on screen, and anything else queued on a carved piece.
        const affected = new Map<bigint, EdgeCandidate>([
          [this.current.lineId, this.current],
        ]);
        for (const { candidate } of this.pool) {
          if (namesAny(candidate, carved)) {
            affected.set(candidate.lineId, candidate);
          }
        }
        const fresh = await this.fetchAfterCarve(
          resolvedSeedRoot,
          [...affected.values()],
          carved,
        );
        if (token !== this.fetchToken) return;
        this.current = undefined;
        this.clearAnnotation();
        reconcile(resolvedSeedRoot);
        // Whatever still names a carved piece is the view's stale answer, not
        // a candidate: leaving it out beats drawing it whole.
        this.pool = prunePool(
          refreshEntries(this.prunedPool(), fresh),
          (candidate) => !namesAny(candidate, carved),
        );
        if (remainingCount(this.pool, this.decided) === 0) {
          await this.loadCandidates({
            retryWhenEmpty: true,
            moveCamera: false,
          });
          return;
        }
        this.showCurrent({ moveCamera: false });
        return;
      }
      if (outcome === "rerooted") {
        this.current = { ...this.current, partnerRootId: newPartnerRoot };
        reconcile(resolvedSeedRoot, newPartnerRoot);
        this.reportCandidate(this.current);
        return;
      }
      if (outcome === "absorbed") {
        this.decided.add(this.current.lineId);
      }
    }
    this.current = undefined;
    this.clearAnnotation();
    reconcile(resolvedSeedRoot);
    this.pool = this.prunedPool();
    // A merge into the seed made by hand is an accept the trace did not make:
    // what came in brings its own candidates, and they go on the stack the
    // same way an accepted candidate's do.
    const broughtIn = piecesMergedIntoSeed(
      seedRoot,
      resolvedSeedRoot,
      newRoots,
      piecesBefore,
    );
    if (broughtIn.size > 0) {
      const children = await this.candidatesOfPieces(
        resolvedSeedRoot,
        broughtIn,
      );
      if (token !== this.fetchToken) return;
      this.pool = prependChildren(
        this.pool,
        children,
        this.currentDepth,
        this.decided,
      );
    }
    if (remainingCount(this.pool, this.decided) === 0) {
      // The edit answered or cut away everything queued, so there is no walk
      // left to preserve and the seed is the only thing still worth asking.
      await this.loadCandidates({ retryWhenEmpty: true, moveCamera: false });
      return;
    }
    this.showCurrent({ moveCamera: false });
  }

  /**
   * The seed's candidates that start on one of these pieces. The server has no
   * filter by piece, so the whole segment is asked — with a wide limit, since
   * the merged-in part's candidates compete with the rest of a large seed —
   * and read consistently, because the merge was a moment ago.
   */
  private async candidatesOfPieces(
    seedRoot: bigint,
    pieces: ReadonlySet<bigint>,
  ): Promise<EdgeCandidate[]> {
    try {
      const all = await this.graphServer.fetchCandidates(seedRoot, {
        limit: SPHERE_FETCH_LIMIT,
        minPieceVoxels: this.state.minPieceVoxels.value,
        rejectedBy: this.state.rejectedBy.value,
        branchId: this.branchId,
        consistent: true,
      });
      return all.filter((candidate) => pieces.has(candidate.selfPieceId));
    } catch {
      return [];
    }
  }
}

/**
 * Drives split error detection: scoring every piece of what is on screen by the
 * best merge candidate it still offers, and painting it green-to-red so the eye
 * finds the likely splits without reading a list. Only the segment's own pieces
 * are painted; the candidates themselves are not loaded.
 *
 * Lives on the connection for the same reason the debug overlay does — looking
 * at where the work is only pays off if you can then pick up a tool and go
 * there, and a tool activation would tear this down at that exact moment.
 */
/**
 * Selecting the segment being proofread, with a click in 2D: in 3D the pick
 * is whatever mesh face is nearest, which after a cut can be a piece of a
 * segment that no longer contains the one the proofreader meant.
 */
class ProofreadSegmentSession extends RefCounted {
  readonly changed = new NullarySignal();
  private pickBindings: RefCounted | undefined;

  constructor(
    private connection: GraphConnection,
    private layer: SegmentationUserLayer,
    readonly segment: ProofreadSegment,
  ) {
    super();
    this.registerDisposer(() => this.stopPicking());
    this.registerDisposer(segment.changed.add(() => this.changed.dispatch()));
    const showPoint = () => connection.setSegmentPoint(segment.point.value);
    this.registerDisposer(segment.point.changed.add(showPoint));
    showPoint();
  }

  get piece(): bigint | undefined {
    return this.segment.piece.value;
  }

  get picking(): boolean {
    return this.pickBindings !== undefined;
  }

  /** Escape leaves without a segment chosen, and `onCancel` says so. */
  pick(onCancel?: () => void) {
    if (this.picking) return;
    // The sphere is placed with the same Ctrl+click.
    this.connection.state.zettaTraceState.aiming.value = false;
    this.pickBindings = bindModeInputs(
      this.layer,
      PROOFREAD_SEGMENT_PICK_INPUT_EVENT_MAP,
      { "proofread-segment-pick": () => this.selectUnderCursor() },
    );
    this.connection.pointPlacement.begin({
      message: PICK_SEGMENT_MESSAGE,
      onCancel: () => {
        this.stopPicking();
        onCancel?.();
      },
    });
    this.changed.dispatch();
  }

  goTo() {
    const point = this.segment.point.value;
    if (point === undefined) return;
    this.layer.manager.root.globalPosition.value = Float32Array.from(point);
  }

  clear() {
    this.stopPicking();
    this.segment.clear();
  }

  /**
   * The segment's root on the current branch, if it has one there. Nothing
   * when the time or branch changed before the answer came.
   */
  async root(): Promise<bigint | undefined> {
    const piece = this.piece;
    if (piece === undefined) return undefined;
    const known =
      this.layer.displayState.segmentationGroupState.value.segmentEquivalences.get(
        piece,
      );
    if (known !== piece) return known;
    const { graph, viewChange } = this.connection;
    const root = await graph.graphServer.getRoot(
      piece,
      0,
      graph.branchId.value,
    );
    return this.connection.isCurrentView(viewChange) ? root : undefined;
  }

  private stopPicking() {
    if (this.pickBindings === undefined) return;
    this.pickBindings.dispose();
    this.pickBindings = undefined;
    this.connection.pointPlacement.end();
    this.changed.dispatch();
  }

  private selectUnderCursor() {
    const { mouseState } = this.layer.manager.root.layerSelectedValues;
    if (mouseState.pickedRenderLayer instanceof PerspectiveViewRenderLayer) {
      StatusMessage.showTemporaryMessage(
        SEGMENT_PICK_IN_2D_MESSAGE,
        MESSAGE_DURATION_MS,
      );
      return;
    }
    const { value: rootId, baseValue: pieceId } =
      this.layer.displayState.segmentSelectionState;
    if (!rootId || !pieceId) return;
    const position = mouseState.unsnappedPosition;
    this.layer.displayState.segmentationGroupState.value.visibleSegments.add(
      rootId,
    );
    this.stopPicking();
    this.segment.select(
      pieceId,
      position.length >= 3
        ? Float32Array.of(position[0], position[1], position[2])
        : undefined,
    );
  }
}

class CandidateOverviewSession extends RefCounted {
  readonly changed = new NullarySignal();
  status = "";
  private fetchToken = 0;
  // The one segment being scored, resolved from the seed piece.
  private targetRoot: bigint | undefined;
  private pieces: PieceOverview[] = [];
  // Positions come from the mesh manifest, which can take many seconds on a
  // segment the server has not seen lately; scoring never waits for it.
  private spheres: Promise<Map<bigint, PieceSphere>> = Promise.resolve(
    new Map(),
  );
  // Flagged pieces, strongest first: the order the arrows step through.
  private ranked: PieceOverview[] = [];
  private focusIndex = -1;
  private bindings: RefCounted | undefined;
  private resumeAfterTrace = false;
  // The filter's piece graph is still loading: the count is not final yet.
  private graphPending = false;
  // The colour map is shared with the debug overlay, so clearing it on the way
  // out would wipe whatever took our place. Only what we painted is ours to
  // erase; relying on which listener happens to run first would work today and
  // break the first time one is added.
  private painted = false;
  private repainting = false;
  private priorHighlightColor: vec4 | undefined;

  constructor(
    private connection: GraphConnection,
    private layer: SegmentationUserLayer,
    private state: CalcadaOverviewState,
    private segmentSession: ProofreadSegmentSession,
  ) {
    super();
    // Each layer's detection is its own entry, like the trace's.
    const detectionModeInstance = ++splitDetectionModeInstances;
    this.registerDisposer(
      publishModeWhile(modeShortcuts, state.active, {
        id: `split-detection-${detectionModeInstance}`,
        title: "Split errors",
        priority: SPLIT_DETECTION_MODE_PRIORITY,
        shortcuts: SPLIT_DETECTION_MODE_SHORTCUTS,
      }),
    );
    this.registerDisposer(
      state.active.changed.add(() => {
        if (state.active.value) {
          // It scores the live graph, whatever time is shown.
          if (connection.refusesAtPastTime()) {
            state.active.value = false;
            return;
          }
          // Three things want the piece-view display state, and only one can
          // have it. A running trace is the loudest of them: it reduces the
          // view to a seed and a candidate, and reasserts its role colours
          // whenever anything else writes the shared colour map, so an overview
          // drawn underneath it is painted and immediately painted over.
          connection.state.calcadaDebugState.active.value = false;
          connection.state.zettaTraceState.aiming.value = false;
          connection.state.zettaTraceState.active.value = false;
          this.enter();
        } else {
          this.exit();
        }
      }),
    );
    this.registerDisposer(() => this.bindings?.dispose());
    this.registerDisposer(state.display.changed.add(() => this.repaint()));
    this.registerDisposer(
      connection.state.calcadaDebugState.active.changed.add(() => {
        if (connection.state.calcadaDebugState.active.value) {
          state.active.value = false;
        }
      }),
    );
    // Starting a trace is choosing to look at one candidate, which is the
    // opposite of surveying a whole segment for where to start. Detection that
    // was on comes back when the trace ends, scored afresh: the trace's merges
    // changed the segment.
    this.registerDisposer(
      connection.state.zettaTraceState.active.changed.add(() => {
        if (connection.state.zettaTraceState.active.value) {
          this.resumeAfterTrace = state.active.value;
          state.active.value = false;
          return;
        }
        const resume = resumesAfterTrace({
          wasActive: this.resumeAfterTrace,
          onMain: connection.graph.branchId.value === MAIN_BRANCH_ID,
          segmentChosen: segmentSession.piece !== undefined,
        });
        this.resumeAfterTrace = false;
        if (resume) state.active.value = true;
      }),
    );
    this.registerDisposer(
      segmentSession.segment.piece.changed.add(() => {
        this.forget();
        void this.sync();
      }),
    );
    // The threshold is the trace's, shared on purpose. Every filter works on
    // scores already fetched, so moving one is a repaint rather than a query.
    const repaint = () => void this.refreshGraphContext();
    for (const signal of connection.state.zettaTraceState
      .candidateFilterSignals) {
      this.registerDisposer(signal.changed.add(repaint));
    }
    // Size and whose rejections count are the trace's filters too, but they
    // decide which candidates the server returns, so the scores are refetched.
    const rescore = this.registerCancellable(
      debounce(() => {
        if (!state.active.value) return;
        this.targetRoot = undefined;
        void this.sync();
      }, FILTER_INPUT_DEBOUNCE_MS),
    );
    const { zettaTraceState } = connection.state;
    this.registerDisposer(
      zettaTraceState.minPieceVoxels.changed.add(() => rescore()),
    );
    this.registerDisposer(
      zettaTraceState.rejectedBy.changed.add(() => rescore()),
    );
    // Other segments stay on screen in their own colours; showing or hiding
    // one only changes what the temporary visible set has to carry.
    const followScreen = this.registerCancellable(
      debounce(() => this.repaint(), FILTER_INPUT_DEBOUNCE_MS),
    );
    this.registerDisposer(
      this.segmentsState.visibleSegments.changed.add(() => followScreen()),
    );
    // Detection lives in the Trace tab, which on main shows nothing but the way
    // to a branch — so there it would be on with no switch to turn it off. On
    // any other branch the scores are that branch's, so the segment is found
    // again from its piece and scored afresh.
    this.registerDisposer(
      connection.graph.branchId.changed.add(() => {
        if (!state.active.value) return;
        if (connection.graph.branchId.value === MAIN_BRANCH_ID) {
          state.active.value = false;
          return;
        }
        this.forget();
        void this.sync();
      }),
    );
    if (
      state.active.value &&
      (connection.graph.branchId.value === MAIN_BRANCH_ID ||
        connection.isAtPastTime)
    ) {
      state.active.value = false;
    }
    // A tool that paints pieces itself (merge, multicut) resets the shared
    // colour map, and the mesh then shows every piece in its own hash colour
    // under the highlight this mode leaves on. Paint again whenever ours is gone.
    const { displayState } = this;
    for (const signal of [
      displayState.tempSegmentStatedColors2d.value.changed,
      displayState.useTempSegmentStatedColors2d.changed,
      displayState.highlightColor.changed,
      displayState.unstatedFragmentsUseSegmentColor.changed,
    ]) {
      this.registerDisposer(signal.add(() => this.reassertColors()));
    }
    // A link can arrive with detection already on; nothing changes to set it
    // going then.
    if (state.active.value) this.enter();
  }

  get focus(): SplitDetectionFocus | undefined {
    const total = this.ranked.length;
    if (total === 0) return undefined;
    const piece = this.ranked[this.focusIndex];
    if (piece === undefined) return { total };
    return { index: this.focusIndex, total, piece };
  }

  previousPiece() {
    this.step(-1);
  }

  nextPiece() {
    this.step(1);
  }

  /** Back to the piece on show, after panning away from it. */
  showFocus() {
    const piece = this.ranked[this.focusIndex];
    if (piece !== undefined) void this.goToPiece(piece);
  }

  /**
   * An edit rewrote roots. The segment is found again from its piece, which
   * is what survives a merge or a cut, and scored afresh.
   */
  onGraphEdited(oldRoots: Uint64Set) {
    const { targetRoot } = this;
    if (targetRoot === undefined) return;
    if (!oldRoots.has(targetRoot)) {
      void this.refreshGraphContext();
      return;
    }
    this.targetRoot = undefined;
    void this.sync();
  }

  private get segmentsState() {
    return this.layer.displayState.segmentationGroupState.value;
  }

  private get displayState() {
    return this.layer.displayState;
  }

  // A side none of the scored pieces has semantics for is not filtered by
  // class, or naming a class on such a graph would hide every piece.
  private passesOn(
    graph: GraphFacts = this.connection.pieceGraph,
  ): (piece: PieceOverview) => boolean {
    return piecesPassing(
      this.pieces,
      currentCandidateFilter(this.connection.state.zettaTraceState),
      graph,
    );
  }

  /** Fetch the piece graph the filter reads around every scored piece. */
  private async refreshGraphContext() {
    const { pieceGraph } = this.connection;
    const token = this.fetchToken;
    this.graphPending = true;
    this.repaint();
    try {
      const filled = await pieceGraph.fill((graph) => {
        const passes = this.passesOn(graph);
        // A piece with no candidate is painted as fine without asking.
        for (const piece of this.pieces) {
          if (piece.candidateCount > 0) passes(piece);
        }
      });
      if (filled) warnIfGraphTruncated(pieceGraph);
    } catch (e) {
      if (token === this.fetchToken) {
        this.graphPending = false;
        this.setStatus(`Could not load the piece graph: ${e}`);
      }
      return;
    } finally {
      if (token === this.fetchToken) this.graphPending = false;
    }
    if (token === this.fetchToken) this.repaint();
  }

  private enter() {
    if (this.bindings === undefined) {
      this.bindings = bindModeInputs(
        this.layer,
        SPLIT_DETECTION_INPUT_EVENT_MAP,
        {
          "split-detection-previous": () => this.previousPiece(),
          "split-detection-next": () => this.nextPiece(),
          ...plusMinusHandlers(
            SPLIT_DETECTION_KEYS_MODE,
            this.connection.state.zettaTraceState,
          ),
        },
      );
    }
    // Nothing to show until a segment is selected: ask for one where the user
    // looks, and give up on detection if they decline.
    const { segmentSession, state } = this;
    if (segmentSession.piece === undefined) {
      segmentSession.pick(() => {
        if (segmentSession.piece === undefined) state.active.value = false;
      });
    }
    void this.sync();
  }

  private exit() {
    this.bindings?.dispose();
    this.bindings = undefined;
    // A trace that draws the same points replaces these when it is ready;
    // clearing them first made them blink as the sphere went down.
    const { zettaTraceState } = this.connection.state;
    this.forget({
      keepPoints:
        zettaTraceState.active.value && zettaTraceState.showSplitPoints.value,
    });
    this.setStatus("");
  }

  /** The segment scored last, for a trace taking over to draw at once. */
  get scored(): { root: bigint; pieces: PieceOverview[] } | undefined {
    const { targetRoot, pieces } = this;
    return targetRoot === undefined ? undefined : { root: targetRoot, pieces };
  }

  private forget({ keepPoints = false } = {}) {
    ++this.fetchToken;
    this.targetRoot = undefined;
    this.pieces = [];
    this.spheres = Promise.resolve(new Map());
    this.ranked = [];
    this.focusIndex = -1;
    this.clearColors();
    if (!keepPoints) this.connection.setSplitErrorPoints([]);
  }

  private setStatus(text: string) {
    this.status = text;
    this.changed.dispatch();
  }

  /**
   * Score the seed's segment. A whole-segment query takes seconds, so a
   * segment already scored is not asked about again until its root changes or
   * a filter the server applies does.
   */
  private async sync() {
    if (!this.state.active.value) return;
    const seedPiece = this.segmentSession.piece;
    if (seedPiece === undefined) {
      this.forget();
      this.setStatus(NO_SEGMENT_STATUS);
      return;
    }
    if (this.targetRoot !== undefined) {
      this.repaint();
      return;
    }
    const token = ++this.fetchToken;
    const { graph } = this.connection;
    const traceState = this.connection.state.zettaTraceState;
    // Scoring a whole segment takes seconds. Without saying so the checkbox
    // looks like it did nothing at all.
    this.setStatus(SCORING_SEGMENT_STATUS);
    let root: bigint;
    let pieces: PieceOverview[];
    try {
      const branchId = graph.branchId.value;
      root = await graph.graphServer.getRoot(seedPiece, 0, branchId);
      if (token === this.fetchToken) this.loadSpheres(root);
      pieces = await graph.graphServer.fetchCandidateOverview(root, {
        branchId,
        minPieceVoxels: traceState.minPieceVoxels.value,
        rejectedBy: traceState.rejectedBy.value,
      });
    } catch (e) {
      if (token === this.fetchToken) {
        this.setStatus(`Failed to score the segment: ${e}`);
      }
      return;
    }
    if (token !== this.fetchToken) return;
    this.targetRoot = root;
    this.pieces = pieces;
    this.focusIndex = -1;
    this.segmentsState.visibleSegments.add(root);
    // The camera stays where the seed was placed: the list starts on the
    // strongest piece, but going to it is the proofreader's call.
    void this.refreshGraphContext();
  }

  /**
   * Same recipe as the debug piece view. The mesh tints fragments by piece only
   * while a highlight colour is set, and takes each piece's colour from the
   * temporary stated colours — which is why a colour map on its own changed
   * nothing on screen. The pieces are made visible alongside their root so the
   * 2D view paints them too; every other visible segment is carried over
   * untouched, and without a stated colour it keeps its own.
   */
  private repaint() {
    const { targetRoot } = this;
    if (!this.state.active.value || targetRoot === undefined) return;
    const asPoints = this.state.display.value === "points";
    this.repainting = true;
    try {
      if (asPoints) this.clearColors();
      else this.paint(targetRoot);
    } finally {
      this.repainting = false;
    }
    this.rerank();
    if (asPoints) this.drawPoints();
    else this.connection.setSplitErrorPoints([]);
    this.setStatus(
      splitDetectionStatus({
        graphPending: this.graphPending,
        flagged: this.ranked.length,
        total: this.pieces.filter((row) => row.candidateCount > 0).length,
        withSemantics: partnersWithSemantics(this.pieces),
      }),
    );
  }

  private reassertColors() {
    if (this.repainting || !this.painted) return;
    const { displayState } = this;
    const map = displayState.tempSegmentStatedColors2d.value;
    const intact =
      displayState.useTempSegmentStatedColors2d.value &&
      displayState.unstatedFragmentsUseSegmentColor.value &&
      displayState.highlightColor.value !== undefined &&
      this.pieces.every((piece) => map.has(piece.pieceId));
    if (!intact) this.repaint();
  }

  private paint(targetRoot: bigint) {
    const colors = splitErrorColors(this.pieces, this.passesOn());
    this.connection.setOverviewPieceColors(colors);

    const { displayState, segmentsState } = this;
    if (!this.painted) {
      this.priorHighlightColor = displayState.highlightColor.value;
    }
    displayState.highlightColor.value = BLUE_COLOR_HIGHTLIGHT;
    resetTemporaryVisibleSegmentsState(segmentsState);
    displayState.tempSegmentStatedColors2d.value.clear();
    segmentsState.useTemporaryVisibleSegments.value = true;
    const { temporaryVisibleSegments } = segmentsState;
    for (const root of segmentsState.visibleSegments) {
      if (root !== targetRoot) temporaryVisibleSegments.add(root);
    }
    temporaryVisibleSegments.add(targetRoot);
    for (const [piece, color] of colors) {
      temporaryVisibleSegments.add(piece);
      displayState.tempSegmentStatedColors2d.value.set(piece, color);
    }
    displayState.useTempSegmentStatedColors2d.value = true;
    displayState.unstatedFragmentsUseSegmentColor.value = true;
    this.painted = true;
  }

  // A filter change keeps the piece on show when it still qualifies, so
  // loosening a filter does not throw the proofreader back to the top.
  private rerank() {
    const focused = this.ranked[this.focusIndex];
    this.ranked = rankFlaggedPieces(this.pieces, this.passesOn());
    const kept = focused === undefined ? -1 : this.ranked.indexOf(focused);
    // Nothing chosen yet stays that way; a piece the filter now hides hands
    // its place to the next one down.
    this.focusIndex =
      kept !== -1 || this.focusIndex === -1
        ? kept
        : Math.min(this.focusIndex, this.ranked.length - 1);
  }

  private step(direction: 1 | -1) {
    const total = this.ranked.length;
    if (total === 0) return;
    // From nothing chosen, forward starts at the strongest and back at the
    // weakest.
    this.focusIndex =
      this.focusIndex === -1
        ? direction === 1
          ? 0
          : total - 1
        : (this.focusIndex + direction + total) % total;
    this.changed.dispatch();
    if (this.state.display.value === "points") this.drawPoints();
    this.showFocus();
  }

  private async goToPiece(piece: PieceOverview) {
    const { coordinateSpace, globalPosition } = this.layer.manager.root;
    // The contact needs no mesh: go there at once. The mesh's bounding sphere
    // still sets the zoom.
    if (piece.contact !== undefined) {
      globalPosition.value = Float32Array.from(piece.contact);
    }
    const sphere = await this.sphereOf(piece.pieceId);
    if (this.ranked[this.focusIndex] !== piece) return;
    if (piece.contact === undefined) {
      const center =
        sphere && nanometresToGlobal(sphere.center, coordinateSpace.value);
      if (center === undefined) {
        StatusMessage.showTemporaryMessage(
          "This candidate's position is not known yet — its mesh has not loaded.",
          4000,
        );
        return;
      }
      globalPosition.value = center;
    }
    if (sphere === undefined) return;
    const [x, y, z] = sphere.center;
    const edgeA = nanometresToGlobal(
      [x - sphere.radiusNm, y, z],
      coordinateSpace.value,
    );
    const edgeB = nanometresToGlobal(
      [x + sphere.radiusNm, y, z],
      coordinateSpace.value,
    );
    if (edgeA !== undefined && edgeB !== undefined) {
      framePerspective(this.layer, edgeA, edgeB);
    }
  }

  private loadSpheres(root: bigint) {
    this.spheres = this.connection.graph
      .fetchPieceSpheres(root)
      .catch(() => new Map<bigint, PieceSphere>());
  }

  private drawPoints() {
    if (!this.state.active.value || this.state.display.value !== "points") {
      return;
    }
    this.connection.setSplitErrorPoints(
      splitErrorPoints(this.ranked, this.ranked[this.focusIndex]),
    );
  }

  private async sphereOf(pieceId: bigint): Promise<PieceSphere | undefined> {
    return (await this.spheres).get(pieceId);
  }

  private clearColors() {
    if (!this.painted) return;
    this.painted = false;
    this.connection.setOverviewPieceColors(undefined);
    const { displayState } = this;
    displayState.unstatedFragmentsUseSegmentColor.value = false;
    displayState.useTempSegmentStatedColors2d.value = false;
    displayState.tempSegmentStatedColors2d.value.clear();
    resetTemporaryVisibleSegmentsState(this.segmentsState);
    displayState.highlightColor.value = this.priorHighlightColor;
  }
}

/** What a split answers; `cutLinesNm` cross the edges it cut. */
interface SplitOutcome {
  roots: bigint[];
  components: bigint[][];
  operationId: number;
  cutLinesNm: CutLineNm[];
}

/** An edit on the undo stack: what to revert, and on which branch. */
interface UndoableEdit {
  operationId: number;
  branchId: number;
}

class GraphConnection extends SegmentationGraphSourceConnection {
  public annotationLayerStates: AnnotationLayerState[] = [];
  public mergeAnnotationState: AnnotationLayerState;
  public findPathAnnotationState: AnnotationLayerState;
  // Debug overlay: one line per edge among a root's pieces, in its segment's
  // colour.
  public debugEdgeAnnotationState!: AnnotationLayerState;
  public traceAnnotationState!: AnnotationLayerState;
  public traceSession!: ZettaTraceSession;
  public overviewSession!: CandidateOverviewSession;
  public pairCandidates!: SegmentPairCandidates;
  public segmentSession!: ProofreadSegmentSession;
  public debugSession!: CalcadaDebugSession;
  public annotationTablesSession!: CalcadaAnnotationTablesSession;
  public traceEndpoints!: TraceEndpointTable;
  public acceptedCandidates!: AcceptedCandidatesTable;
  public splitCuts!: SplitCutsTable;
  // Fires after any edit that rewrote roots: merge, split or undo.
  readonly graphEdited = new Signal<
    (oldRoots: Uint64Set, newRoots: Uint64Set) => void
  >();
  public splitErrorAnnotationState!: AnnotationLayerState;
  public segmentPointAnnotationState!: AnnotationLayerState;
  public pointPlacement!: PointPlacement;
  // Piece ids are branch-local, so the cache is only good for the branch it
  // was filled on.
  private pieceGraphBranch = 0;
  private readonly pieceGraphCache = new PieceGraphContextCache(
    (pieces, hops, partSizes) =>
      this.graph.graphServer.fetchPieceGraphContext(
        pieces,
        hops,
        partSizes,
        this.pieceGraphBranch,
      ),
  );

  // Debug piece view shared between the piece-split tool (which enters/leaves
  // debug mode) and the layer's "Debug" tab (which lists the pieces and drives
  // per-piece mesh visibility).
  readonly debugPiecesChanged = new NullarySignal();
  readonly debugTabHidden = new WatchableValue<boolean>(true);
  debugPiecesRoot: bigint | undefined;
  debugPiecesColors: Map<bigint, bigint> | undefined;
  // Where each piece is drawn — its representative voxel, or its bbox centre
  // when it has none. The tab jumps to these.
  debugPieceCenters: Map<bigint, [number, number, number]> | undefined;

  private readonly graphView: GroupGraphView;
  // How often the branch was changed: unlike the branch itself, it tells
  // A -> B -> A from no change; unlike `viewChange`, a time change keeps it.
  private branchChange = 0;

  constructor(
    public graph: CalcadaGraphSource,
    private layer: SegmentationUserLayer,
    private chunkSource: CalcadaMultiscaleVolumeChunkSource,
    public state: CalcadaState,
  ) {
    super(graph, layer.displayState.segmentationGroupState.value);
    layer.tabs.add("calcada-debug", {
      label: "Debug",
      order: -20,
      getter: () => new CalcadaDebugTab(this),
      hidden: this.debugTabHidden,
    });
    // Never hidden: the trace is started from this tab, so one that only
    // appeared with the mode on would have nowhere to start it from.
    layer.tabs.add(CALCADA_TRACE_TAB_ID, {
      label: "Trace",
      order: -21,
      getter: () => new CalcadaTraceTab(this),
    });
    layer.tabs.add(CALCADA_ANNOTATIONS_TAB_ID, {
      label: ANNOTATION_TABLES_TAB_LABEL,
      order: -18,
      getter: () => new CalcadaAnnotationTablesTab(this, layer),
    });
    // The side panel snapshots the layer's tab list before this
    // datasource-driven tab exists (nothing listens to tabs.optionsChanged),
    // and it only registers hidden-listeners for tabs it knew at init — so
    // pull the new tab into the panels now and re-render the tab bar on every
    // visibility flip ourselves.
    layer.panels.updateTabs();
    // The connection is created per subsource activation and disposed on
    // deactivation, while layer.tabs lives with the layer: without cleanup a
    // re-activation would re-add the tab (Option already defined) and leak
    // the visibility listener.
    this.registerDisposer(() => {
      layer.tabs.remove("calcada-debug");
      layer.tabs.remove(CALCADA_TRACE_TAB_ID);
      layer.tabs.remove(CALCADA_ANNOTATIONS_TAB_ID);
      layer.panels.updateTabs();
    });
    this.registerDisposer(
      this.debugTabHidden.changed.add(() => {
        layer.panels.updateTabs();
        for (const panel of layer.panels.panels) {
          panel.tabsChanged.dispatch();
        }
      }),
    );
    const segmentsState = layer.displayState.segmentationGroupState.value;
    this.graphView = segmentsState.graphView;
    // Calcada floods equivalences with per-chunk piece→root LUT trailers
    // (millions of entries): opt in to the batched / worker-mirrored table
    // maintenance in EquivalencesHashMap. Datasources that don't set this
    // (graphene, local) keep the default immediate-update path.
    segmentsState.segmentEquivalences.largeEquivalencesExpected = true;
    this.previousVisibleSegmentCount = segmentsState.visibleSegments.size;
    segmentsState.selectedSegments.changed.add(
      (segmentIds: bigint[] | bigint | null, add: boolean) => {
        if (segmentIds !== null) {
          segmentIds =
            typeof segmentIds === "bigint" ? [segmentIds] : segmentIds;
        }
        this.selectedSegmentsChanged(segmentIds, add);
      },
    );
    segmentsState.visibleSegments.changed.add(
      (segmentIds: bigint[] | bigint | null, add: boolean) => {
        if (segmentIds !== null) {
          segmentIds =
            typeof segmentIds === "bigint" ? [segmentIds] : segmentIds;
        }
        this.visibleSegmentsChanged(segmentIds, add);
      },
    );
    const {
      annotationLayerStates,
      state: { multicutState, mergeState, findPathState },
    } = this;

    // `graphView` listens first, so `viewChange` is already the new one.
    this.registerDisposer(
      segmentsState.timestamp.changed.add(() => this.showChosenTime()),
    );

    this.registerDisposer(
      this.graph.branchId.changed.add(() => {
        // Empty the selections + equivalences: piece IDs are branch-local, so
        // a selected piece from the previous branch may not exist in the new
        // one and triggers "piece not found" errors on getRoot. What does
        // exist there is carried back by carryRootsToBranch.
        // refreshChunkSources re-populates equivalences from the new
        // branch's LUT trailers as chunks load.
        ++this.branchChange;
        this.graphView.noteViewChange();
        const visible = [...segmentsState.visibleSegments];
        const selected = [...segmentsState.selectedSegments];
        this.withoutSegmentMessages(() => {
          segmentsState.selectedSegments.clear();
          segmentsState.visibleSegments.clear();
        });
        // After the selection: a tool drops the points of a deselected
        // segment, which it can only find while the LUT is there.
        this.refreshChunkSources();
        void this.carryRootsToBranch(visible, selected);
        // Undo entries are branch-scoped operation ids; drop them so a Ctrl+Z
        // after switching branches can't revert an op on the wrong branch.
        this.undoStack.length = 0;
      }),
    );

    const loadedSubsource = getGraphLoadedSubsource(layer)!;
    const redGroup = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "sinks",
      RED_COLOR,
    );
    const blueGroup = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "sources",
      BLUE_COLOR,
    );
    synchronizeAnnotationSource(multicutState.sinks, redGroup);
    synchronizeAnnotationSource(multicutState.sources, blueGroup);
    annotationLayerStates.push(redGroup, blueGroup);

    if (layer.tool.value instanceof MergeSegmentsPlaceLineTool) {
      layer.tool.value = undefined;
    }

    this.mergeAnnotationState = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      // Legacy id kept verbatim: it is a persisted subsource key, and
      // renaming it would orphan the merge annotations in saved NG states.
      "grapheneMerge",
      RED_COLOR,
    );

    // Each line carries its own colour so the overlay can paint an edge in the
    // colour of the segment it belongs to, the way it looked before the mode
    // was entered. The layer colour is the fallback the shader never reaches.
    this.debugEdgeAnnotationState = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "calcadaDebugEdges",
      WHITE_COLOR,
      [
        {
          type: "rgb",
          identifier: DEBUG_EDGE_COLOR_PROPERTY,
          description: undefined,
          default: packColor(WHITE_COLOR),
        },
      ],
    );
    this.debugEdgeAnnotationState.displayState.shader.value = `
void main() {
  setColor(vec4(prop_${DEBUG_EDGE_COLOR_PROPERTY}(), 1.0));
}
`;
    this.splitErrorAnnotationState = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "calcadaSplitErrors",
      RED_COLOR,
      [
        {
          type: "float32",
          identifier: SPLIT_POINT_SCORE_PROPERTY,
          description: undefined,
          default: 0,
        },
        {
          type: "uint8",
          identifier: SPLIT_POINT_FOCUS_PROPERTY,
          description: undefined,
          default: 0,
        },
      ],
    );
    this.splitErrorAnnotationState.displayState.shader.value =
      SPLIT_POINT_SHADER;
    this.segmentPointAnnotationState = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "calcadaProofreadSegment",
      WHITE_COLOR,
    );
    this.segmentPointAnnotationState.displayState.shader.value =
      SEGMENT_POINT_SHADER;
    // Its own source, not the merge one. Anything added to the merge source is
    // turned into a pending merge submission by the childAdded handler below,
    // so borrowing it would both queue phantom merges and leave the lines
    // behind when the trace clears them.
    this.traceAnnotationState = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "calcadaTraceCandidate",
      YELLOW_COLOR,
    );

    {
      const { mergeState } = state;
      const { merges, autoSubmit } = mergeState;
      const { mergeAnnotationState } = this;
      const { visibleSegments } = segmentsState;

      // load merges from state
      for (const merge of merges.value) {
        mergeAnnotationState.source.add(mergeToLine(merge));
      }

      // initialize source changes
      mergeAnnotationState.source.childAdded.add((x) => {
        const annotation = x as Line;
        const relatedSegments = annotation.relatedSegments![0];
        const visibles = Array.from(relatedSegments, (x) =>
          visibleSegments.has(x),
        );
        if (visibles[0] === false) {
          setTimeout(() => {
            const { tool } = layer;
            if (tool.value instanceof MergeSegmentsPlaceLineTool) {
              tool.value.deactivate();
            }
          }, 0);
          StatusMessage.showTemporaryMessage("Cannot merge a hidden segment.");
        } else if (merges.value.length < MAX_MERGE_COUNT) {
          merges.value = [...merges.value, lineToSubmission(annotation, true)];
        } else {
          setTimeout(() => {
            const { tool } = layer;
            if (tool.value instanceof MergeSegmentsPlaceLineTool) {
              tool.value.deactivate();
            }
          }, 0);
          StatusMessage.showTemporaryMessage(
            `Maximum of ${MAX_MERGE_COUNT} simultanous merges allowed.`,
          );
        }
      });

      mergeAnnotationState.source.childCommitted.add((x) => {
        const ref = mergeAnnotationState.source.getReference(x);
        const annotation = ref.value as Line | undefined;
        if (annotation) {
          const relatedSegments = annotation.relatedSegments![0];
          if (relatedSegments.length < 4) {
            mergeAnnotationState.source.delete(ref);
            StatusMessage.showTemporaryMessage(
              `Cannot merge segment with itself.`,
            );
          }
          const visibles: boolean[] = Array.from(relatedSegments, (x) =>
            visibleSegments.has(x),
          );
          if (visibles[2] === false) {
            mergeAnnotationState.source.delete(ref);
            StatusMessage.showTemporaryMessage(
              `Cannot merge a hidden segment.`,
            );
          }
          const existingSubmission = merges.value.find((x) => x.id === ref.id);
          if (existingSubmission && !existingSubmission?.locked) {
            //  how would it be locked?
            const newSubmission = lineToSubmission(annotation, false);
            existingSubmission.sink = newSubmission.sink;
            existingSubmission.source = newSubmission.source;
            merges.changed.dispatch();
            if (autoSubmit.value) {
              this.bulkMerge([existingSubmission]);
            }
          }
        }
        ref.dispose();
      });
      mergeAnnotationState.source.childDeleted.add((id) => {
        let changed = false;
        const filtered = merges.value.filter((x) => {
          const keep = x.id !== id || x.locked;
          if (!keep) {
            changed = true;
          }
          return keep;
        });
        if (changed) {
          merges.value = filtered;
        }
      });
    }

    const findPathGroup = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "findpath",
      WHITE_COLOR,
    );
    this.findPathAnnotationState = findPathGroup;
    findPathGroup.source.childDeleted.add((annotationId) => {
      if (
        findPathState.source.value?.annotationReference?.id === annotationId
      ) {
        findPathState.source.value = undefined;
      }
      if (
        findPathState.target.value?.annotationReference?.id === annotationId
      ) {
        findPathState.target.value = undefined;
      }
    });
    const findPathChanged = () => {
      const { path, source, target } = findPathState;
      const annotationSource = findPathGroup.source;
      if (source.value && !source.value.annotationReference) {
        addSelection(annotationSource, source.value, "find path source");
      }
      if (target.value && !target.value.annotationReference) {
        addSelection(annotationSource, target.value, "find path target");
      }
      for (const annotation of annotationSource) {
        if (
          annotation.id !== source.value?.annotationReference?.id &&
          annotation.id !== target.value?.annotationReference?.id
        ) {
          annotationSource.delete(annotationSource.getReference(annotation.id));
        }
      }
      for (const line of path) {
        // line.id = ''; // TODO, is it a bug that this is necessary? annotationMap is empty if I
        // step through it but logging shows it isn't empty
        annotationSource.add(line);
      }
    };
    this.registerDisposer(findPathState.changed.add(findPathChanged));

    // Piece-split annotations: blue + red point markers, kept in sync with the
    // VoxelPoint lists in state.pieceSplitState.
    const { pieceSplitState } = state;
    const pieceSplitBlueAnnotation = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "pieceSplitBlue",
      BLUE_COLOR,
    );
    const pieceSplitRedAnnotation = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "pieceSplitRed",
      RED_COLOR,
    );
    const pieceSplitAutoBlueAnnotation = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "pieceSplitAutoBlue",
      ARTIFICIAL_BLUE_COLOR,
    );
    const pieceSplitAutoRedAnnotation = makeColoredAnnotationState(
      layer,
      loadedSubsource,
      "pieceSplitAutoRed",
      ARTIFICIAL_RED_COLOR,
    );
    // No shader of their own: the same plain markers a merge places, telling
    // the two sides apart by colour alone. An earlier one asked for a 20px
    // marker with a white border, but it was written while the display state
    // had no annotationProperties, which stops the shader compiling — so the
    // renderer's default was what anyone ever saw.
    // The markers describe a cut in progress, so they are drawn only while the
    // Cut tool is open. The points themselves outlive the tool — reopening it
    // restores them — but leaving them on screen makes the viewer look like it
    // is mid-edit when nothing is.
    const syncPieceSplitAnnotations = (
      points: PointEntry[],
      state: AnnotationLayerState,
    ) => {
      if (!pieceSplitState.active.value) points = [];
      const src = state.source;
      // Drop every existing annotation in the source, then re-add the current
      // points. Simpler than tracking per-point identity since the lists are
      // short (a handful of points).
      for (const a of [...src]) src.delete(src.getReference(a.id));
      for (const p of points) {
        const annotation: Point = {
          id: "",
          point: new Float32Array(p.layer),
          type: AnnotationType.POINT,
          properties: [],
          description: `(${p.voxel[0]}, ${p.voxel[1]}, ${p.voxel[2]})`,
        };
        src.add(annotation);
      }
    };
    this.registerDisposer(
      pieceSplitState.bluePoints.changed.add(() =>
        syncPieceSplitAnnotations(
          pieceSplitState.bluePoints.value,
          pieceSplitBlueAnnotation,
        ),
      ),
    );
    this.registerDisposer(
      pieceSplitState.redPoints.changed.add(() =>
        syncPieceSplitAnnotations(
          pieceSplitState.redPoints.value,
          pieceSplitRedAnnotation,
        ),
      ),
    );
    // The split's own points are drawn from the same list, split by the colour
    // the server gave each one.
    const syncArtificialAnnotations = () => {
      const placed = pieceSplitState.artificialPoints.value;
      syncPieceSplitAnnotations(
        placed.filter((p) => p.artificialColor === "blue"),
        pieceSplitAutoBlueAnnotation,
      );
      syncPieceSplitAnnotations(
        placed.filter((p) => p.artificialColor === "red"),
        pieceSplitAutoRedAnnotation,
      );
    };
    this.registerDisposer(
      pieceSplitState.artificialPoints.changed.add(syncArtificialAnnotations),
    );
    const syncBothPieceSplitAnnotations = () => {
      syncPieceSplitAnnotations(
        pieceSplitState.bluePoints.value,
        pieceSplitBlueAnnotation,
      );
      syncPieceSplitAnnotations(
        pieceSplitState.redPoints.value,
        pieceSplitRedAnnotation,
      );
      syncArtificialAnnotations();
    };
    this.registerDisposer(
      pieceSplitState.active.changed.add(syncBothPieceSplitAnnotations),
    );
    // Initial sync from restored state.
    syncBothPieceSplitAnnotations();

    this.registerDisposer(
      findPathState.triggerPathUpdate.add(() => {
        const loadedSubsource = getGraphLoadedSubsource(this.layer)!;
        const annotationToNanometers =
          loadedSubsource.loadedDataSource.transform.inputSpace.value.scales.map(
            (x) => x / 1e-9,
          );
        this.submitFindPath(
          findPathState.precisionMode.value,
          annotationToNanometers,
        ).then((success) => {
          success;
        });
      }),
    );
    findPathChanged(); // initial state
    const updateEditTimestampLock = () => {
      if (segmentsState.timestamp.value === undefined) {
        if (
          multicutState.focusSegment.value ||
          mergeState.merges.value.length > 0
        ) {
          // remind me why want to add ourselves compared to keeping it empty
          // if it is non empty, calcada knows there is a tool locking it
          segmentsState.timestampOwner.add(layer.managedLayer.name);
        } else {
          segmentsState.timestampOwner.delete(layer.managedLayer.name);
        }
      }
    };
    this.registerDisposer(state.changed.add(updateEditTimestampLock));
    updateEditTimestampLock();

    this.segmentSession = this.registerDisposer(
      new ProofreadSegmentSession(this, layer, state.proofreadSegment),
    );
    this.traceSession = this.registerDisposer(
      new ZettaTraceSession(
        this,
        layer,
        state.zettaTraceState,
        this.segmentSession,
      ),
    );
    this.registerDisposer(
      new TraceNoticeOverlay(layer.manager.root.display, {
        active: state.zettaTraceState.active,
        seedRoot: state.zettaTraceState.seedRoot,
        session: this.traceSession,
      }),
    );
    const sphereState = this.registerDisposer(
      new TraceSphereState(
        state.zettaTraceState,
        layer.manager.root.layerSelectedValues.mouseState,
        layer.displayState.segmentSelectionState,
        layer.manager.root.coordinateSpace,
      ),
    );
    this.registerDisposer(
      new HeldKeyReveal(SEED_SPHERE_REVEAL_KEY, sphereState.revealed),
    );
    // The end sphere is drawn when the trace has run out of candidates at it,
    // or while its key is held.
    const endRevealed = new WatchableValue(false);
    this.registerDisposer(
      new HeldKeyReveal(END_SPHERE_REVEAL_KEY, endRevealed),
    );
    const endShown = this.registerDisposer(
      makeCachedDerivedWatchableValue(
        (inQuestion, revealed) => inQuestion || revealed,
        [this.traceSession.endInQuestion, endRevealed],
      ),
    );
    const endSphere = this.registerDisposer(
      new EndSphereView(
        this.traceSession.endSphere,
        endShown,
        layer.manager.root.coordinateSpace,
      ),
    );
    const { gl } = layer.manager.root.display;
    for (const [sphere, rgb] of [
      [sphereState, TRACE_SPHERE_RGB],
      [endSphere, END_SPHERE_RGB],
    ] as const) {
      this.registerDisposer(
        layer.addRenderLayer(new TraceSphereSliceOverlay(gl, sphere, rgb)),
      );
      this.registerDisposer(
        layer.addRenderLayer(
          new TraceSpherePerspectiveOverlay(gl, sphere, rgb),
        ),
      );
    }
    this.debugSession = this.registerDisposer(
      new CalcadaDebugSession(this, layer, state.calcadaDebugState),
    );
    const listCoordinatesChanged = new NullarySignal();
    for (const coordinateSpace of [
      layer.manager.root.coordinateSpace,
      layer.localCoordinateSpace,
    ]) {
      this.registerDisposer(
        coordinateSpace.changed.add(listCoordinatesChanged.dispatch),
      );
    }
    const { selectionState } = layer.manager.root;
    const selectedTableAnnotation = this.registerDisposer(
      makeCachedLazyDerivedWatchableValue(
        (_selection) =>
          selectedListAnnotation(
            layer,
            layer.annotationStates.states,
            pinnedSelection(selectionState),
          ),
        selectionState,
      ),
    );
    const armedPlacement = new WatchableValue<AnnotationLayerState | undefined>(
      undefined,
    );
    this.registerDisposer(
      layer.tool.changed.add(() => {
        armedPlacement.value = tableStateOfTool(layer.tool.value);
      }),
    );
    const disarmPlacement = () => {
      if (tableStateOfTool(layer.tool.value) !== undefined) {
        layer.tool.value = undefined;
      }
    };
    this.registerDisposer(disarmPlacement);
    this.annotationTablesSession = this.registerDisposer(
      new CalcadaAnnotationTablesSession(
        {
          httpSource: graph.httpSource,
          branchId: graph.branchId,
          timestamp: segmentsState.timestamp,
          visibleSegments: segmentsState.visibleSegments,
          graphEdited: this.graphEdited,
          sourceScale: () => {
            const { inputSpace } =
              loadedSubsource.loadedDataSource.transform.value;
            const nanometresPerUnit = nanometresPerGlobalUnit(inputSpace);
            return nanometresPerUnit === undefined
              ? undefined
              : {
                  rank: inputSpace.rank,
                  nanometresPerUnit: Array.from(nanometresPerUnit),
                };
          },
          sourceToNanometres: (point) =>
            globalToNanometres(
              point,
              loadedSubsource.loadedDataSource.transform.value.inputSpace,
            ),
          makeAnnotationState: (subsubsourceId, color, properties, options) => {
            const source = new CalcadaTableAnnotationSource(
              loadedSubsource.loadedDataSource.transform,
              new WatchableValue(properties),
              [ASSOCIATED_SEGMENTS_RELATIONSHIP],
              options,
            );
            return {
              source,
              layerState: makeAnnotationStateForSource(
                layer,
                loadedSubsource,
                subsubsourceId,
                color,
                source,
              ),
            };
          },
          selectAnnotation: (annotationState, annotation) =>
            layer.selectAnnotation(annotationState, annotation.id, true),
          moveToAnnotation: (annotationState, annotation) =>
            moveToAnnotation(layer, annotation, annotationState),
          makeListElement: (annotationState, annotation) =>
            makeTableListElement(layer, annotationState, annotation),
          renderListHeader: (annotationState, header, columnWidths) =>
            renderAnnotationListHeader(
              header,
              layer,
              annotationListDimensions(layer, [annotationState]),
              columnWidths,
            ),
          mountRowEditor: mountRowPayloadEditor,
          selectedAnnotation: selectedTableAnnotation,
          listCoordinatesChanged,
          clearHover: () => {
            layer.annotationDisplayState.hoverState.value = undefined;
          },
          // After the paint, so a "Loading…" set before a heavy redraw shows first.
          scheduleFrame: (callback) =>
            requestAnimationFrame(() => setTimeout(callback)),
          armPlacement: (annotationState, type) => {
            layer.tool.value =
              type === AnnotationType.LINE
                ? new TableLineTool(layer, annotationState)
                : new TablePointTool(layer, annotationState);
          },
          disarmPlacement,
          armedPlacement,
        },
        state.annotationTables,
      ),
    );
    const globalSpace = layer.manager.root.coordinateSpace;
    const traceTableOptions: TraceTableOptions = {
      fetchOk: graph.httpSource.fetchOkImpl,
      baseUrl: graph.httpSource.baseUrl,
      toNanometres: (point) => {
        const nanometres = globalToNanometres(point, globalSpace.value);
        return nanometres && Float32Array.from(nanometres);
      },
      nanometresPerUnit: () => {
        const perUnit = nanometresPerGlobalUnit(globalSpace.value);
        return perUnit && Array.from(perUnit);
      },
      tablesSession: this.annotationTablesSession,
    };
    this.traceEndpoints = new TraceEndpointTable(traceTableOptions);
    this.acceptedCandidates = new AcceptedCandidatesTable(traceTableOptions);
    this.splitCuts = new SplitCutsTable(traceTableOptions);
    layer.displayState.annotationExcludedSegments.value =
      state.annotationTables.excludedSegments;
    this.registerDisposer(() => {
      layer.displayState.annotationExcludedSegments.value = undefined;
    });
    this.pointPlacement = this.registerDisposer(
      new PointPlacement(layer.manager.root.display, viewerPanelKind),
    );
    this.overviewSession = this.registerDisposer(
      new CandidateOverviewSession(
        this,
        layer,
        state.overviewState,
        this.segmentSession,
      ),
    );
    const pairSegmentWidgets = SegmentWidgetFactory.make(
      layer.displayState,
      /*includeUnmapped=*/ false,
    );
    this.pairCandidates = this.registerDisposer(
      new SegmentPairCandidates({
        selectedRoots: () => [
          ...layer.displayState.segmentationGroupState.value.visibleSegments,
        ],
        dimensions: () => {
          const { names, scales, units } =
            layer.manager.root.coordinateSpace.value;
          return names.map((name, axis) => ({
            name,
            scale: formatScaleWithUnitAsString(scales[axis], units[axis], {
              precision: LIST_SCALE_PRECISION,
            }),
          }));
        },
        contactLimit: MAX_CANDIDATES_PER_SEGMENT,
        fetchBetween: (roots) =>
          this.graph.graphServer.fetchCandidatesBetween(
            roots,
            this.graph.branchId.value,
          ),
        goTo: (point) => {
          layer.manager.root.globalPosition.value = point;
        },
        showSegment: (root, parent) => {
          const shown = new RefCounted();
          const row = parent.appendChild(pairSegmentWidgets.get(root));
          shown.registerDisposer(
            bindSegmentListWidth(layer.displayState, parent),
          );
          registerCallbackWhenSegmentationDisplayStateChanged(
            layer.displayState,
            shown,
            () => pairSegmentWidgets.update(row),
          );
          shown.registerDisposer(() => row.remove());
          return () => shown.dispose();
        },
      }),
    );
    const { sidePanelManager } = layer.manager.root;
    if (sidePanelManager instanceof SidePanelManager) {
      this.registerDisposer(
        registerFilterEditorPanel(
          sidePanelManager,
          state.zettaTraceState,
          graph.filterLibrary,
        ),
      );
    }
    this.registerDisposer(
      followSavedTraceFilter(state.zettaTraceState, graph.filterLibrary),
    );
    graph.filterLibrary.load().catch((e: unknown) => {
      console.warn("[calcada] could not load the filter library", e);
    });

    // Debug is a mode, not a tool: it is meant to sit alongside whatever the
    // proofreader is holding. Its key is bound as a plain action rather than
    // through the tool binder for exactly that reason — activating a tool
    // deactivates the current one, so routing it through a tool would drop the
    // cut the moment the overlay was asked for.
    this.registerDisposer(
      registerActionListener(window, CALCADA_DEBUG_TOGGLE_ACTION, () => {
        const { active } = state.calcadaDebugState;
        active.value = !active.value;
      }),
    );

    // Zetta Trace is a mode for the same reason and bound the same way. The
    // stale-segmentation guard applies only to entering it: it exists to keep
    // edits off an old state, and leaving a mode is not an edit — a trace
    // started before the timestamp moved would otherwise be impossible to end.
    this.registerDisposer(
      registerActionListener(window, CALCADA_TRACE_TOGGLE_ACTION, () => {
        if (!answersGraphKeys(layer)) return;
        const { aiming } = state.zettaTraceState;
        // A trace merges into the branch it runs on, and main is not a place
        // for that. On main the key only opens the tab, which says why.
        if (!aiming.value && this.graph.branchId.value === MAIN_BRANCH_ID) {
          this.traceSession.revealTraceTab();
          return;
        }
        if (!aiming.value) {
          const { timestamp } = layer.displayState.segmentationGroupState.value;
          if (timestamp.value !== undefined) {
            StatusMessage.showTemporaryMessage(
              "Editing can not be performed with a segmentation at an older state.",
            );
            return;
          }
        }
        this.traceSession.toggleAim();
      }),
    );
    // Detection lives in the Trace tab, so on main — where the tab shows only
    // the way to a branch — the key just opens it, like the trace's.
    this.registerDisposer(
      registerActionListener(
        window,
        CALCADA_SPLIT_DETECTION_TOGGLE_ACTION,
        () => {
          if (!answersGraphKeys(layer)) return;
          const { active } = state.overviewState;
          const { zettaTraceState } = state;
          this.traceSession.revealTraceTab();
          active.value = toggleSplitDetection({
            tracing:
              zettaTraceState.active.value || zettaTraceState.aiming.value,
            active: active.value,
            onMain: this.graph.branchId.value === MAIN_BRANCH_ID,
          });
        },
      ),
    );
    this.registerDisposer(
      registerActionListener(
        window,
        CALCADA_LIST_PAIR_CANDIDATES_ACTION,
        () => {
          if (!answersGraphKeys(layer)) return;
          this.traceSession.revealTraceTab();
          void this.pairCandidates.list();
        },
      ),
    );
    void this.followRetiredRoots();
  }

  private graphRenderLayer: SliceViewPanelChunkedGraphLayer | undefined;

  get isAtPastTime() {
    return !isLiveView(this.graphView.value);
  }

  /**
   * Whether a past time is shown, in which case it says why nothing happens.
   * Edits have no time of their own: one made there would change the LIVE
   * graph. Ask right before each request that edits it (TM-485).
   */
  refusesAtPastTime() {
    if (!this.isAtPastTime) return false;
    StatusMessage.showTemporaryMessage(PAST_TIME_MESSAGE, 5000);
    return true;
  }

  /** `refusesAtPastTime` for edits that report a failure themselves. */
  assertLive() {
    if (this.isAtPastTime) throw new Error(PAST_TIME_MESSAGE);
  }

  /** Changes with the time or branch on screen; see `isCurrentView`. */
  get viewChange() {
    return this.graphView.value.viewChange;
  }

  /**
   * Whether the time and branch on screen are still those of `viewChange`,
   * taken before a request: if not, its answer is about another view. A view
   * left and come back to does not count as the same one.
   */
  isCurrentView(viewChange: number) {
    return !this.wasDisposed && viewChange === this.viewChange;
  }

  /**
   * Shows the time just chosen. The chunks are refreshed without waiting for
   * any request, so old roots never mix with new chunks.
   */
  private showChosenTime() {
    if (this.isAtPastTime) {
      // First: a trace that ends puts the segments it hid back on the lists.
      const { zettaTraceState, overviewState } = this.state;
      zettaTraceState.aiming.value = false;
      zettaTraceState.active.value = false;
      overviewState.active.value = false;
      // Before the LUT is cleared, as on a branch change.
      this.deselectForPastTime();
      this.refreshChunkSources();
      return;
    }
    this.refreshChunkSources();
    const selected = [...this.segmentsState.selectedSegments];
    const focusSegment = this.state.multicutState.focusSegment.value;
    if (focusSegment) {
      this.segmentsState.visibleSegments.add(focusSegment);
    }
    void this.deselectRetiredRoots(selected);
  }

  /**
   * Roots of one time cannot be matched to another: the server only tells
   * which roots are current now, which is wrong for any past time.
   */
  private deselectForPastTime() {
    const { segmentsState } = this;
    const count = listedSegmentCount(segmentsState);
    if (count === 0) return;
    this.withoutSegmentMessages(() => {
      segmentsState.selectedSegments.clear();
      segmentsState.visibleSegments.clear();
    });
    StatusMessage.showTemporaryMessage(
      `${count} segment(s) were deselected: they can't be matched to another time.`,
      6000,
    );
  }

  /** Back on live data: takes the roots that are no longer current away. */
  private async deselectRetiredRoots(selected: bigint[]) {
    if (selected.length === 0) return;
    const { viewChange } = this;
    try {
      const retired = await this.graph.graphServer.filterLatestRoots(
        selected,
        0,
        true,
        this.graph.branchId.value,
      );
      if (!this.isCurrentView(viewChange)) return;
      this.segmentsState.selectedSegments.delete(retired);
    } catch (e) {
      if (!this.isCurrentView(viewChange)) return;
      StatusMessage.showTemporaryMessage(
        `Could not check which selected segments are current: ${errorMessage(e)}`,
        8000,
      );
    }
  }

  /**
   * Starts an empty LUT and reads the chunks, which fill it, again. Keep this
   * order: the new revision makes this thread drop older pairs, its message
   * makes the worker do the same and clear its LUT, and only then do new
   * requests start (TM-485).
   */
  refreshChunkSources() {
    this.chunkSource.branchId = this.graph.branchId.value;
    startNextChunkRefresh();
    this.graphView.noteLutReset();
    this.graphRenderLayer?.sendLutView();
    // Wipe equivalences from prior LUT trailers or unions persist across a time/branch switch.
    this.segmentsState.segmentEquivalences.clear();
    this.requestGroupChunksAgain();
  }

  /**
   * Makes every layer of the group read its sources again. A linked layer may
   * have a data source of its own, but shows this group's graph view.
   */
  private requestGroupChunksAgain() {
    const { linkedLayers } = this.layer.displayState.linkedSegmentationGroup;
    for (const layer of [this.layer, ...linkedLayers]) {
      for (const renderLayer of layer.renderLayers) {
        if (renderLayer instanceof SliceViewRenderLayer) {
          // transform.changed is read-only on the interface; cast to reach the underlying NullarySignal.
          (
            renderLayer.transform.changed as unknown as NullarySignal
          ).dispatch();
        }
      }
    }
  }

  createRenderLayers(
    chunkManager: ChunkManager,
    displayState: SegmentationDisplayState3D,
    localPosition: WatchableValueInterface<Float32Array>,
  ): RenderLayer[] {
    this.graphRenderLayer = new SliceViewPanelChunkedGraphLayer(
      chunkManager,
      this.chunkSource.getChunkedGraphSource(),
      displayState,
      localPosition,
      this.graph.info.graph.nBitsForLayerId,
      this.graph.branchId,
    );
    return [this.graphRenderLayer];
  }

  private lastDeselectionMessage: StatusMessage | undefined;
  private lastDeselectionMessageExists = false;

  private previousVisibleSegmentCount: number;

  private segmentMessagesMuted = false;

  /** Run a programmatic change to the segment list without its user notices. */
  withoutSegmentMessages(change: () => void) {
    const previous = this.segmentMessagesMuted;
    this.segmentMessagesMuted = true;
    try {
      change();
    } finally {
      this.segmentMessagesMuted = previous;
    }
  }

  private visibleSegmentsChanged(segments: bigint[] | null, added: boolean) {
    const { segmentsState } = this;
    const { state } = this.graph;
    const {
      focusSegment: { value: focusSegment },
    } = state.multicutState;
    const { timestamp } = segmentsState;
    const unsetTimestamp = timestamp.value === undefined;
    if (
      unsetTimestamp &&
      focusSegment &&
      !segmentsState.visibleSegments.has(focusSegment)
    ) {
      if (segmentsState.selectedSegments.has(focusSegment)) {
        StatusMessage.showTemporaryMessage(
          `Can't hide active multicut segment.`,
          3000,
        );
      } else {
        StatusMessage.showTemporaryMessage(
          `Can't deselect active multicut segment.`,
          3000,
        );
      }
      segmentsState.visibleSegments.add(focusSegment);
      if (segments) {
        segments = segments.filter((segment) => segment !== focusSegment);
      }
    }
    if (segments === null) {
      // Don't clear equivalences — they come from LUT and must persist.
      if (!this.segmentMessagesMuted) {
        StatusMessage.showTemporaryMessage(
          `Hid all ${this.previousVisibleSegmentCount} segment(s).`,
          3000,
        );
      }
      return;
    }
    for (const segmentId of segments) {
      if (
        !added &&
        !this.segmentMessagesMuted &&
        !isBaseSegmentId(segmentId, this.graph.info.graph.nBitsForLayerId)
      ) {
        // Don't call deleteSet — equivalences come from the LUT trailer
        // and must persist across select/deselect cycles.
        if (this.lastDeselectionMessage && this.lastDeselectionMessageExists) {
          this.lastDeselectionMessage.dispose();
          this.lastDeselectionMessageExists = false;
        }
        this.lastDeselectionMessage = StatusMessage.showMessage(`Hid segment.`);
        this.lastDeselectionMessageExists = true;
        setTimeout(() => {
          if (this.lastDeselectionMessageExists) {
            this.lastDeselectionMessage!.dispose();
            this.lastDeselectionMessageExists = false;
          }
        }, 2000);
      }
    }
    this.previousVisibleSegmentCount = segmentsState.visibleSegments.size;
  }

  private selectedSegmentsChanged(segments: bigint[] | null, added: boolean) {
    const { segmentsState } = this;
    if (segments === null) {
      if (!this.segmentMessagesMuted) {
        const leafSegmentCount = this.segmentsState.selectedSegments.size;
        StatusMessage.showTemporaryMessage(
          `Deselected all ${leafSegmentCount} segment(s).`,
          3000,
        );
      }
      return;
    }
    const nBits = this.graph.info.graph.nBitsForLayerId;
    const toResolve: {
      queryId: bigint;
      original: bigint;
      linkPiece: boolean;
    }[] = [];
    for (const segmentId of segments) {
      if (!added) continue;
      const layerId = segmentId >> BigInt(64 - nBits);

      // Already a root (layer >= 2) — nothing to resolve
      if (layerId >= 2n) continue;

      if (layerId === 1n) {
        toResolve.push({
          queryId: segmentId,
          original: segmentId,
          linkPiece: false,
        });
        continue;
      }
      // Raw piece (layer 0) — check equivalences first, fallback to server
      const representative = segmentsState.segmentEquivalences.get(segmentId);
      if (representative !== segmentId) {
        this.replaceSelectedWithRoot(segmentId, representative);
      } else {
        const pieceWithLayer = (segmentId & 0x00ffffffffffffffn) | (1n << 56n);
        toResolve.push({
          queryId: pieceWithLayer,
          original: segmentId,
          linkPiece: true,
        });
      }
    }
    if (toResolve.length === 0) return;
    const { branchChange } = this;
    const { lutRevision } = this.graphView.value;
    const isStale = () =>
      this.wasDisposed || lutRevision !== this.graphView.value.lutRevision;
    // Without a root for the view now shown, a piece that is still selected
    // would stay a bare piece. Piece ids mean nothing on another branch.
    const resolveAgain = () => {
      if (this.wasDisposed || branchChange !== this.branchChange) return;
      this.selectedSegmentsChanged(
        toResolve
          .map(({ original }) => original)
          .filter((piece) => segmentsState.selectedSegments.has(piece)),
        true,
      );
    };
    this.graph
      .getRoots(
        toResolve.map((entry) => entry.queryId),
        segmentsState.timestamp.value,
      )
      .then((rootIds) => {
        if (isStale()) {
          resolveAgain();
          return;
        }
        // The batch contract is positional: one root per posted id, in
        // order, 0 for unknowns. A shorter/longer response would shift every
        // entry after the first gap and silently assign wrong roots — bail
        // loudly instead.
        if (rootIds.length !== toResolve.length) {
          throw new Error(
            `Batched /roots returned ${rootIds.length} ids for ${toResolve.length} queries`,
          );
        }
        toResolve.forEach((entry, i) => {
          const rootId = rootIds[i];
          // 0 = unknown id (e.g. wrong layer byte); leave the segment as-is.
          if (rootId === undefined || rootId === 0n) return;
          // Deselected while its root was looked up: it must not come back.
          if (!segmentsState.selectedSegments.has(entry.original)) return;
          this.replaceSelectedWithRoot(entry.original, rootId);
          if (entry.linkPiece) {
            segmentsState.segmentEquivalences.link(rootId, entry.original);
          }
        });
      })
      .catch((error) => {
        if (isStale()) {
          resolveAgain();
          return;
        }
        StatusMessage.showTemporaryMessage(
          `Failed to resolve roots for ${toResolve.length} segment(s): ${error}`,
          5000,
        );
      });
  }

  // Swap a selected piece id for its resolved root. selectedSegments.delete
  // cascades to visibleSegments removal, but the volume shader resolves the
  // piece to its root via segmentEquivalences before consulting
  // visibleSegments — as long as the root stays selected the voxel still
  // renders with the root's color.
  private replaceSelectedWithRoot(segmentId: bigint, rootId: bigint) {
    const { segmentsState } = this;
    segmentsState.visibleSegments.add(rootId);
    segmentsState.selectedSegments.add(rootId);
    if (segmentId !== rootId) {
      segmentsState.selectedSegments.delete(segmentId);
    }
  }

  computeSplit(include: bigint, exclude: bigint): ComputedSplit | undefined {
    include;
    exclude;
    return undefined;
  }

  // Keep an edited segment on screen while its new root's manifest loads.
  private provisionMeshes(
    oldRoots: readonly bigint[],
    newRoots: readonly bigint[],
    piecesOf?: (newRoot: bigint) => ReadonlySet<bigint>,
  ) {
    const meshSource = this.getMeshSource();
    if (meshSource instanceof CalcadaMeshSource) {
      meshSource.provisionRoots(oldRoots, newRoots, piecesOf);
    }
  }

  getMeshSource() {
    const { layer } = this;
    for (const dataSource of layer.dataSources) {
      const { loadState } = dataSource;
      if (loadState instanceof LoadedLayerDataSource) {
        const { subsources } = loadState.dataSource;
        const graphSubsource = subsources.filter(
          (subsource) => subsource.id === "graph",
        )[0];
        if (graphSubsource && graphSubsource.subsource.segmentationGraph) {
          if (graphSubsource.subsource.segmentationGraph !== this.graph) {
            continue;
          }
        }
        const meshSubsource = subsources.filter(
          (subsource) => subsource.id === "mesh",
        )[0];
        if (meshSubsource) {
          return meshSubsource.subsource.mesh;
        }
      }
    }
    return undefined;
  }

  private splitModeActive = false;
  private splitModeGeneration = 0;

  async enterSplitMode(focusSegment: bigint) {
    if (this.splitModeActive) return;
    this.splitModeActive = true;
    const generation = ++this.splitModeGeneration;
    const { segmentsState, viewChange } = this;
    try {
      let lutRevision: number;
      let pieces: bigint[];
      do {
        ({ lutRevision } = this.graphView.value);
        pieces = await this.graph.graphServer.getLeaves(
          focusSegment,
          segmentsState.timestamp.value ?? 0,
          this.graph.branchId.value,
        );
        if (this.splitModeGeneration !== generation) return;
        if (!this.isCurrentView(viewChange)) {
          this.exitSplitMode();
          return;
        }
        // Only the LUT was refreshed: the pieces may have changed with it.
      } while (lutRevision !== this.graphView.value.lutRevision);
      for (const piece of pieces) {
        segmentsState.segmentEquivalences.link(focusSegment, piece);
      }
      segmentsState.segmentEquivalences.changed.dispatch();
    } catch (e) {
      console.warn("[calcada] failed to fetch pieces for split mode:", e);
      if (
        this.splitModeGeneration === generation &&
        !this.isCurrentView(viewChange)
      ) {
        this.exitSplitMode();
      }
    }
  }

  exitSplitMode() {
    if (!this.splitModeActive) return;
    this.splitModeActive = false;
    ++this.splitModeGeneration;
  }

  /**
   * After split, re-link equivalences directly from the components the
   * backend returned. The backend already knows which piece moved to
   * which new root — sending the mapping in the split response lets us
   * rebuild equivalences without round-tripping through /leaves (which
   * the ClickHouse materialised view backing it lags behind on writes)
   * or re-fetching chunks (which silently re-applies the stale LUT for
   * chunks the chunk manager still has cached).
   */
  /**
   * The pieces the next edit notification retired by carving. A carve's own
   * response is the only prompt source for this: the server's reads go through
   * a materialized view that lags the write, so straight after the cut it still
   * answers the carved piece with its old root and still returns candidates
   * bound to it. Taken once by whoever handles that notification.
   */
  private carvedPieces = new Set<bigint>();

  noteCarvedPieces(pieces: readonly bigint[]) {
    this.carvedPieces = new Set(pieces);
  }

  takeCarvedPieces(): ReadonlySet<bigint> {
    const taken = this.carvedPieces;
    this.carvedPieces = new Set();
    return taken;
  }

  /** The piece graph around filtered pieces, on the branch in view. */
  get pieceGraph(): PieceGraphContextCache {
    const branchId = this.graph.branchId.value;
    if (branchId !== this.pieceGraphBranch) {
      this.pieceGraphCache.clear();
      this.pieceGraphBranch = branchId;
    }
    return this.pieceGraphCache;
  }

  notifyGraphEdited(oldRoots: Uint64Set, newRoots: Uint64Set) {
    this.pieceGraphCache.clear();
    this.state.replaceSegments(oldRoots, newRoots);
    this.overviewSession.onGraphEdited(oldRoots);
    this.graphEdited.dispatch(oldRoots, newRoots);
  }

  updateAfterSplit(
    oldRoot: bigint,
    newRoots: bigint[],
    components: bigint[][],
    // True when the split carved a piece whose halves went to different roots.
    // Such a parent names two segments at once, so no group can hold it and the
    // voxels that still carry its id have to be read again.
    relabelledVoxels = false,
  ) {
    const piecesByRoot = new Map(
      newRoots.map((root, i) => [root, new Set(components[i] ?? [])] as const),
    );
    this.provisionMeshes(
      [oldRoot],
      newRoots,
      (root) => piecesByRoot.get(root) ?? new Set<bigint>(),
    );
    const segmentsState = this.layer.displayState.segmentationGroupState.value;
    // Drop the old root entirely — its equivalence class no longer
    // represents anything, and leaving it in visibleSegments would let a
    // stray click on a stale chunk re-select the merged blob via cached
    // mesh data.
    segmentsState.visibleSegments.delete(oldRoot);
    segmentsState.selectedSegments.delete(oldRoot);
    for (let i = 0; i < newRoots.length; ++i) {
      segmentsState.visibleSegments.add(newRoots[i]);
      segmentsState.selectedSegments.add(newRoots[i]);
    }
    // One delta: re-point each component's pieces onto its new root and retire
    // the old root. Patches the equivalences table in place instead of forcing
    // a full ~1s rebuild (the old deleteSet + per-piece link path did).
    const groups = newRoots.map((root, i) => ({
      root,
      pieces: components[i] ?? [],
    }));
    segmentsState.segmentEquivalences.applyEquivalenceDelta(groups, [oldRoot]);
    // Deliberately NOT calling refreshChunkSources: it would clear the
    // equivalences we just set, and the chunk re-fetch would race the
    // ClickHouse materialised view that backs the LUT — when the MV
    // hasn't propagated the new piece→root mapping yet, the refreshed
    // chunks restore the OLD mapping and the new roots stop rendering
    // until the user manually reloads. Where a multicut only re-rooted
    // pieces they have not moved in storage, so the cached chunk pixel
    // data is still valid and the equivalences here drive the shader.
    //
    // Voxels a carve relabelled are the exception: the ids those chunks
    // carry no longer exist in storage, so the pixels have to come again.
    if (relabelledVoxels) this.refetchChunkPixels();
  }

  /**
   * Re-read the segmentation pixels while keeping the equivalences.
   *
   * The ids in a chunk decoded before a carve name pieces the graph has since
   * retired, and nothing resolves them: the slice view stops painting those
   * voxels, hover stops highlighting, and a click has only the bare piece id to
   * select. Fresh pixels carry the halves instead, which the equivalences set
   * alongside this call already cover — and those equivalences are exactly what
   * a full source refresh would throw away, handing the shader back to a
   * materialized view that lags the write this is reacting to.
   */
  refetchChunkPixels() {
    startNextChunkRefresh();
    this.requestGroupChunksAgain();
  }

  // Undo stack of recent operations (calcada-only). Ctrl+Z pops the newest and
  // reverts it via the backend. Records general-split applies, merges, and
  // multicuts — each of those pushes its operation_id here.
  private undoStack: UndoableEdit[] = [];

  private static readonly MAX_UNDO_ENTRIES = 50;

  // A split's row in split_cuts lives as long as the split: undoing it takes
  // the row away.
  private readonly splitCutRows = new SplitCutRows(
    {
      write: (branchId, row) => this.splitCuts.write(branchId, row),
      remove: (branchId, rowId) => this.splitCuts.remove(branchId, rowId),
    },
    (message) => StatusMessage.showTemporaryMessage(message, 5000),
  );

  /** `cutLinesNm` mark a split: a line across each edge it cut, for split_cuts. */
  pushUndo(
    operationId: number,
    branchId: number,
    cutLinesNm: readonly CutLineNm[] = [],
  ) {
    if (operationId > 0) {
      this.undoStack.push({ operationId, branchId });
      if (this.undoStack.length > GraphConnection.MAX_UNDO_ENTRIES) {
        const dropped = this.undoStack.shift()!;
        this.splitCutRows.forget(dropped.operationId);
      }
      const coordinateSpace = this.layer.manager.root.coordinateSpace.value;
      for (const [startNm, endNm] of cutLinesNm) {
        const pointA = nanometresToGlobal(startNm, coordinateSpace);
        const pointB = nanometresToGlobal(endNm, coordinateSpace);
        if (pointA !== undefined && pointB !== undefined) {
          this.splitCutRows.record(branchId, { operationId, pointA, pointB });
        }
      }
    }
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** The edit Ctrl+Z would take back next; identity marks a place in history. */
  undoTop(): UndoableEdit | undefined {
    return this.undoStack[this.undoStack.length - 1];
  }

  /**
   * Revert the last edit. Returns the edit that was reverted, so a caller
   * keeping its own bookkeeping does not have to guess — an empty stack and a
   * failed revert both leave the graph untouched and answer undefined — and so
   * a panel whose own steps are on this stack can tell whether the edit that
   * came back was one of them.
   */
  // Serialised because every keybinding calls this fire-and-forget: two quick
  // presses would pop two entries and revert both at once, and a stepped
  // split's operations share roots, so the second revert loses the server lock
  // and comes back 409. Queued rather than dropped — two presses should undo
  // two edits, one after the other.
  private readonly runUndoSerially = createSerialRunner();

  async undo(): Promise<UndoableEdit | undefined> {
    // Clocked from before the queue: two quick presses mean the second really
    // does wait out the first revert, and the label should own up to it.
    const startedAt = Date.now();
    return this.runUndoSerially(() => this.undoOnce(startedAt));
  }

  private async undoOnce(startedAt: number): Promise<UndoableEdit | undefined> {
    // When the undo's turn comes, and before its edit leaves the stack.
    if (this.refusesAtPastTime()) return undefined;
    const entry = this.undoStack.pop();
    if (entry === undefined) {
      StatusMessage.showTemporaryMessage("Nothing to undo", 2500);
      return undefined;
    }
    let restoredRoots: bigint[];
    let supersededRoots: bigint[];
    try {
      const result = await this.graph.graphServer.revertOperation(
        entry.operationId,
        entry.branchId,
      );
      restoredRoots = result.restoredRoots;
      supersededRoots = result.supersededRoots;
      this.splitCutRows.reverted(entry.operationId);
    } catch (e) {
      // Re-push so the user can retry (e.g. "undo later edits first").
      this.undoStack.push(entry);
      StatusMessage.showTemporaryMessage(
        `Undo failed: ${e instanceof Error ? e.message : String(e)}`,
        8000,
      );
      return undefined;
    }
    const segmentsState = this.layer.displayState.segmentationGroupState.value;
    // Drop the roots this undo retired (the reverted op's outputs), else their
    // stale meshes keep rendering over the restored segment.
    for (const root of supersededRoots) {
      if (root === 0n) continue;
      segmentsState.selectedSegments.delete(root);
      segmentsState.visibleSegments.delete(root);
    }
    for (const root of restoredRoots) {
      if (root === 0n) continue;
      segmentsState.selectedSegments.add(root);
      segmentsState.visibleSegments.add(root);
    }
    this.pieceGraphCache.clear();
    const superseded = new Uint64Set();
    superseded.add(supersededRoots);
    this.overviewSession.onGraphEdited(superseded);
    const restoredSet = new Uint64Set();
    restoredSet.add(restoredRoots);
    this.graphEdited.dispatch(superseded, restoredSet);
    const restored = restoredRoots.filter((r) => r !== 0n);
    // Restored roots keep the same id as before the edit, so force their cached
    // 3D meshes to re-download (their leaves reverted to the original pieces).
    this.meshAddNewSegments(restored);
    this.meshRefreshSegments(restored);
    this.refreshChunkSources();
    StatusMessage.showTemporaryMessage(
      `Restored ${restoredRoots.length} root(s) — ${editTookLabel("undo", startedAt)}.`,
      5000,
    );
    return entry;
  }

  /**
   * Bring a shared link up to date with the graph.
   *
   * A link names roots, and every merge or split since it was made has retired
   * some of them: opened later, it shows nothing where the author saw a
   * segment. So each named root is replaced by what its pieces belong to now —
   * one root after a merge, all of the parts after a split — and dropped when
   * there is nothing to follow. A link pinned to a timestamp is left alone: it
   * asks for the past on purpose.
   */
  private async followRetiredRoots() {
    const segmentsState = this.layer.displayState.segmentationGroupState.value;
    if (segmentsState.timestamp.value !== undefined) return;
    const named = [
      ...new Set([
        ...segmentsState.visibleSegments,
        ...segmentsState.selectedSegments,
      ]),
    ];
    if (named.length === 0) return;

    const { viewChange } = this;
    const latest = await this.latestRoots(named);
    // An old server without the endpoint, or a failed read: the link opens as
    // it always did.
    if (latest === undefined || !this.isCurrentView(viewChange)) return;

    let followed = 0;
    let dropped = 0;
    this.withoutSegmentMessages(() => {
      for (const [root, successors] of latest) {
        if (successors.length === 1 && successors[0] === root) continue;
        const wasVisible = segmentsState.visibleSegments.has(root);
        const wasSelected = segmentsState.selectedSegments.has(root);
        segmentsState.visibleSegments.delete(root);
        segmentsState.selectedSegments.delete(root);
        if (successors.length === 0) {
          dropped++;
          continue;
        }
        followed++;
        for (const successor of successors) {
          if (wasSelected) segmentsState.selectedSegments.add(successor);
          if (wasVisible) segmentsState.visibleSegments.add(successor);
        }
      }
    });
    if (followed + dropped === 0) return;
    const parts = [];
    if (followed > 0) {
      parts.push(
        `${followed} segment(s) edited since this link was made were updated`,
      );
    }
    if (dropped > 0) parts.push(`${dropped} that no longer exist were removed`);
    StatusMessage.showTemporaryMessage(`${parts.join("; ")}.`, 6000);
  }

  /** What each root is on the current branch, or undefined if that is unknown. */
  private async latestRoots(
    roots: readonly bigint[],
  ): Promise<Map<bigint, bigint[]> | undefined> {
    try {
      return await this.graph.latestRoots(roots, this.graph.branchId.value);
    } catch {
      return undefined;
    }
  }

  /**
   * Carry what was on screen over to the branch just switched to.
   *
   * The lists had to be emptied first — piece ids are branch-local, and a
   * selection naming something the new branch lacks errors on every lookup.
   * But a branch is usually made from where the proofreader is working, so
   * dropping everything loses their place: a trace kept its sphere and lost its
   * segment. So each root is looked up on the new branch and brought back as
   * whatever it is there, and only what does not exist is left behind.
   *
   * Not at a past time: the server only knows what roots are now (TM-485).
   */
  private async carryRootsToBranch(
    visible: readonly bigint[],
    selected: readonly bigint[],
  ) {
    const named = [...new Set([...visible, ...selected])];
    if (named.length === 0) return;
    if (this.isAtPastTime) {
      StatusMessage.showTemporaryMessage(
        "Segments were deselected: they can't be carried to another branch at a past time.",
        6000,
      );
      return;
    }
    const { viewChange } = this;
    const latest = await this.latestRoots(named);
    if (latest === undefined || !this.isCurrentView(viewChange)) return;
    const segmentsState = this.layer.displayState.segmentationGroupState.value;
    let dropped = 0;
    this.withoutSegmentMessages(() => {
      for (const root of named) {
        const successors = latest.get(root) ?? [];
        if (successors.length === 0) dropped++;
        for (const successor of successors) {
          if (selected.includes(root)) {
            segmentsState.selectedSegments.add(successor);
          }
          if (visible.includes(root)) {
            segmentsState.visibleSegments.add(successor);
          }
        }
      }
    });
    if (dropped > 0) {
      StatusMessage.showTemporaryMessage(
        `${dropped} segment(s) do not exist on this branch and were removed.`,
        6000,
      );
    }
  }

  listCandidateReviewers(): Promise<string[]> {
    return this.graph.graphServer.fetchCandidateReviewers(
      this.graph.branchId.value,
    );
  }

  get filterLibrary() {
    return this.graph.filterLibrary;
  }

  /**
   * Paint pieces without claiming the Debug tab.
   *
   * Shares `debugPiecesColors` with setDebugPieces, which is what makes the
   * debug overlay and the candidate overview mutually exclusive: there is one
   * colour map, so the last mode to write it is the one on screen. That is a
   * property of the design rather than a rule someone has to remember.
   */
  setOverviewPieceColors(colors: Map<bigint, bigint> | undefined) {
    this.debugPiecesColors = colors;
    if (colors === undefined) {
      const meshSource = this.getMeshSource();
      if (
        meshSource instanceof MeshSource &&
        meshSource.hiddenFragmentSegments.size !== 0
      ) {
        meshSource.hiddenFragmentSegments.clear();
        this.redrawRenderLayers();
      }
    }
    this.debugPiecesChanged.dispatch();
  }

  setDebugPieces(
    rootId: bigint | undefined,
    colors: Map<bigint, bigint> | undefined,
    centers?: Map<bigint, [number, number, number]>,
  ) {
    this.debugPiecesRoot = rootId;
    this.debugPiecesColors = colors;
    this.debugPieceCenters = centers;
    // Losing the pieces does not close the tab while the mode is still on:
    // clearOverlay runs on every selection change, including the one that
    // leaves nothing selected.
    this.debugTabHidden.value =
      colors === undefined && !this.debugSession?.active;
    if (colors === undefined) {
      const meshSource = this.getMeshSource();
      if (
        meshSource instanceof MeshSource &&
        meshSource.hiddenFragmentSegments.size !== 0
      ) {
        meshSource.hiddenFragmentSegments.clear();
        this.redrawRenderLayers();
      }
    }
    this.debugPiecesChanged.dispatch();
  }

  // Hides or shows every debugged piece's mesh at once. The tab's per-piece eyes
  // are the only way to do this today, and a segment routinely holds dozens of
  // pieces, so clearing the view to look at one bridge means dozens of clicks.
  setAllPieceMeshesHidden(hidden: boolean) {
    const meshSource = this.getMeshSource();
    if (!(meshSource instanceof MeshSource)) return;
    const colors = this.debugPiecesColors;
    if (colors === undefined) return;
    for (const piece of colors.keys()) {
      if (hidden) {
        meshSource.hiddenFragmentSegments.add(piece);
      } else {
        meshSource.hiddenFragmentSegments.delete(piece);
      }
      this.setPieceVisibleIn2d(piece, !hidden);
    }
    this.redrawRenderLayers();
    this.debugPiecesChanged.dispatch();
  }

  // Whether every debugged piece's mesh is currently hidden, which is what the
  // tab's show/hide-all control toggles on.
  allPieceMeshesHidden(): boolean {
    const colors = this.debugPiecesColors;
    if (colors === undefined || colors.size === 0) return false;
    for (const piece of colors.keys()) {
      if (!this.pieceMeshHidden(piece)) return false;
    }
    return true;
  }

  // Centres the viewer on a piece. Assumes the layer's three dimensions are the
  // global ones, which holds for a calcada layer; Position.value ignores an
  // array whose length does not match the coordinate space rank, so on a
  // higher-rank space this does not move rather than moving somewhere wrong.
  goToPiece(piece: bigint) {
    const center = this.debugPieceCenters?.get(piece);
    if (center === undefined) return;
    this.layer.manager.root.globalPosition.value = Float32Array.from(center);
  }

  pieceMeshHidden(piece: bigint): boolean {
    const meshSource = this.getMeshSource();
    return (
      meshSource instanceof MeshSource &&
      meshSource.hiddenFragmentSegments.has(piece)
    );
  }

  // Hiding a piece has to reach BOTH views, and 2D needs TWO things done, not
  // one. Leaving the set is not enough: the slice shader assigns
  // uNotSelectedAlpha to a segment that is not visible, and then overrides it
  // with the stated colour's own alpha whenever the segment has one --
  //
  //     } else if (!has) { alpha = uNotSelectedAlpha; }
  //     vec4 rgba = getMappedIdColor(valueForColor);
  //     if (rgba.a > 0.0) { alpha = rgba.a; }
  //
  // -- so a piece that still carries a debug colour keeps drawing at full
  // alpha however invisible it is. The colour has to come off with it. Other
  // segments vanish only because they have no stated colour at all.
  private setPieceVisibleIn2d(piece: bigint, visible: boolean) {
    const segmentsState = this.layer.displayState.segmentationGroupState.value;
    if (!segmentsState.useTemporaryVisibleSegments.value) return;
    const { tempSegmentStatedColors2d } = this.layer.displayState;
    const color = this.debugPiecesColors?.get(piece);
    if (visible) {
      segmentsState.temporaryVisibleSegments.add(piece);
      if (color !== undefined) {
        tempSegmentStatedColors2d.value.set(piece, color);
      }
    } else {
      segmentsState.temporaryVisibleSegments.delete(piece);
      tempSegmentStatedColors2d.value.delete(piece);
    }
  }

  // Toggles one piece in the debug piece view. MeshLayer skips hidden fragments
  // only while per-fragment colouring is active, so normal rendering is
  // unaffected.
  togglePieceMesh(piece: bigint) {
    const meshSource = this.getMeshSource();
    if (!(meshSource instanceof MeshSource)) return;
    const nowVisible = meshSource.hiddenFragmentSegments.has(piece);
    if (nowVisible) {
      meshSource.hiddenFragmentSegments.delete(piece);
    } else {
      meshSource.hiddenFragmentSegments.add(piece);
    }
    this.setPieceVisibleIn2d(piece, nowVisible);
    this.redrawRenderLayers();
    this.debugPiecesChanged.dispatch();
  }

  redrawRenderLayers() {
    for (const renderLayer of this.layer.renderLayers) {
      renderLayer.redrawNeeded.dispatch();
    }
  }

  meshAddNewSegments(segments: bigint[]) {
    const meshSource = this.getMeshSource();
    if (!meshSource) return;
    // Defer the mesh fetch until the 2D equivalences update has painted. The
    // mesh pipeline (fetch/decode/GPU upload of a large neuron) hogs the main
    // thread and the worker-snapshot ack path, delaying the 2D recolour by
    // 1-2s after an edit. requestIdleCallback fires once the main thread goes
    // idle — i.e. after the 2D paint — with a timeout so the mesh always loads.
    const fetchMeshes = () => {
      // Deferred: the source may have been disposed (layer removed / chunk
      // sources refreshed) between scheduling and firing, so re-check.
      const { rpc, rpcId } = meshSource;
      if (!rpc || rpcId === undefined) return;
      for (const segment of segments) {
        rpc.invoke(CALCADA_MESH_NEW_SEGMENT_RPC_ID, {
          rpcId,
          segment,
        });
      }
    };
    const idle = window.requestIdleCallback?.bind(window);
    if (idle) {
      idle(fetchMeshes, { timeout: 500 });
    } else {
      setTimeout(fetchMeshes, 100);
    }
  }

  meshPrefetchSegments(segments: bigint[]) {
    const meshSource = this.getMeshSource();
    if (!meshSource) return;
    const prefetch = () => {
      // Deferred: the source may have been disposed (layer removed / chunk
      // sources refreshed) between scheduling and firing, so re-check.
      const { rpc, rpcId } = meshSource;
      if (!rpc || rpcId === undefined) return;
      for (const segment of segments) {
        rpc.invoke(CALCADA_MESH_PREFETCH_SEGMENT_RPC_ID, { rpcId, segment });
      }
    };
    const idle = window.requestIdleCallback?.bind(window);
    if (idle) {
      idle(prefetch, { timeout: 500 });
    } else {
      setTimeout(prefetch, 100);
    }
  }

  // Force a re-download of roots whose id did not change but whose leaves did
  // (keep-whole piece split / its undo). meshAddNewSegments only re-fetches
  // manifests the mesh layer requests fresh, so a still-cached root would keep
  // showing its pre-split 3D mesh; this requeues the cached manifest chunk.
  meshRefreshSegments(segments: bigint[]) {
    const meshSource = this.getMeshSource();
    if (!meshSource) return;
    const refresh = () => {
      const { rpc, rpcId } = meshSource;
      if (!rpc || rpcId === undefined) return;
      for (const segment of segments) {
        rpc.invoke(CALCADA_MESH_REFRESH_SEGMENT_RPC_ID, { rpcId, segment });
      }
    };
    const idle = window.requestIdleCallback?.bind(window);
    if (idle) {
      idle(refresh, { timeout: 500 });
    } else {
      setTimeout(refresh, 100);
    }
  }

  setDebugEdges(edgeLines: Line[]) {
    this.clearDebugEdges();
    for (const line of edgeLines)
      this.debugEdgeAnnotationState.source.add(line);
  }

  clearDebugEdges() {
    (this.debugEdgeAnnotationState.source as AnnotationSource).clear();
  }

  /** Where the proofread segment was selected, or nothing. */
  setSegmentPoint(point: Float32Array | undefined) {
    const source = this.segmentPointAnnotationState.source as AnnotationSource;
    source.clear();
    if (point === undefined) return;
    source.add({ id: "", type: AnnotationType.POINT, point, properties: [] });
  }

  setSplitErrorPoints(points: readonly SplitErrorPoint[]) {
    const source = this.splitErrorAnnotationState.source as AnnotationSource;
    source.clear();
    for (const { position, score, focused } of points) {
      source.add({
        id: "",
        type: AnnotationType.POINT,
        point: position,
        properties: [score, focused ? 1 : 0],
      });
    }
  }

  async submitMulticut(annotationToNanometers: Float64Array): Promise<boolean> {
    if (this.refusesAtPastTime()) return false;
    const {
      state: { multicutState },
    } = this;
    const { sinks, sources } = multicutState;
    if (sinks.size === 0 || sources.size === 0) {
      StatusMessage.showTemporaryMessage(
        "Must select both red and blue groups to perform a multi-cut.",
        7000,
      );
      return false;
    } else {
      const {
        roots: splitRoots,
        components,
        operationId,
        cutLinesNm,
      } = await this.graph.graphServer.splitSegments(
        [...sinks].map((x) => selectionInNanometers(x, annotationToNanometers)),
        [...sources].map((x) =>
          selectionInNanometers(x, annotationToNanometers),
        ),
        this.graph.branchId.value,
      );
      if (splitRoots.length === 0) {
        StatusMessage.showTemporaryMessage(`No split found.`, 3000);
        return false;
      } else {
        const focusSegment = multicutState.focusSegment.value!;
        multicutState.reset(); // need to clear the focus segment before deleting the multicut segment
        const { segmentsState } = this;
        segmentsState.selectedSegments.delete(focusSegment);
        for (const segment of [...sinks, ...sources]) {
          segmentsState.selectedSegments.delete(segment.rootId);
        }
        this.meshAddNewSegments(splitRoots);
        segmentsState.selectedSegments.add(splitRoots);
        segmentsState.visibleSegments.add(splitRoots);
        const oldValues = new Uint64Set();
        oldValues.add(focusSegment);
        const newValues = new Uint64Set();
        newValues.add(splitRoots);
        this.notifyGraphEdited(oldValues, newValues);
        this.updateAfterSplit(focusSegment, splitRoots, components);
        this.pushUndo(operationId, this.graph.branchId.value, cutLinesNm);
        return true;
      }
    }
  }

  deleteMergeSubmission = (submission: MergeSubmission) => {
    const { mergeAnnotationState } = this;
    submission.locked = false;
    mergeAnnotationState.source.delete(
      mergeAnnotationState.source.getReference(submission.id),
    );
  };

  /**
   * Merge two selections outside the merge-line UI, for Zetta Trace.
   *
   * Delegates to submitMerge so the display bookkeeping it does — equivalence
   * replacement, mesh registration for the new root, retries — happens here too
   * rather than being reimplemented.
   */
  mergeSelections = async (
    sink: SegmentSelection,
    source: SegmentSelection,
  ): Promise<{ root: bigint; operationId: number }> => {
    return this.submitMerge({
      id: `zetta-trace-${sink.segmentId}-${source.segmentId}`,
      locked: false,
      sink,
      source,
    });
  };

  private submitMerge = async (
    submission: MergeSubmission,
    attempts = 1,
  ): Promise<{ root: bigint; operationId: number }> => {
    this.graph;
    const loadedSubsource = getGraphLoadedSubsource(this.layer)!;
    const annotationToNanometers =
      loadedSubsource.loadedDataSource.transform.inputSpace.value.scales.map(
        (x) => x / 1e-9,
      );
    submission.error = undefined;
    for (let i = 1; i <= attempts; i++) {
      try {
        // Capture old root IDs BEFORE merge (replaceSegments modifies them)
        const oldRootA = submission.sink.rootId;
        const oldRootB = submission.source!.rootId;

        // Here, not once: a retry can come after a time was chosen.
        this.assertLive();
        const {
          root: newRoot,
          pieces: mergedPieces,
          operationId,
        } = await this.graph.graphServer.mergeSegments(
          selectionInNanometers(submission.sink, annotationToNanometers),
          selectionInNanometers(submission.source!, annotationToNanometers),
          this.graph.branchId.value,
        );
        this.provisionMeshes([oldRootA, oldRootB], [newRoot]);
        const oldValues = new Uint64Set();
        oldValues.add(oldRootA);
        oldValues.add(oldRootB);
        const newValues = new Uint64Set();
        newValues.add(newRoot);
        this.notifyGraphEdited(oldValues, newValues);

        const segmentsState =
          this.layer.displayState.segmentationGroupState.value;
        segmentsState.visibleSegments.add(newRoot);
        segmentsState.selectedSegments.add(newRoot);
        // Register the new root with the mesh source so its mesh fragments
        // are fetched — without this the post-merge 3D view rendered only
        // the slice of pieces that happened to load via residual chunks
        // and the full merged volume only appeared after a manual reload.
        this.meshAddNewSegments([newRoot]);
        this.pushUndo(operationId, this.graph.branchId.value);
        // Populate equivalences directly from the merge response's `pieces`
        // field — server returns the union of pieces from both pre-merge
        // roots, so we avoid the post-edit /leaves round-trip that goes
        // through the lagging pieces_latest_by_root MV. Mirror
        // updateAfterSplit: deliberately NO refreshChunkSources here — it
        // clears the equivalences we just set and the chunk re-fetch races
        // the same MV, intermittently leaving one of the merged segments
        // unhighlighted in 2D until the MV catches up. The chunk pixel data
        // is unchanged by a merge; these in-memory links are all the shader
        // needs.
        if (mergedPieces.length > 0) {
          // One delta: re-point the merged pieces onto newRoot and retire the
          // old roots. Patches the equivalences table in place rather than
          // forcing a full ~1s rebuild (the old deleteSet + per-piece link each
          // bumped the generation into a full rebuild).
          segmentsState.segmentEquivalences.applyEquivalenceDelta(
            [{ root: newRoot, pieces: mergedPieces }],
            [oldRootA, oldRootB],
          );
        } else {
          // Legacy-server fallback (no `pieces` in the merge response): keep
          // the old roots visible while the async /leaves resolves, and
          // refresh chunks so their LUT trailers rebuild the mapping.
          segmentsState.segmentEquivalences.deleteSet(oldRootA);
          segmentsState.segmentEquivalences.deleteSet(oldRootB);
          segmentsState.visibleSegments.add(oldRootA);
          segmentsState.visibleSegments.add(oldRootB);
          this.graph.graphServer
            .getLeaves(
              newRoot,
              segmentsState.timestamp.value ?? 0,
              this.graph.branchId.value,
            )
            .then((pieces) => {
              for (const piece of pieces) {
                segmentsState.segmentEquivalences.link(newRoot, piece);
              }
            })
            .catch((e: unknown) => {
              StatusMessage.showTemporaryMessage(
                `Failed to load pieces for ${newRoot}: ${e instanceof Error ? e.message : String(e)}`,
                6000,
              );
            });
          this.refreshChunkSources();
        }
        return { root: newRoot, operationId };
      } catch (err) {
        if (i === attempts) {
          submission.error = err.message || "unknown";
          throw err;
        }
      }
    }

    return { root: 0n, operationId: 0 }; // appease typescript
  };

  async bulkMerge(submissions: MergeSubmission[]) {
    const { merges } = this.state.mergeState;
    const startedAt = Date.now();
    const bulkMergeHelper = (
      submissions: MergeSubmission[],
    ): Promise<bigint[]> => {
      return new Promise((f) => {
        if (submissions.length === 0) {
          f([]);
          return;
        }
        const segmentsToRemove: bigint[] = [];
        let completed = 0;
        let activeLoops = 0;
        const loop = (completedAt: number, pending: MergeSubmission[]) => {
          if (completed === submissions.length || pending.length === 0) return;
          activeLoops++;
          let failed: MergeSubmission[] = [];
          const checkDone = () => {
            loopDone++;
            if (loopDone === pending.length) {
              activeLoops -= 1;
            }
            if (activeLoops === 0) {
              f(segmentsToRemove);
            }
          };
          let loopDone = 0;
          for (const submission of pending) {
            submission.locked = true;
            submission.status = "trying...";
            merges.changed.dispatch();
            const segments = [
              submission.source!.rootId,
              submission.sink.rootId,
            ];
            const startedAt = Date.now();
            this.submitMerge(submission, 3)
              .then(({ root: mergedRoot }) => {
                segmentsToRemove.push(...segments);
                submission.status = editTookLabel("merge", startedAt);
                submission.mergedRoot = mergedRoot;
                merges.changed.dispatch();
                completed += 1;
                loop(completed, failed);
                failed = [];
                checkDone();
                this.deleteMergeSubmission(submission);
              })
              .catch(() => {
                merges.changed.dispatch();
                failed.push(submission);
                if (completed > completedAt) {
                  loop(completed, failed);
                  failed = [];
                }
                checkDone();
              });
          }
        };
        loop(completed, submissions);
      });
    };

    submissions = submissions.filter((x) => !x.locked && x.source);
    const segmentsToRemove = await bulkMergeHelper(submissions);
    const segmentsToAdd: bigint[] = [];
    for (const submission of submissions) {
      if (submission.error) {
        submission.locked = false;
        submission.status = submission.error;
      } else if (submission.mergedRoot) {
        segmentsToAdd.push(submission.mergedRoot);
      }
    }
    const segmentsState = this.layer.displayState.segmentationGroupState.value;
    // submitMerge already applied every merged root to the display: mesh,
    // visible+selected, and equivalences (linked from the merge response's
    // pieces). All that remains for a single merge is dropping the retired
    // roots from the selection.
    segmentsState.selectedSegments.delete(segmentsToRemove);
    // The re-resolve + getLeaves below only matter for chained BATCH merges,
    // where a root submitMerge just showed may have been merged again earlier in
    // the same batch. For a single interactive merge it only re-does submitMerge's
    // work and, worse, mutates segmentEquivalences twice more (deleteSet + async
    // link) — each forcing another full GPU equivalences-table rebuild (~1s at
    // FAFB scale) on top of the one submitMerge already triggered.
    if (submissions.length > 1) {
      const latestRoots = await this.graph.graphServer.filterLatestRoots(
        segmentsToAdd,
        segmentsState.timestamp.value ?? 0,
        false,
        this.graph.branchId.value,
      );
      const { visibleSegments, selectedSegments } = segmentsState;
      this.meshAddNewSegments(latestRoots);
      selectedSegments.add(latestRoots);
      visibleSegments.add(latestRoots);
      for (const oldRoot of segmentsToRemove) {
        segmentsState.segmentEquivalences.deleteSet(oldRoot);
      }
      for (const newRoot of latestRoots) {
        this.graph.graphServer
          .getLeaves(
            newRoot,
            segmentsState.timestamp.value ?? 0,
            this.graph.branchId.value,
          )
          .then((pieces) => {
            for (const piece of pieces) {
              segmentsState.segmentEquivalences.link(newRoot, piece);
            }
          })
          .catch((e: unknown) => {
            StatusMessage.showTemporaryMessage(
              `Failed to load pieces for ${newRoot}: ${e instanceof Error ? e.message : String(e)}`,
              6000,
            );
          });
      }
    }
    merges.changed.dispatch();

    // Each submission does record its own duration, but the row carrying it is
    // deleted in the same tick it succeeds, so nobody ever saw it. Report the
    // whole call instead — the span every other edit reports: the click through
    // to the segments changing on screen, mesh refresh included.
    const merged = submissions.filter((x) => x.mergedRoot !== undefined).length;
    if (merged > 0) {
      StatusMessage.showTemporaryMessage(
        `Merged ${merged} pair(s) — ${editTookLabel("merge", startedAt)}.`,
        4000,
      );
    }
  }

  async submitFindPath(
    precisionMode: boolean,
    annotationToNanometers: Float64Array,
  ): Promise<boolean> {
    const {
      state: { findPathState },
    } = this;
    const { source, target } = findPathState;
    if (!source.value || !target.value) return false;
    const centroids = await this.graph.findPath(
      source.value,
      target.value,
      precisionMode,
      annotationToNanometers,
    );
    StatusMessage.showTemporaryMessage("Path found!", 5000);
    findPathState.centroids.value = centroids;
    return true;
  }
}

async function withErrorMessageHTTP<T>(
  promise: Promise<T>,
  options: {
    initialMessage?: string;
    errorPrefix: string;
  },
): Promise<T> {
  let status: StatusMessage | undefined = undefined;
  let dispose = () => {};
  if (options.initialMessage) {
    status = new StatusMessage(true);
    status.setText(options.initialMessage);
    dispose = status.dispose.bind(status);
  }
  try {
    const response = await promise;
    dispose();
    return response;
  } catch (e) {
    if (e instanceof HttpError && e.response) {
      const { errorPrefix = "" } = options;
      // Calcada answers {"code","error","message"} and leaves message empty on
      // the general split, so parseCalcadaError — which reads only .message —
      // reduces every one of its failures to "unknown error".
      const msg = (await wrapCalcadaError(e)).message || "unknown error";
      if (!status) {
        status = new StatusMessage(true);
      }
      status.setErrorMessage(errorPrefix + msg);
      status.setVisible(true);
      throw new Error(`[${e.response.status}] ${errorPrefix}${msg}`);
    }
    throw e;
  }
}

const selectionInNanometers = (
  selection: SegmentSelection,
  annotationToNanometers: Float64Array,
): SegmentSelection => {
  const { rootId, segmentId, position } = selection;
  return {
    rootId,
    segmentId,
    position: position.map((val, i) => val * annotationToNanometers[i]),
  };
};

// The server's cap on candidates per segment in one read.
const MAX_CANDIDATES_PER_SEGMENT = 500;
/** The digits an annotation list shows of a dimension's scale. */
const LIST_SCALE_PRECISION = 2;

function parseEdgeCandidate(c: any): EdgeCandidate {
  return {
    lineId: parseUint64(c.line_id),
    score: Number(c.score),
    selfPieceId: parseUint64(c.self_piece_id),
    partnerPieceId: parseUint64(c.partner_piece_id),
    partnerRootId: parseUint64(c.partner_root_id),
    pointA: Float32Array.from(c.point_a),
    pointB: Float32Array.from(c.point_b),
    nInterfaces: Number(c.n_interfaces),
    modelDecision: String(c.model_decision),
    label: String(c.label ?? ""),
    hidingDecision: String(c.hiding_decision ?? ""),
    partnerVoxels: Number(c.partner_voxels ?? 0),
    partnerClasses: parseClassCounts(c.partner_classes),
    partnerHasInfo: c.partner_has_info === true,
    selfVoxels: Number(c.self_voxels ?? 0),
    selfClasses: parseClassCounts(c.self_classes),
    selfHasInfo: c.self_has_info === true,
  };
}

export class CalcadaGraphServerInterface {
  constructor(private httpSource: HttpSource) {}

  async getTimestampLimit() {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const response = await fetchOkImpl(`${baseUrl}/oldest_timestamp`).then(
      (response) => response.json(),
    );
    const isoString = verifyObjectProperty(response, "iso", verifyString);
    return new Date(isoString).valueOf();
  }

  async getRoot(segment: bigint, timestamp = 0, branchId = 0) {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const jsonResp = await withErrorMessageHTTP(
      fetchOkImpl(
        appendCoordParams(
          `${baseUrl}/node/${String(segment)}/root?int64_as_str=1`,
          { timestamp, branchId },
        ),
        {},
      ).then((response) => response.json()),
      {
        initialMessage: `Retrieving root for segment ${segment}`,
        errorPrefix: "Could not fetch root: ",
      },
    );
    return parseUint64(jsonResp.root_id);
  }

  async getRoots(segments: bigint[], timestamp = 0, branchId = 0) {
    if (segments.length === 0) return [];
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const jsonResp = await withErrorMessageHTTP(
      fetchOkImpl(
        appendCoordParams(`${baseUrl}/roots?int64_as_str=1`, {
          timestamp,
          branchId,
        }),
        {
          method: "POST",
          body: JSON.stringify({
            node_ids: segments.map((segment) => segment.toString()),
          }),
        },
      ).then((response) => response.json()),
      {
        initialMessage: `Retrieving roots for ${segments.length} segment(s)`,
        errorPrefix: "Could not fetch roots: ",
      },
    );
    return (jsonResp.root_ids as string[]).map(parseUint64);
  }

  async getLeaves(
    segment: bigint,
    timestamp = 0,
    branchId = 0,
  ): Promise<bigint[]> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const jsonResp = await withErrorMessageHTTP(
      fetchOkImpl(
        appendCoordParams(
          `${baseUrl}/node/${String(segment)}/leaves?int64_as_str=1`,
          { timestamp, branchId },
        ),
        {},
      ).then((response) => response.json()),
      {
        initialMessage: `Retrieving leaves for segment ${segment}`,
        errorPrefix: "Could not fetch leaves: ",
      },
    );
    const leafIds: string[] = jsonResp.leaf_ids || [];
    return leafIds.map(parseUint64);
  }

  async getEdgeComponents(
    segment: bigint,
    timestamp = 0,
    branchId = 0,
  ): Promise<bigint[][]> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const jsonResp = await withErrorMessageHTTP(
      fetchOkImpl(
        appendCoordParams(
          `${baseUrl}/node/${String(segment)}/components?int64_as_str=1`,
          { timestamp, branchId },
        ),
        {},
      ).then((response) => response.json()),
      {
        initialMessage: `Retrieving components for segment ${segment}`,
        errorPrefix: "Could not fetch components: ",
      },
    );
    const components: string[][] = jsonResp.components || [];
    return components.map((c) => c.map(parseUint64));
  }

  // debugGraph fetches a root's pieces (anchored at their representative voxel,
  // or their bbox centre when they have none) and edges (with
  // status), for the piece-split tool's debug overlay: colour each piece
  // distinctly and draw a line per edge. Reveals a kept-whole segment's internal
  // structure once a piece split has left it a single colour.
  async debugGraph(
    segment: bigint,
    timestamp = 0,
    branchId = 0,
  ): Promise<{
    rootId: bigint;
    pieces: {
      id: bigint;
      center: [number, number, number];
      // Where center came from: a piece's ingested representative voxel, or its
      // bbox centre when there is none. A bbox centre can sit outside its own
      // mesh, so a node drawn off the object is worth being able to explain.
      anchor: "rep" | "bbox";
      external: boolean;
    }[];
    edges: {
      a: bigint;
      b: bigint;
      affinity: number;
      area: number;
      status: string;
      pos: [number, number, number];
    }[];
  }> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const jsonResp = await withErrorMessageHTTP(
      fetchOkImpl(
        appendCoordParams(
          `${baseUrl}/node/${String(segment)}/debug_graph?int64_as_str=1`,
          { timestamp, branchId },
        ),
        {},
      ).then((response) => response.json()),
      {
        initialMessage: `Retrieving debug graph for segment ${segment}`,
        errorPrefix: "Could not fetch debug graph: ",
      },
    );
    const pieces = (jsonResp.pieces || []).map(
      (p: {
        id: string;
        center: [number, number, number];
        anchor?: string;
        external?: boolean;
      }) => ({
        id: parseUint64(p.id),
        center: p.center,
        anchor: p.anchor === "rep" ? ("rep" as const) : ("bbox" as const),
        external: p.external === true,
      }),
    );
    const edges = (jsonResp.edges || []).map(
      (e: {
        a: string;
        b: string;
        affinity: number;
        area: number;
        status: string;
        pos?: [number, number, number];
      }) => ({
        a: parseUint64(e.a),
        b: parseUint64(e.b),
        affinity: e.affinity,
        area: e.area,
        status: e.status,
      }),
    );
    // The server resolves whatever id it was given to a root, so this is how a
    // click that landed on a piece is folded onto the segment it belongs to.
    return { rootId: parseUint64(jsonResp.root_id), pieces, edges };
  }

  async mergeSegments(
    first: SegmentSelection,
    second: SegmentSelection,
    branchId = 0,
  ): Promise<{ root: bigint; pieces: bigint[]; operationId: number }> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const promise = fetchOkImpl(
      appendCoordParams(`${baseUrl}/merge?int64_as_str=1`, { branchId }),
      {
        method: "POST",
        // Edits are user-blocking: hint the browser to send this ahead of the
        // low-priority chunk/mesh downloads that otherwise saturate the
        // connection and stall the request in the queue.
        priority: "high",
        body: JSON.stringify([
          [String(first.segmentId), ...first.position],
          [String(second.segmentId), ...second.position],
        ]),
      },
    );
    try {
      const response = await promise;
      const jsonResp = await response.json();
      const root = parseUint64(jsonResp.new_root_ids[0]);
      // Server returns the union of pieces from the two merged roots so the
      // client can populate equivalences without an extra /leaves round-trip
      // that goes through the lagging pieces_latest_by_root MV.
      const rawPieces: string[] = jsonResp.pieces ?? [];
      const pieces = rawPieces.map(parseUint64);
      const operationId = Number(jsonResp.operation_id ?? 0);
      return { root, pieces, operationId };
    } catch (e) {
      if (e instanceof HttpError) {
        const msg = await parseCalcadaError(e);
        throw new Error(msg);
      }
      throw e;
    }
  }

  async fetchCandidates(
    rootId: bigint,
    opts: {
      // Naming the ingest wave is optional: the server resolves it when a
      // graph has only one, and refuses — naming the choices — when it does
      // not, which is the only case where picking silently would be wrong.
      batch?: string;
      limit?: number;
      minScore?: number;
      minPieceVoxels?: number;
      rejectedBy?: string[];
      branchId?: number;
      // Speculative callers pass "low" so they cannot preempt the fetch the
      // proofreader is actually waiting on.
      priority?: "high" | "low";
      // Centre in global coordinates with per-axis semi-axes in the same units.
      // Both or neither: the server rejects half a sphere.
      center?: readonly [number, number, number];
      radius?: readonly [number, number, number];
      // Read what every replica has, including a write made a moment ago. Many
      // times the cost of a plain read, so only for straight after an edit.
      consistent?: boolean;
    },
  ): Promise<EdgeCandidate[]> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const params = new URLSearchParams({ int64_as_str: "1" });
    if (opts.batch) params.set("batch", opts.batch);
    if (opts.consistent) params.set("consistent", "1");
    if (opts.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts.minScore !== undefined) {
      params.set("min_score", String(opts.minScore));
    }
    if (opts.minPieceVoxels) {
      params.set("min_piece_voxels", String(opts.minPieceVoxels));
    }
    // Omitted entirely when empty, which the server reads as "anyone's
    // rejection counts" — an empty parameter would mean the same thing but
    // relies on the server trimming blanks.
    if (opts.rejectedBy?.length) {
      params.set("rejected_by", opts.rejectedBy.join(","));
    }
    if (opts.branchId) params.set("branch_id", String(opts.branchId));
    if (opts.center !== undefined && opts.radius !== undefined) {
      params.set("center", opts.center.join(","));
      params.set("radius", opts.radius.join(","));
    }
    const response = await fetchOkImpl(
      `${baseUrl}/segment/${rootId}/candidates?${params.toString()}`,
      { priority: opts.priority ?? "high" },
    );
    const jsonResp = await response.json();
    return (jsonResp.candidates ?? []).map(parseEdgeCandidate);
  }

  /**
   * The candidates between the given segments only, as many as the server
   * lists per segment; each pair comes under both of its segments.
   */
  async fetchCandidatesBetween(
    rootIds: readonly bigint[],
    branchId = 0,
  ): Promise<Map<bigint, EdgeCandidate[]>> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const params = new URLSearchParams({ int64_as_str: "1" });
    if (branchId) params.set("branch_id", String(branchId));
    const response = await fetchOkImpl(`${baseUrl}/candidates?${params}`, {
      method: "POST",
      body: JSON.stringify({
        segment_ids: rootIds.map(String),
        between_segments: true,
        all_contacts: true,
        include_hidden: true,
        limit: MAX_CANDIDATES_PER_SEGMENT,
      }),
    });
    const jsonResp = await response.json();
    return new Map(
      Object.entries(jsonResp.candidates ?? {}).map(([root, candidates]) => [
        parseUint64(root),
        (candidates as any[]).map(parseEdgeCandidate),
      ]),
    );
  }

  /**
   * What each root is now: itself while current, what its pieces belong to
   * after a merge or split, nothing when there is nothing to follow.
   */
  async fetchLatestRoots(
    roots: bigint[],
    branchId: number,
  ): Promise<Map<bigint, bigint[]>> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const params = new URLSearchParams();
    if (branchId) params.set("branch_id", String(branchId));
    const response = await fetchOkImpl(
      `${baseUrl}/latest_roots?${params.toString()}`,
      {
        method: "POST",
        body: JSON.stringify({ root_ids: roots.map(String) }),
      },
    );
    const jsonResp = await response.json();
    const out = new Map<bigint, bigint[]>();
    for (const [root, successors] of Object.entries(jsonResp.roots ?? {})) {
      out.set(
        parseUint64(root),
        (successors as string[]).map((id) => parseUint64(id)),
      );
    }
    return out;
  }

  /** Who has rejected a candidate on this graph, not counting the caller. */
  async fetchCandidateReviewers(branchId: number): Promise<string[]> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const params = new URLSearchParams();
    if (branchId) params.set("branch_id", String(branchId));
    const response = await fetchOkImpl(
      `${baseUrl}/candidates/reviewers?${params.toString()}`,
      { priority: "low" },
    );
    const jsonResp = await response.json();
    return (jsonResp.reviewers ?? []).map(String);
  }

  async fetchPieceGraphContext(
    pieces: bigint[],
    hops: number,
    partSizes: number[],
    branchId: number,
  ): Promise<unknown> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const response = await fetchOkImpl(`${baseUrl}/piece_graph_context`, {
      method: "POST",
      body: JSON.stringify({
        branch_id: branchId,
        piece_ids: pieces.map(String),
        hops,
        part_max_voxels: partSizes,
      }),
    });
    return response.json();
  }

  async fetchCandidateOverview(
    rootId: bigint,
    opts: {
      // Naming the ingest wave is optional: the server resolves it when a
      // graph has only one, and refuses — naming the choices — when it does
      // not, which is the only case where picking silently would be wrong.
      batch?: string;
      minScore?: number;
      minPieceVoxels?: number;
      rejectedBy?: string[];
      branchId?: number;
    },
  ): Promise<PieceOverview[]> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const params = new URLSearchParams({ int64_as_str: "1" });
    if (opts.batch) params.set("batch", opts.batch);
    if (opts.minScore) params.set("min_score", String(opts.minScore));
    if (opts.minPieceVoxels) {
      params.set("min_piece_voxels", String(opts.minPieceVoxels));
    }
    if (opts.rejectedBy?.length) {
      params.set("rejected_by", opts.rejectedBy.join(","));
    }
    if (opts.branchId) params.set("branch_id", String(opts.branchId));
    const response = await fetchOkImpl(
      `${baseUrl}/segment/${rootId}/candidate_overview?${params.toString()}`,
      { priority: "low" },
    );
    const jsonResp = await response.json();
    return parsePieceOverviews(jsonResp.pieces ?? []);
  }

  async postCandidateDecision(
    request: CandidateDecisionRequest,
    branchId = 0,
  ): Promise<void> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const params = new URLSearchParams();
    if (branchId) params.set("branch_id", String(branchId));
    const query = params.toString();
    await fetchOkImpl(
      `${baseUrl}/candidates/decision${query ? `?${query}` : ""}`,
      { method: "POST", body: candidateDecisionBody(request) },
    );
  }

  async splitSegments(
    first: SegmentSelection[],
    second: SegmentSelection[],
    branchId = 0,
  ): Promise<SplitOutcome> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const promise = fetchOkImpl(
      appendCoordParams(`${baseUrl}/split?int64_as_str=1`, { branchId }),
      {
        method: "POST",
        // See mergeSegments: edits jump the chunk/mesh download queue.
        priority: "high",
        body: JSON.stringify({
          sources: first.map((x) => [String(x.segmentId), ...x.position]),
          sinks: second.map((x) => [String(x.segmentId), ...x.position]),
        }),
      },
    );
    const response = await withErrorMessageHTTP(promise, {
      initialMessage: `Splitting ${first.length} sources from ${second.length} sinks`,
      errorPrefix: "Split failed: ",
    });
    const jsonResp = await response.json();
    const roots: bigint[] = new Array(jsonResp.new_root_ids.length);
    for (let i = 0; i < roots.length; ++i) {
      roots[i] = parseUint64(jsonResp.new_root_ids[i]);
    }
    const rawComponents: string[][] = jsonResp.components || [];
    const components = rawComponents.map((c) => c.map(parseUint64));
    const operationId = Number(jsonResp.operation_id ?? 0);
    return {
      roots,
      components,
      operationId,
      cutLinesNm: parseCutLinesNm(jsonResp.cut_lines_nm),
    };
  }

  // splitByPieces is the second half of a stepped split: the regular multicut,
  // told which pieces are the blue side and which the red rather than deriving
  // them from coordinates. After generalSplit(piecesOnly) the parent piece no
  // longer exists, so its sub-pieces have to be named directly.
  async splitByPieces(
    sourcePieces: bigint[],
    sinkPieces: bigint[],
    branchId = 0,
  ): Promise<SplitOutcome> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const promise = fetchOkImpl(
      appendCoordParams(`${baseUrl}/split?int64_as_str=1`, { branchId }),
      {
        method: "POST",
        priority: "high",
        body: JSON.stringify({
          source_pieces: sourcePieces.map((x) => x.toString()),
          sink_pieces: sinkPieces.map((x) => x.toString()),
        }),
      },
    );
    const response = await withErrorMessageHTTP(promise, {
      initialMessage: `Cutting ${sourcePieces.length} source piece(s) from ${sinkPieces.length}`,
      errorPrefix: "Split failed: ",
    });
    const jsonResp = await response.json();
    const rootIds: string[] = jsonResp.new_root_ids ?? [];
    const rawComponents: string[][] = jsonResp.components || [];
    return {
      roots: rootIds.map((x) => parseUint64(x)),
      components: rawComponents.map((c) => c.map(parseUint64)),
      operationId: Number(jsonResp.operation_id ?? 0),
      cutLinesNm: parseCutLinesNm(jsonResp.cut_lines_nm),
    };
  }

  // generalSplit runs the whole split in one atomic backend operation: it cuts
  // every piece holding BOTH colours in two, then multicuts the segment into two
  // roots — returned as roots + components (Components[i] belongs to roots[i]).
  // One op, so a single Ctrl+Z reverts it. origin records 2D (exact voxel) vs 3D
  // (mesh pick; the backend snaps to the nearest in-piece voxel).
  async generalSplit(
    points: {
      color: "blue" | "red";
      pieceId: bigint;
      x: number;
      y: number;
      z: number;
      origin: "2d" | "3d";
    }[],
    branchId = 0,
    // piecesOnly stops after the piece split: the sub-pieces and the edges
    // derived for them are written, the segment stays whole, and the multicut is
    // left to a separate call. It exists to make that intermediate graph
    // inspectable, which is otherwise invisible.
    piecesOnly = false,
    // Off by default: the backend then skips the image read entirely and cuts
    // on geometry alone.
    pricing: CutPricing = { useImage: false },
  ): Promise<
    SplitOutcome & {
      splitPieces: {
        old: bigint;
        blue: bigint;
        red: bigint;
        origin: "user" | "auto";
      }[];
    }
  > {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    let response: Response;
    try {
      response = await fetchOkImpl(
        appendCoordParams(
          `${baseUrl}/split/general?int64_as_str=1${piecesOnly ? "&pieces_only=true" : ""}`,
          { branchId },
        ),
        {
          method: "POST",
          body: JSON.stringify({
            points: points.map((p) => ({
              color: p.color,
              // piece_id is a tagged uint64 > 2^53; send as a string.
              piece_id: p.pieceId.toString(),
              x: p.x,
              y: p.y,
              z: p.z,
              origin: p.origin,
            })),
            use_image: pricing.useImage,
            brightness_weight: pricing.brightnessWeight,
            z_image_discount: pricing.zImageDiscount,
          }),
        },
      );
    } catch (e) {
      throw await wrapCalcadaError(e);
    }
    const jsonResp = await response.json();
    const rootIds: string[] = jsonResp.new_root_ids ?? [];
    const comps: string[][] = jsonResp.components ?? [];
    const subs: { old: string; blue: string; red: string; origin?: string }[] =
      jsonResp.split_pieces ?? [];
    return {
      operationId: Number(jsonResp.operation_id ?? 0),
      roots: rootIds.map((x) => parseUint64(x)),
      components: comps.map((c) => c.map((x) => parseUint64(x))),
      cutLinesNm: parseCutLinesNm(jsonResp.cut_lines_nm),
      splitPieces: subs.map((sp) => ({
        old: parseUint64(sp.old),
        blue: parseUint64(sp.blue),
        red: parseUint64(sp.red),
        // "auto" marks a piece the backend had to cut on its own to satisfy the
        // request; nothing renders it, it exists for debugging.
        origin: sp.origin === "auto" ? ("auto" as const) : ("user" as const),
      })),
    };
  }

  /**
   * Ask what the split would mark, without marking it.
   *
   * The first of the three steps a proofreader can drive by hand, and the only
   * one that writes nothing. The carve recomputes these points rather than
   * being handed them, so this is purely something to look at before deciding.
   */
  async generalSplitPoints(
    points: {
      color: "blue" | "red";
      pieceId: bigint;
      x: number;
      y: number;
      z: number;
      origin: "2d" | "3d";
    }[],
    branchId: number,
    pricing: CutPricing,
  ): Promise<{
    conflicted: bigint[];
    artificialPoints: {
      color: "blue" | "red";
      pieceId: bigint;
      voxel: [number, number, number];
    }[];
  }> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    let response: Response;
    try {
      response = await fetchOkImpl(
        appendCoordParams(`${baseUrl}/split/general/points?int64_as_str=1`, {
          branchId,
        }),
        {
          method: "POST",
          body: JSON.stringify({
            points: points.map((p) => ({
              color: p.color,
              piece_id: p.pieceId.toString(),
              x: p.x,
              y: p.y,
              z: p.z,
              origin: p.origin,
            })),
            use_image: pricing.useImage,
            brightness_weight: pricing.brightnessWeight,
            z_image_discount: pricing.zImageDiscount,
          }),
        },
      );
    } catch (e) {
      throw await wrapCalcadaError(e);
    }
    const jsonResp = await response.json();
    return {
      conflicted: (jsonResp.conflicted ?? []).map((x: string) =>
        parseUint64(x),
      ),
      artificialPoints: (jsonResp.artificial_points ?? []).map(
        (p: {
          color: string;
          piece_id: string;
          x: number;
          y: number;
          z: number;
        }) => ({
          color: p.color === "red" ? ("red" as const) : ("blue" as const),
          pieceId: parseUint64(p.piece_id),
          voxel: [p.x, p.y, p.z] as [number, number, number],
        }),
      ),
    };
  }

  // revertOperation asks the backend to undo a prior edit (calcada-only). It
  // re-asserts the operation's pre-edit graph state and, for voxel-changing
  // splits, restores the branch-overlay voxels. Returns the restored roots so
  // the caller can refresh selection/mesh.
  async revertOperation(
    operationId: number,
    branchId = 0,
  ): Promise<{
    operationId: number;
    restoredRoots: bigint[];
    supersededRoots: bigint[];
  }> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    let response: Response;
    try {
      response = await fetchOkImpl(
        appendCoordParams(
          `${baseUrl}/operation/${operationId}/revert?int64_as_str=1`,
          { branchId },
        ),
        { method: "POST" },
      );
    } catch (e) {
      throw await wrapCalcadaError(e);
    }
    const jsonResp = await response.json();
    const rootIds: string[] = jsonResp.restored_root_ids ?? [];
    const superseded: string[] = jsonResp.superseded_root_ids ?? [];
    return {
      operationId: Number(jsonResp.operation_id ?? 0),
      restoredRoots: rootIds.map((x) => parseUint64(x)),
      supersededRoots: superseded.map((x) => parseUint64(x)),
    };
  }

  async filterLatestRoots(
    segments: bigint[],
    timestamp = 0,
    flipResult = false,
    branchId = 0,
  ): Promise<bigint[]> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const url = appendCoordParams(`${baseUrl}/is_latest_roots`, {
      timestamp,
      branchId,
    });
    const promise = fetchOkImpl(url, {
      method: "POST",
      body: JSON.stringify({ node_ids: segments.map((x) => x.toString()) }),
    });
    const jsonResp = await withErrorMessageHTTP(
      promise.then((response) => response.json()),
      {
        errorPrefix: "Could not check latest: ",
      },
    );
    const res: bigint[] = [];
    for (const [i, isLatest] of jsonResp.is_latest.entries()) {
      if (isLatest !== flipResult) {
        res.push(segments[i]);
      }
    }
    return res;
  }

  async findPath(
    first: SegmentSelection,
    second: SegmentSelection,
    precisionMode: boolean,
    branchId: number,
  ) {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const promise = fetchOkImpl(
      appendCoordParams(
        `${baseUrl}/graph/find_path?int64_as_str=1&precision_mode=${Number(
          precisionMode,
        )}`,
        { branchId },
      ),
      {
        method: "POST",
        body: JSON.stringify([
          [String(first.rootId), ...first.position],
          [String(second.rootId), ...second.position],
        ]),
      },
    );
    const jsonResp = await withErrorMessageHTTP(
      promise.then((response) => response.json()),
      {
        initialMessage: `Finding path between ${first.segmentId} and ${second.segmentId}`,
        errorPrefix: "Path finding failed: ",
      },
    );
    const pieceCentroidsKey = "centroids_list";
    const centroids = verifyObjectProperty(jsonResp, pieceCentroidsKey, (x) =>
      parseArray(x, verifyFloatArray),
    );
    const missingL2IdsKey = "failed_l2_ids";
    const missingL2Ids = jsonResp[missingL2IdsKey];
    if (missingL2Ids && missingL2Ids.length > 0) {
      StatusMessage.showTemporaryMessage(
        "Some level 2 meshes are missing, so the path shown may have a poor level of detail.",
      );
    }
    const l2_path = verifyOptionalObjectProperty(
      jsonResp,
      "l2_path",
      verifyStringArray,
    );
    return {
      centroids,
      l2_path,
    };
  }
}

export interface CalcadaLabeledTimestamp {
  id: string;
  label: string;
  timestampMs: number;
  visibility: string;
}

export interface CalcadaBranch {
  id: number;
  name: string;
  status: string;
  parentId: number;
}

export class CalcadaGraphSource extends SegmentationGraphSource {
  public graphServer: CalcadaGraphServerInterface;
  public filterLibrary: FilterLibrary;
  private l2CacheAvailable: boolean | undefined = undefined;
  readonly httpSource: HttpSource;
  private meshingHttpSource: HttpSource;
  public timestampLimit = new TrackableValue<number>(0, (x) => x);
  public branches = new WatchableValue<CalcadaBranch[]>([]);
  public labeledTimestamps = new WatchableValue<CalcadaLabeledTimestamp[]>([]);
  private branchesFetched = false;

  public get branchId(): TrackableValue<number> {
    return this.state.branchId;
  }

  constructor(
    public info: CalcadaMultiscaleVolumeInfo,
    private chunkSource: CalcadaMultiscaleVolumeChunkSource,
    public state: CalcadaState,
  ) {
    super();
    const url = info.app!.segmentationUrl;
    this.httpSource = getHttpSource(
      chunkSource.sharedKvStoreContext.kvStoreContext,
      url,
    );
    this.graphServer = new CalcadaGraphServerInterface(this.httpSource);
    const filterPresets = new FilterPresetsClient(this.httpSource);
    // Presets are the user's across every graph on this server, so their
    // drafts are too.
    this.filterLibrary = new FilterLibrary(
      filterPresets,
      browserDraftStore(
        `${FILTER_DRAFTS_STORAGE_KEY}:${new URL(this.httpSource.baseUrl).origin}`,
      ),
    );
    this.meshingHttpSource = getHttpSource(
      chunkSource.sharedKvStoreContext.kvStoreContext,
      info.app!.meshingUrl,
    );
    this.graphServer.getTimestampLimit().then((limit) => {
      this.timestampLimit.value = limit;
    });
    this.startBranchRefreshWithRetry();
    this.startLabeledTimestampRefreshWithRetry();
    this.branchId.changed.add(() => this.triggerLabeledTimestampRefresh());
  }

  /** What each root is now on the branch, however many roots there are. */
  async latestRoots(
    roots: readonly bigint[],
    branchId: number,
  ): Promise<Map<bigint, bigint[]>> {
    const latest = new Map<bigint, bigint[]>();
    for (let i = 0; i < roots.length; i += LATEST_ROOTS_BATCH) {
      const batch = await this.graphServer.fetchLatestRoots(
        roots.slice(i, i + LATEST_ROOTS_BATCH),
        branchId,
      );
      for (const [root, successors] of batch) latest.set(root, successors);
    }
    return latest;
  }

  /**
   * Where each piece of a segment is, read from its mesh manifest — the same
   * request the mesh layer makes, so it is usually answered from cache.
   */
  async fetchSegmentSkeleton(rootId: bigint): Promise<SegmentSkeleton> {
    const { fetchOkImpl, baseUrl } = this.meshingHttpSource;
    const path = buildSkeletonPath(rootId, this.branchId.value);
    const response = await fetchOkImpl(baseUrl + path);
    return decodeSegmentSkeleton(await response.arrayBuffer());
  }

  async fetchPieceSpheres(rootId: bigint): Promise<Map<bigint, PieceSphere>> {
    const { fetchOkImpl, baseUrl } = this.meshingHttpSource;
    const path = buildManifestPath(rootId, 0, this.branchId.value);
    const response = await fetchOkImpl(baseUrl + path, { priority: "low" });
    return parsePieceSpheres(await response.json());
  }

  // startBranchRefreshWithRetry kicks off /branches and retries on failure —
  // the first call commonly races with the middleauth token handshake and
  // 401s. Without retry the dropdown stays stuck on "main" even after the
  // user is authenticated. Retries back off and stop after a few attempts so
  // a truly broken endpoint doesn't loop forever.
  private startBranchRefreshWithRetry(): void {
    const maxAttempts = 5;
    const baseDelayMs = 1500;
    let attempt = 0;
    const tick = () => {
      this.refreshBranches().catch((e) => {
        attempt++;
        if (attempt >= maxAttempts) {
          console.warn("Failed to fetch calcada branches:", e);
          return;
        }
        setTimeout(tick, baseDelayMs * attempt);
      });
    };
    tick();
  }

  private async refreshBranches(): Promise<void> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    // include_abandoned=true so the dropdown shows merged/abandoned branches
    // too — restoring state with branchId pointing at an abandoned branch
    // (e.g. an old diff link) needs that option to exist or the select falls
    // back to "main" and looks like the state didn't load. baseUrl is the
    // kvStore-resolved URL (no "middleauth+" prefix); fetchOkImpl on the raw
    // info.app.segmentationUrl fails because browser fetch() rejects the
    // middleauth+ scheme — the bug that left this dropdown empty all along.
    const url = `${baseUrl}/branches?include_abandoned=true`;
    const response = await fetchOkImpl(url);
    const data = await response.json();
    if (!Array.isArray(data)) {
      this.branches.value = [];
      return;
    }
    const parsed: CalcadaBranch[] = [];
    for (const entry of data) {
      if (!entry || typeof entry !== "object") continue;
      const id = (entry as any).branch_id;
      const name = (entry as any).branch_name;
      const status = (entry as any).status;
      const parentId = (entry as any).parent_branch_id;
      if (typeof id !== "number" || id === 0) continue;
      if (typeof name !== "string") continue;
      parsed.push({
        id,
        name,
        status: typeof status === "string" ? status : "active",
        parentId: typeof parentId === "number" ? parentId : 0,
      });
    }
    this.branches.value = parsed;
    this.branchesFetched = true;
  }

  public get hasFetchedBranches(): boolean {
    return this.branchesFetched;
  }

  public triggerBranchRefresh(): void {
    this.refreshBranches().catch((e) => {
      console.warn("Failed to refresh calcada branches:", e);
    });
  }

  // Same middleauth-handshake race as startBranchRefreshWithRetry: the first
  // fetch commonly 401s before the token is ready, so back off and retry.
  private startLabeledTimestampRefreshWithRetry(): void {
    const maxAttempts = 5;
    const baseDelayMs = 1500;
    let attempt = 0;
    const tick = () => {
      this.refreshLabeledTimestamps().catch((e) => {
        attempt++;
        if (attempt >= maxAttempts) {
          console.warn("Failed to fetch calcada labeled timestamps:", e);
          return;
        }
        setTimeout(tick, baseDelayMs * attempt);
      });
    };
    tick();
  }

  private async refreshLabeledTimestamps(): Promise<void> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const url = `${baseUrl}/labeled_timestamps?branch_id=${this.branchId.value}`;
    const response = await fetchOkImpl(url);
    const data = await response.json();
    if (!Array.isArray(data)) {
      this.labeledTimestamps.value = [];
      return;
    }
    const parsed: CalcadaLabeledTimestamp[] = [];
    for (const entry of data) {
      if (!entry || typeof entry !== "object") continue;
      const id = (entry as any).id;
      const label = (entry as any).label;
      const timestampSeconds = (entry as any).timestamp;
      const visibility = (entry as any).visibility;
      if (typeof id !== "string" || typeof label !== "string") continue;
      if (typeof timestampSeconds !== "number" || timestampSeconds <= 0) {
        continue;
      }
      parsed.push({
        id,
        label,
        timestampMs: Math.round(timestampSeconds * 1000),
        visibility: typeof visibility === "string" ? visibility : "public",
      });
    }
    this.labeledTimestamps.value = parsed;
  }

  public triggerLabeledTimestampRefresh(): void {
    this.refreshLabeledTimestamps().catch((e) => {
      console.warn("Failed to refresh calcada labeled timestamps:", e);
    });
  }

  // Status of an async create-from-branch copy. Running or terminal only: the
  // server reports no percentage for the copy, and the operation record it
  // answers from carries none either, so how far along a fork is is not
  // something anyone can ask.
  public async createBranchStatus(
    operationId: number,
  ): Promise<{ status: string }> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    const response = await fetchOkImpl(
      `${baseUrl}/branch/create/${operationId}`,
      {},
    );
    const body = await response.json();
    return {
      status: typeof body?.status === "string" ? body.status : "running",
    };
  }

  public async createBranch(
    branchName: string,
    parentBranchId: number,
  ): Promise<Response> {
    const { fetchOkImpl, baseUrl } = this.httpSource;
    return fetchOkImpl(`${baseUrl}/branch/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branch_name: branchName,
        parent_branch_id: parentBranchId,
      }),
    });
  }

  connect(
    layer: SegmentationUserLayer,
  ): Owned<SegmentationGraphSourceConnection> {
    return new GraphConnection(this, layer, this.chunkSource, this.state);
  }

  get visibleSegmentEquivalencePolicy() {
    return (
      VisibleSegmentEquivalencePolicy.MAX_REPRESENTATIVE |
      VisibleSegmentEquivalencePolicy.NONREPRESENTATIVE_EXCLUDED
    );
  }

  getRoot(segment: bigint, timestamp?: number) {
    return this.graphServer.getRoot(segment, timestamp, this.branchId.value);
  }

  getRoots(segments: bigint[], timestamp?: number) {
    return this.graphServer.getRoots(segments, timestamp, this.branchId.value);
  }

  async isL2CacheUrlAvailable() {
    if (this.l2CacheAvailable !== undefined) {
      return this.l2CacheAvailable;
    }
    try {
      const { l2CacheUrl, table } = this.info.app;
      const tableMapping = await fetchOk(`${l2CacheUrl}/table_mapping`).then(
        (response) => response.json(),
      );
      verifyObject(tableMapping);
      this.l2CacheAvailable = !!(tableMapping && tableMapping[table]);
      return this.l2CacheAvailable;
    } catch (e) {
      console.error("L2 cache check failed:", e);
      return false;
    }
  }

  async getAttributesForL2Ids(
    l2CacheUrl: string,
    table: string,
    l2Ids: string[],
  ) {
    const { fetchOkImpl } = this.httpSource;
    const repCoordinatesUrl = `${l2CacheUrl}/table/${table}/attributes`;
    const promise = fetchOkImpl(repCoordinatesUrl, {
      method: "POST",
      body: JSON.stringify({
        l2_ids: l2Ids,
      }),
    }).then((response) => response.json());
    return verifyObject(promise);
  }

  async findPath(
    first: SegmentSelection,
    second: SegmentSelection,
    precisionMode: boolean,
    annotationToNanometers: Float64Array,
  ): Promise<number[][]> {
    const { l2CacheUrl, table } = this.info.app;
    const l2CacheAvailable =
      precisionMode && (await this.isL2CacheUrlAvailable());
    let { centroids, l2_path } = await this.graphServer.findPath(
      selectionInNanometers(first, annotationToNanometers),
      selectionInNanometers(second, annotationToNanometers),
      precisionMode && !l2CacheAvailable,
      this.branchId.value,
    );
    if (precisionMode && l2CacheAvailable && l2_path) {
      try {
        const attributes = await this.getAttributesForL2Ids(
          l2CacheUrl,
          table,
          l2_path,
        );
        // many reasons why an l2 id might not have info
        // l2 cache has a process that takes time for new ids (even hours)
        // maybe a small fraction have no info
        // sometime l2 is so small (single voxel), it is ignored by l2
        // best to just drop those points
        centroids = l2_path
          .map((id) => {
            return verifyOptionalObjectProperty(attributes, id, (x) => {
              return verifyIntegerArray(x["rep_coord_nm"]);
            });
          })
          .filter((x): x is number[] => x !== undefined);
      } catch (e) {
        console.error("centroids transform failed:", e);
      }
    }
    const centroidsTransformed = centroids.map((point: number[]) => {
      return point.map((val, i) => val / annotationToNanometers[i]);
    });
    return centroidsTransformed;
  }

  tabContents(
    layer: SegmentationUserLayer,
    context: DependentViewContext,
    tab: SegmentationGraphSourceTab,
  ) {
    const parent = document.createElement("div");
    parent.style.display = "contents";
    const toolbox = document.createElement("div");
    toolbox.className = "neuroglancer-segmentation-toolbox";
    // Shared grid: each row's label and control become direct grid items
    // (see calcada.css), so all three labels share one automatically-sized
    // column and every control's input starts flush at the same left edge,
    // instead of each row independently sizing its own label.
    const layerControls = document.createElement("div");
    layerControls.className = "neuroglancer-calcada-layer-controls";
    layerControls.appendChild(
      addLayerControlToOptionsTab(tab, layer, tab.visibility, timeControl),
    );
    layerControls.appendChild(
      addLayerControlToOptionsTab(
        tab,
        layer,
        tab.visibility,
        labeledTimestampControl,
      ),
    );
    layerControls.appendChild(
      addLayerControlToOptionsTab(tab, layer, tab.visibility, branchControl),
    );
    parent.appendChild(layerControls);
    toolbox.appendChild(
      makeCalcadaToolButton(context, layer.toolBinder, {
        toolJson: CALCADA_MULTICUT_SEGMENTS_TOOL_ID,
        label: "Multicut",
        title: "Multicut segments",
        keys: keysForCustomTool(CALCADA_MULTICUT_SEGMENTS_TOOL_ID),
      }),
    );
    toolbox.appendChild(
      makeCalcadaToolButton(context, layer.toolBinder, {
        toolJson: CALCADA_MERGE_SEGMENTS_TOOL_ID,
        label: "Merge",
        title: "Merge segments",
        keys: keysForCustomTool(CALCADA_MERGE_SEGMENTS_TOOL_ID),
      }),
    );
    toolbox.appendChild(
      makeCalcadaToolButton(context, layer.toolBinder, {
        toolJson: CALCADA_FIND_PATH_TOOL_ID,
        label: "Find Path",
        title: "Find Path",
        keys: keysForCustomTool(CALCADA_FIND_PATH_TOOL_ID),
      }),
    );
    toolbox.appendChild(
      makeCalcadaToolButton(context, layer.toolBinder, {
        toolJson: CALCADA_PIECE_SPLIT_TOOL_ID,
        label: "Cut",
        title: "Cut a segment using blue/red points",
        keys: keysForCustomTool(CALCADA_PIECE_SPLIT_TOOL_ID),
      }),
    );
    toolbox.appendChild(
      makeCalcadaToolButton(context, layer.toolBinder, {
        toolJson: CALCADA_DEBUG_TOOL_ID,
        label: "Debug",
        keys: keysForCustomAction(CALCADA_DEBUG_TOGGLE_ACTION),
        title:
          "Debug overlay: colour every piece of the visible segments and draw " +
          "a line per edge in its segment's colour. Bind a key to " +
          "it from this button to toggle it without the mouse.",
      }),
    );
    parent.appendChild(toolbox);

    const segmentationGroupStateValue =
      layer.displayState.segmentationGroupState.value;
    const updateReadOnlyClass = () => {
      toolbox.classList.toggle(
        "calcada-time-travel-readonly",
        segmentationGroupStateValue.timestamp.value !== undefined,
      );
    };
    updateReadOnlyClass();
    context.registerDisposer(
      segmentationGroupStateValue.timestamp.changed.add(updateReadOnlyClass),
    );

    parent.appendChild(
      context.registerDisposer(
        new MulticutAnnotationLayerView(layer, layer.annotationDisplayState),
      ).element,
    );
    const tabElement = tab.element;
    tabElement.classList.add("neuroglancer-annotations-tab");
    tabElement.classList.add("neuroglancer-calcada-tab");
    return parent;
  }

  // following not used

  async merge(a: bigint, b: bigint): Promise<bigint> {
    a;
    b;
    return 0n;
  }

  async split(
    include: bigint,
    exclude: bigint,
  ): Promise<{ include: bigint; exclude: bigint }> {
    return { include, exclude };
  }

  trackSegment(
    _id: bigint,
    _callback: (id: bigint | null) => void,
  ): () => void {
    return () => {};
  }
}

class ChunkedGraphChunkSource
  extends SliceViewChunkSource
  implements ChunkedGraphChunkSourceInterface
{
  declare spec: ChunkedGraphChunkSpecification;
  declare OPTIONS: { spec: ChunkedGraphChunkSpecification };

  constructor(
    chunkManager: ChunkManager,
    options: {
      spec: ChunkedGraphChunkSpecification;
    },
  ) {
    super(chunkManager, options);
  }
}

class CalcadaChunkedGraphChunkSource extends WithParameters(
  WithSharedKvStoreContext(ChunkedGraphChunkSource),
  ChunkedGraphSourceParameters,
) {}

type ChunkedGraphLayerDisplayState = SegmentationDisplayState3D;

type TransformedChunkedGraphSource = FrontendTransformedSource<
  SliceViewRenderLayer,
  ChunkedGraphChunkSource
>;

interface AttachmentState {
  chunkTransform: ValueOrError<ChunkTransformParameters>;
  displayDimensionRenderInfo: DisplayDimensionRenderInfo;
  source?: NestedStateManager<TransformedChunkedGraphSource>;
}

class ChunkedGraphLayerSharedObject extends SegmentationLayerSharedObject {
  /** The group whose LUT this layer fills, for as long as the layer exists. */
  readonly group: SegmentationGroupState;

  constructor(
    ...args: ConstructorParameters<typeof SegmentationLayerSharedObject>
  ) {
    super(...args);
    this.group = this.displayState.segmentationGroupState.value;
  }
}

class SliceViewPanelChunkedGraphLayer extends SliceViewPanelRenderLayer {
  layerChunkProgressInfo = new LayerChunkProgressInfo();
  sharedObject: ChunkedGraphLayerSharedObject;
  readonly chunkTransform: WatchableValueInterface<
    ValueOrError<ChunkTransformParameters>
  >;

  private leafRequestsActive: SharedWatchableValue<boolean>;
  private leafRequestsStatusMessage: StatusMessage | undefined;

  constructor(
    public chunkManager: ChunkManager,
    public source: SliceViewSingleResolutionSource<ChunkedGraphChunkSource>,
    public displayState: ChunkedGraphLayerDisplayState,
    public localPosition: WatchableValueInterface<Float32Array>,
    nBitsForLayerId: number,
    private readonly branchId: WatchableValueInterface<number>,
  ) {
    super();
    this.leafRequestsActive = this.registerDisposer(
      SharedWatchableValue.make(chunkManager.rpc!, true),
    );
    this.chunkTransform = this.registerDisposer(
      makeCachedLazyDerivedWatchableValue(
        (modelTransform) =>
          makeValueOrError(() =>
            getChunkTransformParameters(valueOrThrow(modelTransform)),
          ),
        this.displayState.transform,
      ),
    );
    const sharedObject =
      (this.sharedObject =
      this.backend =
        this.registerDisposer(
          new ChunkedGraphLayerSharedObject(
            chunkManager,
            displayState,
            this.layerChunkProgressInfo,
          ),
        ));
    sharedObject.RPC_TYPE_ID = CHUNKED_GRAPH_LAYER_RPC_ID;
    sharedObject.initializeCounterpartWithChunkManager({
      source: source.chunkSource.addCounterpartRef(),
      localPosition: this.registerDisposer(
        SharedWatchableValue.makeFromExisting(
          chunkManager.rpc!,
          this.localPosition,
        ),
      ).rpcId,
      leafRequestsActive: this.leafRequestsActive.rpcId,
      nBitsForLayerId: this.registerDisposer(
        SharedWatchableValue.make(chunkManager.rpc!, nBitsForLayerId),
      ).rpcId,
      // Lets the worker tell which LUTs are this layer's. Sent with each
      // change as one message (sendLutView), never as separate values: between
      // two of them the worker would accept pairs of neither view.
      lutView: this.lutView,
    });
    this.registerDisposer(sharedObject.visibility.add(this.visibility));

    this.registerDisposer(
      this.leafRequestsActive.changed.add(() => {
        this.showOrHideMessage(this.leafRequestsActive.value);
      }),
    );
  }

  private get lutView(): LutView {
    const { timestamp, lutRevision } = this.sharedObject.group.graphView.value;
    return { timestamp, lutRevision, branchId: this.branchId.value };
  }

  /** Tells the worker to start an empty LUT for the group's current view. */
  sendLutView() {
    const { rpc, rpcId } = this.sharedObject;
    rpc!.invoke(CALCADA_LUT_VIEW_RPC_ID, {
      layer: rpcId,
      lutView: this.lutView,
    });
  }

  attach(attachment: VisibleLayerInfo<LayerView, AttachmentState>) {
    super.attach(attachment);
    const chunkTransform = this.chunkTransform.value;
    const displayDimensionRenderInfo =
      attachment.view.displayDimensionRenderInfo.value;
    attachment.state = {
      chunkTransform,
      displayDimensionRenderInfo,
    };
    attachment.state!.source = attachment.registerDisposer(
      registerNested(
        (
          context: RefCounted,
          transform: RenderLayerTransformOrError,
          displayDimensionRenderInfo: DisplayDimensionRenderInfo,
        ) => {
          const transformedSources = getVolumetricTransformedSources(
            displayDimensionRenderInfo,
            transform,
            (_options) => [[this.source]],
            attachment.messages,
            this,
          ) as TransformedChunkedGraphSource[][];
          attachment.view.flushBackendProjectionParameters();
          this.sharedObject.rpc!.invoke(
            CHUNKED_GRAPH_RENDER_LAYER_UPDATE_SOURCES_RPC_ID,
            {
              layer: this.sharedObject.rpcId,
              view: attachment.view.rpcId,
              displayDimensionRenderInfo,
              sources: serializeAllTransformedSources(transformedSources),
            },
          );
          context;
          return transformedSources[0][0];
        },
        this.displayState.transform,
        attachment.view.displayDimensionRenderInfo,
      ),
    );
  }

  isReady() {
    return true;
  }

  private showOrHideMessage(leafRequestsActive: boolean) {
    if (this.leafRequestsStatusMessage && leafRequestsActive) {
      this.leafRequestsStatusMessage.dispose();
      this.leafRequestsStatusMessage = undefined;
      StatusMessage.showTemporaryMessage(
        "Loading chunked graph segmentation...",
        3000,
      );
    } else if (!this.leafRequestsStatusMessage && !leafRequestsActive) {
      this.leafRequestsStatusMessage = StatusMessage.showMessage(
        "At this zoom level, chunked graph segmentation will not be loaded. Please zoom in if you wish to load it.",
      );
    }
  }
}

const CALCADA_MULTICUT_SEGMENTS_TOOL_ID = "calcadaMulticutSegments";
const CALCADA_MERGE_SEGMENTS_TOOL_ID = "calcadaMergeSegments";
const CALCADA_FIND_PATH_TOOL_ID = "calcadaFindPath";
const CALCADA_PIECE_SPLIT_TOOL_ID = "calcadaPieceSplit";
const CALCADA_ZETTA_TRACE_TOOL_ID = "calcadaZettaTrace";
const DEBUG_EDGE_COLOR_PROPERTY = "color";
const SPLIT_POINT_SCORE_PROPERTY = "score";
const SPLIT_POINT_FOCUS_PROPERTY = "focused";
// Pale for a weak candidate, deep red for a strong one; the piece ← / → are
// on is drawn a little larger.
// Blue, the trace seed's colour, apart from the score-coloured split points.
const SEGMENT_POINT_SHADER = `
void main() {
  setColor(vec4(${Array.from(TRACE_SEED_RGB.subarray(0, 3)).join(", ")}, 1.0));
  setPointMarkerSize(12.0);
  setPointMarkerBorderWidth(1.0);
  setPointMarkerBorderColor(vec4(0.0, 0.0, 0.0, 1.0));
}
`;
const SPLIT_POINT_SHADER = `
void main() {
  float score = clamp(prop_${SPLIT_POINT_SCORE_PROPERTY}(), 0.0, 1.0);
  bool focused = prop_${SPLIT_POINT_FOCUS_PROPERTY}() > 0u;
  setColor(vec4(${heatColorGlsl("score")}, 1.0));
  setPointMarkerSize(focused ? 13.0 : 9.0);
  setPointMarkerBorderWidth(1.0);
  setPointMarkerBorderColor(vec4(0.0, 0.0, 0.0, 1.0));
}
`;
const CALCADA_DEBUG_TOOL_ID = "calcadaDebug";
// Bound straight to a key in config/custom-keybinds.json, bypassing the tool
// slot so toggling the overlay never puts down the tool in hand.
const CALCADA_DEBUG_TOGGLE_ACTION = "calcada-toggle-debug-mode";

/**
 * A tool button that also shows the key `custom-keybinds.json` gives the tool.
 * That key activates the tool directly, so the button's own binding widget, which
 * only knows its Shift+key slot, cannot show it. Its hover hint moves to the
 * shared tooltip so the label does not carry a second, slower native one.
 *
 * A temporary bridge over the upstream widget, kept here rather than in
 * `makeToolButton` until these buttons move to the React layer tab. If the
 * label class changes upstream the button is returned as it is, without keys.
 */
function makeCalcadaToolButton(
  context: RefCounted,
  binder: Parameters<typeof makeToolButton>[1],
  options: Parameters<typeof makeToolButton>[2] & {
    keys: readonly string[];
  },
) {
  const { keys, ...buttonOptions } = options;
  const element = makeToolButton(context, binder, buttonOptions);
  const label = element.querySelector<HTMLElement>(
    ".neuroglancer-tool-button-label",
  );
  const chord = preferredChord(keys);
  if (label === null || chord === undefined) return element;
  label.removeAttribute("title");
  label.dataset.tooltip = options.title;
  const attributes = shortcutAttributes(keys);
  label.dataset.shortcut = attributes["data-shortcut"];
  label.setAttribute("aria-keyshortcuts", attributes["aria-keyshortcuts"]);
  label.append(" ", makeKeyChips(chord));
  return element;
}

class MulticutAnnotationLayerView extends AnnotationLayerView {
  declare private _annotationStates: MergedAnnotationStates;
  constructor(
    public layer: SegmentationUserLayer,
    public displayState: AnnotationDisplayState,
  ) {
    super(layer, displayState);
    const {
      graphConnection: { value: graphConnection },
    } = layer;
    if (graphConnection instanceof GraphConnection) {
      for (const state of graphConnection.annotationLayerStates) {
        this.annotationStates.add(state);
      }
    }
  }

  get annotationStates() {
    if (this._annotationStates === undefined) {
      this._annotationStates = this.registerDisposer(
        new MergedAnnotationStates(),
      );
    }
    return this._annotationStates;
  }
}

const addSelection = (
  source: AnnotationSource | MultiscaleAnnotationSource,
  selection: SegmentSelection,
  description?: string,
) => {
  const annotation: Point = {
    id: "",
    point: selection.position,
    type: AnnotationType.POINT,
    properties: [],
    relatedSegments: [BigUint64Array.of(selection.segmentId, selection.rootId)],
    description,
  };
  const ref = source.add(annotation);
  selection.annotationReference = ref;
};

const synchronizeAnnotationSource = (
  source: WatchableSet<SegmentSelection>,
  state: AnnotationLayerState,
) => {
  const annotationSource = state.source;
  annotationSource.childDeleted.add((annotationId) => {
    const selection = [...source].find(
      (selection) => selection.annotationReference?.id === annotationId,
    );
    if (selection) source.delete(selection);
  });

  source.changed.add((x, add) => {
    if (x === null) {
      for (const annotation of annotationSource) {
        annotationSource.delete(annotationSource.getReference(annotation.id));
      }
      return;
    }
    if (add) {
      addSelection(annotationSource, x);
    } else if (x.annotationReference) {
      annotationSource.delete(x.annotationReference);
    }
  });
  // load initial state
  for (const selection of source) {
    addSelection(annotationSource, selection);
  }
};

function getMousePositionInLayerCoordinates(
  unsnappedPosition: Float32Array,
  layer: SegmentationUserLayer,
): Float32Array | undefined {
  const loadedSubsource = getGraphLoadedSubsource(layer)!;
  const modelTransform = loadedSubsource.getRenderLayerTransform();
  const chunkTransform = makeValueOrError(() =>
    getChunkTransformParameters(valueOrThrow(modelTransform.value)),
  );
  if (chunkTransform.error !== undefined) return undefined;
  const chunkPosition = new Float32Array(
    chunkTransform.modelTransform.unpaddedRank,
  );
  if (
    !getChunkPositionFromCombinedGlobalLocalPositions(
      chunkPosition,
      unsnappedPosition,
      layer.localPosition.value,
      chunkTransform.layerRank,
      chunkTransform.combinedGlobalLocalToChunkTransform,
    )
  ) {
    return undefined;
  }
  return chunkPosition;
}

const getPoint = (
  layer: SegmentationUserLayer,
  mouseState: MouseSelectionState,
) => {
  if (mouseState.updateUnconditionally()) {
    return getMousePositionInLayerCoordinates(
      mouseState.unsnappedPosition,
      layer,
    );
  }
  return undefined;
};

function calcadaGraphUrl(layer: SegmentationUserLayer): string | undefined {
  const connection = layer.graphConnection.value;
  return connection instanceof GraphConnection
    ? connection.graph.info.app?.segmentationUrl
    : undefined;
}

/**
 * The layer a calcada tool acts on: the first one that is not hidden among the
 * layers over this table, or the tool's own layer when they are all hidden.
 *
 * A multi-branch setup is several layers over one segmentation, and hiding one
 * and showing another is how a proofreader switches branch. A tool frozen to
 * the layer it was activated on would go on editing the branch they just hid —
 * and it could not read a click either, since a hidden layer draws nothing and
 * therefore resolves no pick (LayerSelectedValues.update skips it outright).
 */
function activeCalcadaLayer(
  layer: SegmentationUserLayer,
  context: RefCounted,
): WatchableValueInterface<SegmentationUserLayer> {
  // Read per call rather than once: the tool can be activated before this
  // layer's datasource has finished loading, and a url captured then would
  // stay undefined for the life of the activation.
  const target = new WatchableValue(firstShownCalcadaLayer(layer));
  context.registerDisposer(
    layer.manager.rootLayers.layersChanged.add(() => {
      target.value = firstShownCalcadaLayer(layer);
    }),
  );
  return target;
}

function firstShownCalcadaLayer(
  layer: SegmentationUserLayer,
): SegmentationUserLayer {
  const segmentationLayers = layer.manager.rootLayers.managedLayers.flatMap(
    ({ visible, layer: other }) =>
      other instanceof SegmentationUserLayer ? [{ visible, layer: other }] : [],
  );
  return firstShownOverGraph(layer, segmentationLayers, calcadaGraphUrl);
}

/**
 * A graph key reaches every layer over the graph; only the one on screen
 * answers it, or the hidden ones would start a second mode beside it.
 */
function answersGraphKeys(layer: SegmentationUserLayer): boolean {
  return firstShownCalcadaLayer(layer) === layer;
}

/**
 * One target layer's slice of a tool activation. Everything a tool binds
 * through it is torn down when the tool moves to another layer, while the outer
 * activation — and the key the proofreader is holding — lives on.
 */
class ScopedToolActivation<T extends Tool> extends ToolActivation<T> {
  constructor(private outer: ToolActivation<T>) {
    super(outer.tool, outer.inputEventMapBinder);
  }

  override cancel() {
    this.outer.cancel();
  }
}

// Legacy value kept verbatim: this is the persisted tool id in saved NG
// states, and renaming it would break every state with a timestamp tool.
const CALCADA_TIME_JSON_KEY = "grapheneTime";

const timeControl = {
  label: "Time",
  title: TIMESTAMP_CONTROL_TITLE,
  toolJson: CALCADA_TIME_JSON_KEY,
  noImplicitLabel: true,
  ...timeLayerControl(),
};

registerLayerControl(SegmentationUserLayer, timeControl);

const CALCADA_LABELED_TIMESTAMP_JSON_KEY = "calcadaLabeledTimestamp";

const labeledTimestampControl = {
  label: "Label",
  title: LABELED_TIMESTAMP_CONTROL_TITLE,
  toolJson: CALCADA_LABELED_TIMESTAMP_JSON_KEY,
  ...labeledTimestampLayerControl(),
};

registerLayerControl(SegmentationUserLayer, labeledTimestampControl);

function branchLayerControl(): LayerControlFactory<SegmentationUserLayer> {
  return {
    makeControl: (layer, context) => {
      const segmentationGroupState =
        layer.displayState.segmentationGroupState.value;
      const {
        graph: { value: graph },
      } = segmentationGroupState;
      const calcadaGraph =
        graph instanceof CalcadaGraphSource ? graph : undefined;
      const branchId =
        calcadaGraph?.branchId ?? new TrackableValue<number>(0, (x) => x);

      const controlElement = document.createElement("div");
      controlElement.classList.add("neuroglancer-calcada-branch-control");

      context.registerDisposer(
        mountComponent(controlElement, CalcadaBranchPicker, {
          graph: calcadaGraph,
          branchId,
          timestamp: segmentationGroupState.timestamp,
        }),
      );

      return { controlElement, control: controlElement };
    },
    activateTool: (_activation) => {},
  };
}

const branchControl = {
  label: "Branch",
  title: BRANCH_PICKER_TITLE,
  toolJson: CALCADA_BRANCH_JSON_KEY,
  noImplicitLabel: true,
  ...branchLayerControl(),
};

registerLayerControl(SegmentationUserLayer, branchControl);

// Shared between the Time date-picker and the Label dropdown: widgets write
// the value they WANT into intermediateTimestamp; the guard below either
// commits it to segmentsState.timestamp (after confirming the segment clear)
// or snaps it back when the timestamp is locked.
export function makeGuardedTimestampState(
  layer: SegmentationUserLayer,
  context: RefCounted,
) {
  const segmentationGroupState =
    layer.displayState.segmentationGroupState.value;
  const {
    graph: { value: graph },
  } = segmentationGroupState;
  const timestamp =
    graph instanceof CalcadaGraphSource
      ? segmentationGroupState.timestamp
      : new WatchableValue<number | undefined>(undefined);
  const timestampOwner =
    graph instanceof CalcadaGraphSource
      ? segmentationGroupState.timestampOwner
      : new WatchableSet<string>();
  const intermediateTimestamp = new WatchableValue<number | undefined>(
    timestamp.value,
  );
  intermediateTimestamp.changed.add(() => {
    if (intermediateTimestamp.value === timestamp.value) {
      return;
    }
    // resetting timestamp back to unset
    if (
      intermediateTimestamp.value === undefined &&
      segmentationGroupState.canSetTimestamp(layer.managedLayer.name)
    ) {
      timestamp.value = intermediateTimestamp.value;
      timestampOwner.delete(layer.managedLayer.name);
      return;
    }
    if (graph instanceof CalcadaGraphSource) {
      const selfLock = segmentationGroupState.timestampOwner.has(
        layer.managedLayer.name,
      );
      const canSetTimestamp = segmentationGroupState.canSetTimestamp(
        layer.managedLayer.name,
      );
      // if we have a lock while the timestamp is unset, it is a tool-based lock (this check can be improved)
      if (canSetTimestamp && (!selfLock || timestamp.value !== undefined)) {
        // The graph connection clears them all along with the change.
        const count = listedSegmentCount(segmentationGroupState);
        if (
          count === 0 ||
          confirm(`Changing calcada time will clear ${count} segment(s).`)
        ) {
          timestamp.value = intermediateTimestamp.value;
          // is this where it is done
          timestampOwner.add(layer.managedLayer.name);
          return;
        }
      }
      intermediateTimestamp.value = timestamp.value;
      StatusMessage.showTemporaryMessage("Timestamp is locked.");
    }
  });
  context.registerDisposer(
    timestamp.changed.add(() => {
      if (timestamp.value !== intermediateTimestamp.value) {
        intermediateTimestamp.value = timestamp.value;
      }
    }),
  );
  return { graph, timestamp, intermediateTimestamp };
}

function timeLayerControl(): LayerControlFactory<SegmentationUserLayer> {
  return {
    makeControl: (layer, context) => {
      const { graph, intermediateTimestamp } = makeGuardedTimestampState(
        layer,
        context,
      );
      const timestampLimit =
        graph instanceof CalcadaGraphSource
          ? graph.timestampLimit
          : new WatchableValue<number>(0);

      const controlElement = document.createElement("div");
      controlElement.classList.add("neuroglancer-time-control");
      context.registerDisposer(
        mountComponent(controlElement, CalcadaTimestampPicker, {
          intermediateTimestamp,
          timestampLimit,
        }),
      );
      return { controlElement, control: controlElement };
    },
    activateTool: (_activation) => {},
  };
}

function labeledTimestampLayerControl(): LayerControlFactory<SegmentationUserLayer> {
  return {
    makeControl: (layer, context) => {
      const { graph, intermediateTimestamp } = makeGuardedTimestampState(
        layer,
        context,
      );

      const calcadaGraph =
        graph instanceof CalcadaGraphSource ? graph : undefined;

      const controlElement = document.createElement("div");
      controlElement.classList.add(
        "neuroglancer-calcada-labeled-timestamp-control",
      );

      context.registerDisposer(
        mountComponent(controlElement, CalcadaLabeledTimestampPicker, {
          graph: calcadaGraph,
          intermediateTimestamp,
        }),
      );

      return { controlElement, control: controlElement };
    },
    activateTool: (_activation) => {},
  };
}

const checkSegmentationOld = (
  timestamp: WatchableValue<number | undefined>,
  activation: ToolActivation,
) => {
  if (timestamp.value !== undefined) {
    StatusMessage.showTemporaryMessage(
      "Editing can not be performed with a segmentation at an older state.",
    );
    activation.cancel();
    return true;
  }
  return false;
};

const MULTICUT_SEGMENTS_INPUT_EVENT_MAP = EventActionMap.fromObject({
  "at:shift?+control+mousedown0": { action: "set-anchor" },
  "at:shift?+keyg": { action: "swap-group" },
  "at:shift?+enter": { action: "submit" },
  "at:control+keyz": { action: "undo" },
});

class MulticutSegmentsTool extends LayerTool<SegmentationUserLayer> {
  toJSON() {
    return CALCADA_MULTICUT_SEGMENTS_TOOL_ID;
  }

  activate(activation: ToolActivation<this>) {
    const { layer } = this;
    const {
      graphConnection: { value: graphConnection },
    } = layer;
    if (!graphConnection || !(graphConnection instanceof GraphConnection))
      return;
    const {
      state: { multicutState },
      segmentsState,
    } = graphConnection;
    if (multicutState === undefined) return;
    if (checkSegmentationOld(segmentsState.timestamp, activation)) {
      return;
    }

    // When focus segment is set, enter split mode to show pieces.
    // Watch for focusSegment changes to trigger split mode.
    const splitModeDisposer = multicutState.focusSegment.changed.add(() => {
      const focus = multicutState.focusSegment.value;
      if (focus !== undefined) {
        graphConnection.enterSplitMode(focus);
      }
    });
    // If focus segment already set (e.g. restored from state), enter immediately
    if (multicutState.focusSegment.value !== undefined) {
      graphConnection.enterSplitMode(multicutState.focusSegment.value);
    }
    activation.registerDisposer(() => {
      splitModeDisposer();
      graphConnection.exitSplitMode();
    });

    const { body, header } =
      makeToolActivationStatusMessageWithHeader(activation);
    header.textContent = "Multicut segments";
    body.classList.add("calcada-tool-status", "calcada-multicut");
    body.appendChild(
      makeIcon({
        text: "Swap",
        title: "Swap group",
        onClick: () => {
          multicutState.swapGroup();
        },
      }),
    );
    body.appendChild(
      makeIcon({
        text: "Clear",
        title: "Clear multicut",
        onClick: () => {
          multicutState.reset();
        },
      }),
    );
    const submitAction = async () => {
      submitIcon.classList.toggle("disabled", true);
      const loadedSubsource = getGraphLoadedSubsource(this.layer)!;
      const annotationToNanometers =
        loadedSubsource.loadedDataSource.transform.inputSpace.value.scales.map(
          (x) => x / 1e-9,
        );
      graphConnection.submitMulticut(annotationToNanometers).then((success) => {
        submitIcon.classList.toggle("disabled", false);
        if (success) {
          activation.cancel();
        }
      });
    };
    const submitIcon = makeIcon({
      text: "Submit",
      title: "Submit multicut",
      onClick: () => {
        submitAction();
      },
    });
    body.appendChild(submitIcon);
    const activeGroupIndicator = document.createElement("div");
    activeGroupIndicator.className = "activeGroupIndicator";
    activeGroupIndicator.innerHTML = "Active Group: ";
    body.appendChild(activeGroupIndicator);

    const { displayState } = this.layer;
    // Ensure we use the same segmentationGroupState while activated.
    const segmentationGroupState = displayState.segmentationGroupState.value;
    const priorBaseSegmentHighlighting =
      displayState.baseSegmentHighlighting.value;
    const priorHighlightColor = displayState.highlightColor.value;
    const priorHideSegmentZero = displayState.hideSegmentZero.value;

    activation.bindInputEventMap(MULTICUT_SEGMENTS_INPUT_EVENT_MAP);
    activation.bindAction("undo", (event) => {
      event.stopPropagation();
      void graphConnection.undo();
    });
    activation.registerDisposer(() => {
      resetMulticutDisplay();
      displayState.baseSegmentHighlighting.value = priorBaseSegmentHighlighting;
      displayState.highlightColor.value = priorHighlightColor;
      displayState.hideSegmentZero.value = priorHideSegmentZero;
    });
    const resetMulticutDisplay = () => {
      resetTemporaryVisibleSegmentsState(segmentationGroupState);
      displayState.useTempSegmentStatedColors2d.value = false;
      displayState.tempSegmentStatedColors2d.value.clear(); // TODO, should only clear those that are in temp sets
      displayState.tempSegmentDefaultColor2d.value = undefined;
      displayState.highlightColor.value = undefined;
    };
    const updateMulticutDisplay = () => {
      resetMulticutDisplay();
      activeGroupIndicator.classList.toggle(
        "blueGroup",
        multicutState.blueGroup.value,
      );
      const focusSegment = multicutState.focusSegment.value;
      if (focusSegment === undefined) return;
      displayState.baseSegmentHighlighting.value = true;
      displayState.highlightColor.value = multicutState.blueGroup.value
        ? BLUE_COLOR_HIGHTLIGHT
        : RED_COLOR_HIGHLIGHT;
      displayState.hideSegmentZero.value = false;
      segmentsState.useTemporaryVisibleSegments.value = true;
      segmentsState.useTemporarySegmentEquivalences.value = true;
      // add focus segment and red/blue segments
      segmentsState.temporaryVisibleSegments.add(focusSegment);
      for (const segment of multicutState.segments) {
        segmentsState.temporaryVisibleSegments.add(segment);
      }
      // all other segments are added to the focus segment equivalences
      for (const equivalence of segmentsState.segmentEquivalences.setElements(
        focusSegment,
      )) {
        if (!segmentsState.temporaryVisibleSegments.has(equivalence)) {
          segmentsState.temporarySegmentEquivalences.link(
            focusSegment,
            equivalence,
          );
        }
      }
      // set colors
      displayState.tempSegmentDefaultColor2d.value = MULTICUT_OFF_COLOR;
      displayState.tempSegmentStatedColors2d.value.set(
        focusSegment,
        TRANSPARENT_COLOR_PACKED,
      );
      for (const segment of multicutState.redSegments) {
        displayState.tempSegmentStatedColors2d.value.set(
          segment,
          RED_COLOR_SEGMENT_PACKED,
        );
      }
      for (const segment of multicutState.blueSegments) {
        displayState.tempSegmentStatedColors2d.value.set(
          segment,
          BLUE_COLOR_SEGMENT_PACKED,
        );
      }

      displayState.useTempSegmentStatedColors2d.value = true;
    };
    updateMulticutDisplay();
    activation.registerDisposer(
      multicutState.changed.add(updateMulticutDisplay),
    );
    activation.registerDisposer(
      segmentationGroupState.segmentEquivalences.changed.add(
        debounce(() => updateMulticutDisplay(), 0),
      ),
    );
    activation.bindAction("swap-group", (event) => {
      event.stopPropagation();
      multicutState.swapGroup();
    });
    activation.bindAction("set-anchor", (event) => {
      event.stopPropagation();
      const currentSegmentSelection = maybeGetSelection(
        this,
        segmentationGroupState.visibleSegments,
      );
      if (!currentSegmentSelection) return;
      const { rootId, segmentId } = currentSegmentSelection;
      const { focusSegment, segments } = multicutState;
      if (focusSegment.value === undefined) {
        focusSegment.value = rootId;
      }
      if (focusSegment.value !== rootId) {
        StatusMessage.showTemporaryMessage(
          `The selected piece has root segment ${rootId}, but the pieces already selected have root ${focusSegment.value}`,
          12000,
        );
        return;
      }
      const isRoot = rootId === segmentId;
      if (!isRoot) {
        for (const segment of segments) {
          if (segment === segmentId) {
            StatusMessage.showTemporaryMessage(
              `Piece ${segmentId} has already been selected`,
              7000,
            );
            return;
          }
        }
      }
      multicutState.activeGroup.add(currentSegmentSelection);
    });
    activation.bindAction("submit", (event) => {
      event.stopPropagation();
      submitAction();
    });
  }

  get description() {
    return "multicut";
  }
}

// Takes the two things it actually reads rather than a tool, so a mode that has
// no tool activation can ask the same question. LayerTool satisfies this shape
// structurally, so its call sites are unchanged.
/**
 * The Zetta Trace panel, shown in the Graph tab while the mode is on.
 *
 * It lives in the tab rather than in a tool-activation status bubble because
 * the mode outlives any tool: a proofreader who picks up the cut tool to clean
 * up a candidate must still see which candidate they are on, and still be able
 * to answer it.
 */
const maybeGetSelection = (
  source: { layer: SegmentationUserLayer; mouseState: MouseSelectionState },
  visibleSegments: Uint64Set,
): SegmentSelection | undefined => {
  const { layer, mouseState } = source;
  const {
    segmentSelectionState: { value, baseValue },
  } = layer.displayState;
  if (!baseValue || !value) return;
  if (!visibleSegments.has(value)) {
    StatusMessage.showTemporaryMessage(
      "The selected piece is of an unselected segment",
      7000,
    );
    return;
  }
  const point = getPoint(layer, mouseState);
  if (point === undefined) return;
  return {
    rootId: value,
    segmentId: baseValue,
    position: point,
  };
};

interface MergeSubmission {
  id: string;
  locked: boolean;
  error?: string;
  status?: string;
  sink: SegmentSelection;
  source?: SegmentSelection;
  mergedRoot?: bigint;
}

export class MergeSegmentsPlaceLineTool extends PlaceLineTool {
  getBaseSegment = true;
  constructor(
    layer: SegmentationUserLayer,
    private annotationState: AnnotationLayerState,
  ) {
    super(layer, {});
    const { inProgressAnnotation } = this;
    const { displayState } = annotationState;
    if (!displayState) return; // TODO, this happens when reloading the page when a toggle tool is up
    const { disablePicking } = displayState;
    this.registerDisposer(
      inProgressAnnotation.changed.add(() => {
        disablePicking.value = inProgressAnnotation.value !== undefined;
      }),
    );
  }
  get annotationLayer() {
    return this.annotationState;
  }
  get description() {
    return "merge line";
  }
  toJSON() {
    return ANNOTATE_MERGE_LINE_TOOL_ID;
  }
}

function lineToSubmission(line: Line, pending: boolean): MergeSubmission {
  const relatedSegments = line.relatedSegments![0];
  const res: MergeSubmission = {
    id: line.id,
    locked: false,
    sink: {
      position: line.pointA.slice(),
      rootId: relatedSegments[0],
      segmentId: relatedSegments[1],
    },
  };
  if (!pending) {
    res.source = {
      position: line.pointB.slice(),
      rootId: relatedSegments[2],
      segmentId: relatedSegments[3],
    };
  }
  return res;
}

function mergeToLine(submission: MergeSubmission): Line {
  const { sink, source } = submission;
  const res: Line = {
    id: submission.id,
    type: AnnotationType.LINE,
    pointA: sink.position.slice(),
    pointB: source!.position.slice(),
    relatedSegments: [
      BigUint64Array.of(
        sink.rootId,
        sink.segmentId,
        source!.rootId,
        source!.segmentId,
      ),
    ],
    properties: [],
  };
  return res;
}

const MAX_MERGE_COUNT = 20;

const MERGE_SEGMENTS_INPUT_EVENT_MAP = EventActionMap.fromObject({
  "at:shift?+enter": { action: "submit" },
  "at:control+keyz": { action: "undo" },
});

class MergeSegmentsTool extends LayerTool<SegmentationUserLayer> {
  /**
   * Follows the calcada layer that is on screen, the way the cut tool does.
   *
   * The merge line is an annotation tool, and the viewer routes a click to
   * `selectedLayer.tool` (viewer.ts, the "annotate" action). Installing it on
   * the layer the tool happened to be activated from meant that a proofreader
   * who switched branch — by hiding one layer over the graph and showing
   * another — got "The selected layer does not have an active annotation tool"
   * on every click, with the tool visibly active.
   */
  activate(activation: ToolActivation<this>) {
    activation.registerDisposer(
      registerNestedSync(
        (context, layer) => {
          this.activateFor(
            context.registerDisposer(new ScopedToolActivation(activation)),
            layer,
          );
        },
        activeCalcadaLayer(this.layer, activation),
      ),
    );
  }

  private activateFor(
    activation: ToolActivation<this>,
    layer: SegmentationUserLayer,
  ) {
    const {
      graphConnection: { value: graphConnection },
      tool,
    } = layer;
    if (!graphConnection || !(graphConnection instanceof GraphConnection)) {
      // Return rather than cancel: this activation is scoped to one layer and
      // its cancel() reaches the outer one, which would drop the tool entirely
      // instead of waiting for a layer whose datasource is still loading. The
      // cut tool handles the same case the same way.
      return;
    }
    const {
      state: { mergeState },
      segmentsState: { timestamp },
      mergeAnnotationState,
    } = graphConnection;
    if (checkSegmentationOld(timestamp, activation)) {
      return;
    }
    const { merges, autoSubmit } = mergeState;
    const lineTool = new MergeSegmentsPlaceLineTool(
      layer,
      mergeAnnotationState,
    );
    tool.value = lineTool;
    activation.registerDisposer(() => {
      tool.value = undefined;
    });
    const { body, header } =
      makeToolActivationStatusMessageWithHeader(activation);
    header.textContent = "Merge segments";
    body.classList.add("calcada-tool-status", "calcada-merge-segments");
    activation.bindInputEventMap(MERGE_SEGMENTS_INPUT_EVENT_MAP);
    activation.bindAction("undo", (event) => {
      event.stopPropagation();
      void graphConnection.undo();
    });
    const submitAction = async () => {
      if (merges.value.filter((x) => x.locked).length) return;
      submitIcon.classList.toggle("disabled", true);
      await graphConnection.bulkMerge(merges.value);
      submitIcon.classList.toggle("disabled", false);
    };
    const submitIcon = makeIcon({
      text: "Submit",
      title: "Submit merge",
      onClick: async () => {
        submitAction();
      },
    });
    body.appendChild(submitIcon);
    activation.bindAction("submit", async (event) => {
      event.stopPropagation();
      submitAction();
    });
    body.appendChild(
      makeIcon({
        text: "Clear",
        title: "Clear pending merges",
        onClick: () => {
          lineTool.deactivate();
          for (const merge of merges.value) {
            if (!merge.locked) {
              graphConnection.deleteMergeSubmission(merge);
            }
          }
        },
      }),
    );
    const checkbox = activation.registerDisposer(
      new TrackableBooleanCheckbox(autoSubmit),
    );
    const label = document.createElement("label");
    label.appendChild(document.createTextNode("auto-submit"));
    label.title = "auto-submit merges";
    label.appendChild(checkbox.element);
    body.appendChild(label);
    const points = document.createElement("div");
    points.classList.add("calcada-merge-segments-merges");
    body.appendChild(points);

    const segmentWidgetFactory = SegmentWidgetFactory.make(
      layer.displayState,
      /*includeUnmapped=*/ true,
    );
    const makeWidget = (id: Uint64MapEntry) => {
      const row = segmentWidgetFactory.getWithNormalizedId(id);
      row.classList.add("neuroglancer-segment-list-entry-double-line");
      return row;
    };

    const createPointElement = (id: bigint) => {
      const containerEl = document.createElement("div");
      containerEl.classList.add("calcada-merge-segments-point");
      const widget = makeWidget(augmentSegmentId(layer.displayState, id));
      containerEl.appendChild(widget);
      return containerEl;
    };

    const createSubmissionElement = (submission: MergeSubmission) => {
      const containerEl = document.createElement("div");
      containerEl.classList.add("calcada-merge-segments-submission");
      containerEl.appendChild(createPointElement(submission.sink.rootId));
      if (submission.source) {
        containerEl.appendChild(document.createElement("div")).textContent =
          "ꕹ";
        containerEl.appendChild(createPointElement(submission.source.rootId));
      }
      if (!submission.locked) {
        containerEl.appendChild(
          makeDeleteButton({
            title: "Delete merge",
            onClick: (event) => {
              event.stopPropagation();
              event.preventDefault();
              graphConnection.deleteMergeSubmission(submission);
            },
          }),
        );
      }
      if (submission.status) {
        const statusEl = document.createElement("div");
        statusEl.classList.add("calcada-merge-segments-submission-status");
        statusEl.textContent = submission.status;
        containerEl.appendChild(statusEl);
      }
      return containerEl;
    };

    const updateUI = () => {
      while (points.firstChild) {
        points.removeChild(points.firstChild);
      }
      for (const submission of merges.value) {
        points.appendChild(createSubmissionElement(submission));
      }
    };
    activation.registerDisposer(merges.changed.add(updateUI));
    updateUI();
  }

  toJSON() {
    return CALCADA_MERGE_SEGMENTS_TOOL_ID;
  }

  get description() {
    return "merge segments";
  }
}

const FIND_PATH_INPUT_EVENT_MAP = EventActionMap.fromObject({
  "at:shift?+enter": { action: "submit" },
  "at:shift?+control+mousedown0": { action: "add-point" },
});

class FindPathTool extends LayerTool<SegmentationUserLayer> {
  activate(activation: ToolActivation<this>) {
    const { layer } = this;
    const {
      graphConnection: { value: graphConnection },
    } = layer;
    if (!graphConnection || !(graphConnection instanceof GraphConnection))
      return;
    const {
      state: { findPathState },
      findPathAnnotationState,
    } = graphConnection;
    const { source, target, precisionMode } = findPathState;
    // Ensure we use the same segmentationGroupState while activated.
    const segmentationGroupState =
      this.layer.displayState.segmentationGroupState.value;
    if (checkSegmentationOld(segmentationGroupState.timestamp, activation)) {
      return;
    }
    const { body, header } =
      makeToolActivationStatusMessageWithHeader(activation);
    header.textContent = "Find Path";
    body.classList.add("calcada-tool-status", "calcada-find-path");
    const submitAction = () => {
      findPathState.triggerPathUpdate.dispatch();
    };
    body.appendChild(
      makeIcon({
        text: "Submit",
        title: "Submit Find Path",
        onClick: () => {
          submitAction();
        },
      }),
    );
    body.appendChild(
      makeIcon({
        text: "Clear",
        title: "Clear Find Path",
        onClick: () => {
          findPathState.source.reset();
          findPathState.target.reset();
          findPathState.centroids.reset();
        },
      }),
    );
    const checkbox = activation.registerDisposer(
      new TrackableBooleanCheckbox(precisionMode),
    );
    const label = document.createElement("label");
    const labelText = document.createElement("span");
    labelText.textContent = "Precision mode: ";
    label.appendChild(labelText);
    label.title =
      "Precision mode returns a more accurate path, but takes longer.";
    label.appendChild(checkbox.element);
    body.appendChild(label);
    const annotationElements = document.createElement("div");
    annotationElements.classList.add("find-path-annotations");
    body.appendChild(annotationElements);
    const bindings = getDefaultAnnotationListBindings();
    this.registerDisposer(new MouseEventBinder(annotationElements, bindings));
    const updateAnnotationElements = () => {
      removeChildren(annotationElements);
      const maxColumnWidths = [0, 0, 0];
      const globalDimensionIndices = [0, 1, 2];
      const localDimensionIndices: number[] = [];
      const template =
        "[symbol] 2ch [dim] var(--neuroglancer-column-0-width) [dim] var(--neuroglancer-column-1-width) [dim] var(--neuroglancer-column-2-width) [delete] min-content";
      const endpoints = [source, target];
      const endpointAnnotations = endpoints
        .map((x) => x.value?.annotationReference?.value)
        .filter((x) => x) as Annotation[];
      for (const annotation of endpointAnnotations) {
        const [element, elementColumnWidths] = makeAnnotationListElement(
          this.layer,
          annotation,
          findPathAnnotationState,
          template,
          globalDimensionIndices,
          localDimensionIndices,
        );
        for (const [column, width] of elementColumnWidths.entries()) {
          maxColumnWidths[column] = width;
        }
        annotationElements.appendChild(element);
      }
      for (const [column, width] of maxColumnWidths.entries()) {
        annotationElements.style.setProperty(
          `--neuroglancer-column-${column}-width`,
          `${width + 2}ch`,
        );
      }
    };
    findPathState.changed.add(updateAnnotationElements);
    updateAnnotationElements();
    activation.bindInputEventMap(FIND_PATH_INPUT_EVENT_MAP);
    activation.bindAction("submit", (event) => {
      event.stopPropagation();
      submitAction();
    });
    activation.bindAction("add-point", (event) => {
      event.stopPropagation();
      (async () => {
        if (!source.value) {
          // first selection
          const selection = maybeGetSelection(
            this,
            segmentationGroupState.visibleSegments,
          );
          if (selection) {
            source.value = selection;
          }
        } else if (!target.value) {
          const selection = maybeGetSelection(
            this,
            segmentationGroupState.visibleSegments,
          );
          if (selection) {
            target.value = selection;
          }
        }
      })();
    });
  }

  toJSON() {
    return CALCADA_FIND_PATH_TOOL_ID;
  }

  get description() {
    return "find path";
  }
}

const PIECE_SPLIT_INPUT_EVENT_MAP = EventActionMap.fromObject({
  "at:shift?+control+mousedown0": { action: "place-point" },
  "at:dblclick0": { action: "toggle-piece-mesh" },
  "at:shift?+keyg": { action: "swap-group" },
  "at:shift?+enter": { action: "apply" },
  "at:control+keyz": { action: "undo" },
});

// wrapCalcadaError turns an HttpError from a Calcada endpoint into a regular
// Error whose message is the server's `error` field (or `message`, or the raw
// body). Calcada's error envelope is `{"code":"X","error":"...","message":""}`,
// which `parseCalcadaError` mis-handles because it only reads `.message`.
async function wrapCalcadaError(e: unknown): Promise<Error> {
  if (!(e instanceof HttpError)) {
    return e instanceof Error ? e : new Error(String(e));
  }
  const resp = e.response;
  if (!resp) return e;
  try {
    if ((resp.headers.get("content-type") || "").includes("application/json")) {
      const j = await resp.json();
      const msg = j?.error || j?.message || JSON.stringify(j);
      return new Error(msg);
    }
    const text = await resp.text();
    return new Error(text || `HTTP ${resp.status}`);
  } catch {
    return new Error(`HTTP ${resp.status}`);
  }
}

// Convert a layer-space point (the form returned by getPoint) into integer
// voxel coordinates using the graph's resolution. Both arrays are expected
// to be in the conventional (x, y, z) order. The conversion truncates toward
// zero — matching the integer-division semantics the merge handler documents.
// voxelToLayerPoint is the inverse of layerPointToVoxel: the server answers in
// voxels and the annotation layer draws in layer space.
function voxelToLayerPoint(
  voxel: VoxelPoint,
  annotationToNanometers: Float64Array,
  graphResolution: [number, number, number],
): [number, number, number] {
  return [
    (voxel[0] * graphResolution[0]) / annotationToNanometers[0],
    (voxel[1] * graphResolution[1]) / annotationToNanometers[1],
    (voxel[2] * graphResolution[2]) / annotationToNanometers[2],
  ];
}

function layerPointToVoxel(
  layerPoint: Float32Array,
  annotationToNanometers: Float64Array,
  graphResolution: [number, number, number],
): VoxelPoint {
  return [
    Math.floor(
      (layerPoint[0] * annotationToNanometers[0]) / graphResolution[0],
    ),
    Math.floor(
      (layerPoint[1] * annotationToNanometers[1]) / graphResolution[1],
    ),
    Math.floor(
      (layerPoint[2] * annotationToNanometers[2]) / graphResolution[2],
    ),
  ];
}

class PieceSplitTool extends LayerTool<SegmentationUserLayer> {
  toJSON() {
    return CALCADA_PIECE_SPLIT_TOOL_ID;
  }

  get description() {
    return "cut";
  }

  activate(activation: ToolActivation<this>) {
    // Rebuilt whenever the tool moves to another layer, so switching branch by
    // hiding one layer and showing another does not need the tool restarted.
    // The cut in progress belongs to the layer it was placed on, so it goes
    // with the old layer rather than following to the new one.
    activation.registerDisposer(
      registerNestedSync(
        (context, layer) => {
          this.activateFor(
            context.registerDisposer(new ScopedToolActivation(activation)),
            layer,
          );
        },
        activeCalcadaLayer(this.layer, activation),
      ),
    );
  }

  private activateFor(
    activation: ToolActivation<this>,
    layer: SegmentationUserLayer,
  ) {
    const {
      graphConnection: { value: graphConnection },
    } = layer;
    if (!graphConnection || !(graphConnection instanceof GraphConnection)) {
      return;
    }
    const segmentationGroupState =
      layer.displayState.segmentationGroupState.value;
    if (checkSegmentationOld(segmentationGroupState.timestamp, activation)) {
      return;
    }
    const {
      state: { pieceSplitState },
    } = graphConnection;
    pieceSplitState.active.value = true;
    activation.registerDisposer(() => {
      pieceSplitState.active.value = false;
    });

    const { body, header } =
      makeToolActivationStatusMessageWithHeader(activation);
    header.textContent = `Cut tool — ${layer.managedLayer.name}`;
    body.classList.add("calcada-tool-status", "calcada-piece-split");

    // Dim the segmentation overlay (same mechanism as MulticutSegmentsTool) so
    // the bright point annotations stand out. The focus piece's root keeps
    // its outline visible via TRANSPARENT_COLOR_PACKED; every other segment
    // gets MULTICUT_OFF_COLOR.
    const { displayState } = layer;
    // Captured when the tool first overrides it rather than on activation.
    // Debug mode owns the display state while it is on, so a snapshot taken
    // under it restores the piece view once BOTH are closed — and debug then
    // saves that as its own prior, so entering and leaving it again keeps it.
    let priorHideSegmentZero: boolean | undefined;
    // The tool renders the segment the way the rest of the app does: as one
    // segment. Breaking it into its pieces — hover highlighting a single piece in
    // 2D, and tinting each mesh fragment separately in 3D — is a debugging view,
    // so it is turned on only by the debug mode (see CalcadaDebugSession).

    // Result of a stepped split's first half, held until the second runs. Cleared
    // whenever the points change, since it names sub-pieces derived from them.
    // The debug overlay is its own mode now (CalcadaDebugSession). A split
    // rewrites the very piece ids it is drawing, so tell it to re-read rather
    // than leaving stale ids on screen.
    const refreshDebugOverlay = () => {
      const debugState = graphConnection.state.calcadaDebugState;
      if (debugState.active.value) debugState.graphEdited.dispatch();
    };

    // The focused segment is DERIVED from the placed points rather than stored:
    // it is the current root of the first point's piece. Storing it would let it
    // drift — any edit that re-roots the segment (a merge or split by anyone, or
    // an undo) leaves a saved id pointing at a superseded root, and the display
    // below would then show an empty segment. Deriving it means the focus follows
    // the segment automatically.
    //
    // Returns undefined when there are no points, or when the piece's
    // equivalences are not loaded yet (get() maps a piece to itself then, and a
    // piece id is never a root id) — callers must not hijack the display in that
    // case, or the segment would vanish while the mapping is still in flight.
    const currentFocusRoot = (): bigint | undefined => {
      const first =
        pieceSplitState.bluePoints.value[0] ??
        pieceSplitState.redPoints.value[0];
      if (first === undefined) return undefined;
      const root = segmentationGroupState.segmentEquivalences.get(
        first.pieceId,
      );
      return root === first.pieceId ? undefined : root;
    };

    // Debug mode and split error detection paint the same temporary state.
    // Resetting it here would silently undo either overlay the moment any
    // split point changed, leaving every piece in its own hash colour.
    const pieceViewOwnedElsewhere = () =>
      graphConnection.state.calcadaDebugState.active.value ||
      graphConnection.state.overviewState.active.value;
    const resetPieceSplitDisplay = () => {
      if (pieceViewOwnedElsewhere()) return;
      resetTemporaryVisibleSegmentsState(segmentationGroupState);
      displayState.useTempSegmentStatedColors2d.value = false;
      displayState.tempSegmentStatedColors2d.value.clear();
      displayState.tempSegmentDefaultColor2d.value = undefined;
    };
    // Putting the tool down must put the temporary segment state back. Leaving
    // useTemporarySegmentEquivalences on with an empty map un-merges the
    // segment: every piece then renders as its own object in its own colour,
    // with the cut tool closed and nothing on screen to explain it.
    activation.registerDisposer(() => resetPieceSplitDisplay());

    const updatePieceSplitDisplay = () => {
      if (pieceViewOwnedElsewhere()) return;
      resetPieceSplitDisplay();
      if (priorHideSegmentZero === undefined) {
        priorHideSegmentZero = displayState.hideSegmentZero.value;
      }
      displayState.hideSegmentZero.value = false;

      // Points kept after a split are a record of it; previewing them would pin
      // the display to the half the first point landed in.
      const focus = pointsOutliveSplit ? undefined : currentFocusRoot();
      if (focus === undefined) {
        displayState.useTempSegmentStatedColors2d.value = false;
        return;
      }
      // Colour each piece by the points placed on it. Mirrors the per-piece
      // recolouring MulticutSegmentsTool does, but driven by placed points and
      // allowing multiple points (both colours) inside one piece.
      const pieceColor = new Map<bigint, "blue" | "red" | "both">();
      const notePiece = (pieceId: bigint, color: "blue" | "red") => {
        const cur = pieceColor.get(pieceId);
        if (cur === undefined) pieceColor.set(pieceId, color);
        else if (cur !== color) pieceColor.set(pieceId, "both");
      };
      for (const p of pieceSplitState.bluePoints.value) {
        notePiece(p.pieceId, "blue");
      }
      for (const p of pieceSplitState.redPoints.value) {
        notePiece(p.pieceId, "red");
      }

      // Tint each constraint piece so it reads at a glance: blue-only → blue,
      // red-only → red, BOTH colours → green ("this piece will be cut"). Green
      // keeps the split target clearly highlighted instead of looking deselected.
      // Uncoloured pieces stay merged into the focus root at the segment's normal
      // colour, so the rest of the segment never looks deselected while you place
      // points. We do NOT dim the rest of the view (no MULTICUT_OFF_COLOR).
      // While a trace is reviewing this very segment, the trace owns what is
      // visible (seed + candidate only), so the temporary set copies it rather
      // than putting the rest of the view back and fighting showOnly.
      const { zettaTraceState } = graphConnection.state;
      const traceOwnsFocus =
        zettaTraceState.active.value &&
        (focus === zettaTraceState.seedRoot.value ||
          focus === graphConnection.traceSession.current?.partnerRootId);
      // Hiding the focus is a deliberate look underneath it. Forcing it back on
      // screen here is what used to make a double-click report "Hid segment"
      // and change nothing.
      const focusHidden = !segmentationGroupState.visibleSegments.has(focus);
      if (!focusHidden) {
        segmentationGroupState.useTemporaryVisibleSegments.value = true;
        // A tint without alpha of its own draws only when its piece is visible,
        // and the trace's set names roots, not the pieces the tint splits off.
        if (traceOwnsFocus) {
          for (const id of segmentationGroupState.visibleSegments) {
            segmentationGroupState.temporaryVisibleSegments.add(id);
          }
        }
        segmentationGroupState.temporaryVisibleSegments.add(focus);
      }
      segmentationGroupState.useTemporarySegmentEquivalences.value = true;
      let anyTint = false;
      let anyLink = false;
      for (const piece of segmentationGroupState.segmentEquivalences.setElements(
        focus,
      )) {
        if (!focusHidden) {
          segmentationGroupState.temporaryVisibleSegments.add(piece);
        }
        const color = pieceColor.get(piece);
        if (color === "blue") {
          displayState.tempSegmentStatedColors2d.value.set(
            piece,
            BLUE_PIECE_COLOR_PACKED,
          );
          anyTint = true;
        } else if (color === "red") {
          displayState.tempSegmentStatedColors2d.value.set(
            piece,
            RED_PIECE_COLOR_PACKED,
          );
          anyTint = true;
        } else if (color === "both") {
          displayState.tempSegmentStatedColors2d.value.set(
            piece,
            SPLIT_TARGET_COLOR_PACKED,
          );
          anyTint = true;
        } else if (piece !== focus) {
          segmentationGroupState.temporarySegmentEquivalences.link(
            focus,
            piece,
          );
          anyLink = true;
        }
      }
      if (!anyTint && !anyLink) {
        // The focus names nothing live any more — a split superseded it, and
        // its pieces are gone. Temporary equivalences left on with nothing in
        // them un-merge the segment: every piece renders as its own object in
        // its own colour, with no tool open to explain it.
        resetPieceSplitDisplay();
        return;
      }
      displayState.useTempSegmentStatedColors2d.value = anyTint;
    };
    activation.registerDisposer(() => {
      resetPieceSplitDisplay();
      if (priorHideSegmentZero !== undefined) {
        displayState.hideSegmentZero.value = priorHideSegmentZero;
      }
    });
    // What step 2 wrote, which step 3 cuts. Client-side because each step is
    // its own committed edit: there is no session on the server to hold it.
    interface CarvedSides {
      sources: bigint[];
      sinks: bigint[];
      branchId: number;
      rootId?: bigint;
    }
    let carved: CarvedSides | undefined;
    let stepStage = 0;
    // Set by a finished split, cleared by Clear: says the points on screen are
    // a record of a split that ran, not a request for one still to come.
    let pointsOutliveSplit = false;
    // What each committed step replaced, so undoing its edit can put the panel
    // back. stepStage only ever moves forward by itself, which left undoing a
    // carve with Carve disabled and Cut enabled over pieces the undo destroyed.
    const stepHistory: SplitStepUndo<CarvedSides>[] = [];

    // A cut belongs to the segment its points were placed on. Deselecting that
    // segment says the proofreader has moved on, so the points go with it — on
    // entry, so reopening the tool after a deselect starts clean, and while
    // open. Hiding is not that: it takes the segment off screen to see what is
    // underneath, and the points on it still describe the cut being set up.
    // updatePieceSplitDisplay leaves a hidden focus alone, so hiding takes
    // effect while they stay.
    const dropPointsIfFocusGone = () => {
      // A carve that has run supersedes the very pieces the points name, so the
      // focus stops resolving. Dropping them then would throw away the split
      // between step 2 and step 3, which is exactly when it is needed.
      if (carved !== undefined) return;
      // Likewise once a split has finished: the segment it named is gone by
      // design, and the points are being kept to judge the result by.
      if (pointsOutliveSplit) return;
      const focus = currentFocusRoot();
      if (focus === undefined) return;
      if (segmentationGroupState.selectedSegments.has(focus)) return;
      pieceSplitState.reset();
    };
    dropPointsIfFocusGone();
    activation.registerDisposer(
      segmentationGroupState.selectedSegments.changed.add(
        dropPointsIfFocusGone,
      ),
    );

    activation.registerDisposer(
      pieceSplitState.changed.add(updatePieceSplitDisplay),
    );
    // Hiding or unhiding the focus decides whether the override may force it
    // back on screen, and nothing else re-runs the display for that — which is
    // how a double-click used to report "Hid segment" and change nothing. The
    // focus check keeps the recompute to sessions that have points placed.
    const updateDisplayForFocusVisibility = () => {
      if (currentFocusRoot() === undefined) return;
      updatePieceSplitDisplay();
    };
    activation.registerDisposer(
      segmentationGroupState.visibleSegments.changed.add(
        updateDisplayForFocusVisibility,
      ),
    );
    updatePieceSplitDisplay();

    // --- Layout ---
    const focusRow = document.createElement("div");
    focusRow.className = "piece-split-focus";
    body.appendChild(focusRow);

    const groupRow = document.createElement("div");
    groupRow.className = "piece-split-group-row";
    body.appendChild(groupRow);

    const pointsContainer = document.createElement("div");
    pointsContainer.className = "piece-split-points";
    body.appendChild(pointsContainer);

    const actions = document.createElement("div");
    actions.className = "piece-split-actions";
    body.appendChild(actions);

    const swapButton = makeIcon({
      text: "Swap",
      title: "Toggle blue/red (G)",
      onClick: () => pieceSplitState.swapGroup(),
    });
    // The one place points are removed. They outlive the split on purpose: the
    // proofreader compares the cut against the points that asked for it, and
    // that comparison is impossible if placing the cut also wipes them.
    const clearPoints = () => {
      pointsOutliveSplit = false;
      carved = undefined;
      stepStage = 0;
      stepHistory.length = 0;
      pieceSplitState.reset();
      stageStatus.textContent = "";
      renderStages();
    };
    const clearButton = makeIcon({
      text: "Clear",
      title: "Remove all points, placed and added, and reset the focus piece",
      onClick: clearPoints,
    });
    const applyButton = makeIcon({
      text: "Apply",
      title: "Run the split (Enter). Advanced mode steps it stage by stage.",
      onClick: () => void runFullSplit(),
    });
    const undoButton = makeIcon({
      text: "Undo",
      title: "Undo the last edit (Ctrl+Z)",
      onClick: () => void runUndo(),
    });
    actions.appendChild(swapButton);
    actions.appendChild(clearButton);
    actions.appendChild(applyButton);
    actions.appendChild(undoButton);
    const spinner = document.createElement("div");
    spinner.className = "piece-split-spinner";
    spinner.style.display = "none";
    actions.appendChild(spinner);

    const useImageCheckbox = document.createElement("input");
    useImageCheckbox.type = "checkbox";
    useImageCheckbox.checked = pieceSplitState.useImage.value;
    useImageCheckbox.addEventListener("change", () => {
      pieceSplitState.useImage.value = useImageCheckbox.checked;
    });
    const useImageLabel = document.createElement("label");
    useImageLabel.className = "piece-split-use-image";
    useImageLabel.title =
      "Price the cut from the EM image (dark membranes are cheap to cut). " +
      "Slower — reads the image volume. Off: the cut uses geometry only.";
    useImageLabel.appendChild(useImageCheckbox);
    useImageLabel.appendChild(document.createTextNode("Use image for cut"));
    body.appendChild(useImageLabel);

    // The image-pricing sliders: shown in advanced mode, usable only while the
    // cut reads the image.
    const makeCutPricingRow = (
      label: string,
      title: string,
      value: WatchableValue<number>,
      range: { min: number; max: number; step: number },
    ) => {
      const widget = activation.registerDisposer(new RangeWidget(value, range));
      const row = document.createElement("div");
      row.className = "piece-split-cut-pricing";
      row.title = title;
      row.appendChild(document.createTextNode(label));
      row.appendChild(widget.element);
      const setEnabled = (enabled: boolean) => {
        widget.inputElement.disabled = !enabled;
        widget.numericInputElement.disabled = !enabled;
      };
      return { row, setEnabled };
    };
    const brightnessWeightControl = makeCutPricingRow(
      "Brightness weight",
      "How strongly the image steers the cut against the pull toward the " +
        "midpoint between the points. Higher: the cut follows a dark boundary " +
        "further from that midpoint. Too high and it collapses around one point.",
      pieceSplitState.brightnessWeight,
      {
        min: MIN_BRIGHTNESS_WEIGHT,
        max: MAX_BRIGHTNESS_WEIGHT,
        step: BRIGHTNESS_WEIGHT_STEP,
      },
    );
    const zImageDiscountControl = makeCutPricingRow(
      "Z edge discount",
      "How much of the image's price to take off a cut between z slices. " +
        "Objects running obliquely through z leave their boundary between " +
        "slices, so the cut there crosses bright voxels. 0: z priced like xy; " +
        "1: z edges keep only their geometric price.",
      pieceSplitState.zImageDiscount,
      {
        min: DEFAULT_Z_IMAGE_DISCOUNT,
        max: MAX_Z_IMAGE_DISCOUNT,
        step: Z_IMAGE_DISCOUNT_STEP,
      },
    );
    const setCutPricingEnabled = (enabled: boolean) => {
      brightnessWeightControl.setEnabled(enabled);
      zImageDiscountControl.setEnabled(enabled);
    };

    const advancedCheckbox = document.createElement("input");
    advancedCheckbox.type = "checkbox";
    advancedCheckbox.checked = pieceSplitState.advanced.value;
    advancedCheckbox.addEventListener("change", () => {
      pieceSplitState.advanced.value = advancedCheckbox.checked;
    });
    const advancedLabel = document.createElement("label");
    advancedLabel.className = "piece-split-use-image";
    advancedLabel.title =
      "Run the split one stage at a time and commit whichever stage gave you " +
      "what you wanted, instead of whatever the whole pipeline reaches.";
    advancedLabel.appendChild(advancedCheckbox);
    advancedLabel.appendChild(document.createTextNode("Advanced: step stages"));
    body.appendChild(advancedLabel);
    body.appendChild(brightnessWeightControl.row);
    body.appendChild(zImageDiscountControl.row);

    const clearAfterApplyCheckbox = document.createElement("input");
    clearAfterApplyCheckbox.type = "checkbox";
    clearAfterApplyCheckbox.checked =
      pieceSplitState.clearPointsAfterApply.value;
    clearAfterApplyCheckbox.addEventListener("change", () => {
      pieceSplitState.clearPointsAfterApply.value =
        clearAfterApplyCheckbox.checked;
    });
    const clearAfterApplyLabel = document.createElement("label");
    clearAfterApplyLabel.className = "piece-split-use-image";
    clearAfterApplyLabel.title =
      "Off: the points stay after Apply, so Ctrl+Z and Apply repeat the same " +
      "cut, e.g. to compare brightness weights.";
    clearAfterApplyLabel.appendChild(clearAfterApplyCheckbox);
    clearAfterApplyLabel.appendChild(
      document.createTextNode("Clear points after apply"),
    );
    body.appendChild(clearAfterApplyLabel);

    // Advanced mode: one button per stage the server can stop after, plus the
    // commit. The session lives only as long as the tool is open.
    const stagesRow = document.createElement("div");
    stagesRow.className = "piece-split-actions";
    body.appendChild(stagesRow);
    const stageStatus = document.createElement("div");
    stageStatus.className = "piece-split-focus";
    body.appendChild(stageStatus);

    const stageButtons = panelStages().map((stage) => {
      const button = makeIcon({
        text: `${stage.wave}. ${stage.label}`,
        title: stage.title,
        onClick: () => runStageByWave(stage.wave),
      });
      stagesRow.appendChild(button);
      return { stage, button };
    });

    let busy = false;
    const setStepButtonsEnabled = (enabled: boolean) => {
      applyButton.classList.toggle("disabled", busy || !enabled);
    };
    // The stage row exists only in advanced mode, and a stage already behind the
    // session is a rewind rather than a re-run — the server serves it from the
    // snapshot it stored, so it costs nothing and says so.
    const renderStages = () => {
      const on = pieceSplitState.advanced.value;
      advancedCheckbox.checked = on;
      brightnessWeightControl.row.style.display = on ? "" : "none";
      zImageDiscountControl.row.style.display = on ? "" : "none";
      clearAfterApplyLabel.style.display = on ? "" : "none";
      stagesRow.style.display = on ? "" : "none";
      stageStatus.style.display =
        on && stageStatus.textContent !== "" ? "" : "none";
      const reached = stepStage;
      const hasSomethingToClear =
        pieceSplitState.bluePoints.value.length > 0 ||
        pieceSplitState.redPoints.value.length > 0 ||
        pieceSplitState.artificialPoints.value.length > 0 ||
        reached > 0;
      for (const { stage, button } of stageButtons) {
        const allowed = stageEnabled(stage.wave, reached, hasSomethingToClear);
        button.classList.toggle("disabled", busy || !allowed);
        const blocked = stageBlockedReason(stage.wave, reached);
        button.title =
          allowed || blocked === undefined
            ? stage.title
            : `${stage.title} — ${blocked}`;
      }
    };

    // Editing the points describes a different split, so the session that was
    // stepping the old ones is no longer about anything: continuing it would
    // replay the points the session started with, not the ones on screen.
    // Editing the points describes a different split, so what step 1 showed and
    // what step 2 handed to step 3 no longer say anything true.
    const dropStepSession = () => {
      // Editing the points abandons the stepped session, so nothing in it is
      // worth rewinding to any more.
      stepHistory.length = 0;
      if (stepStage === 0 && carved === undefined) return;
      carved = undefined;
      stepStage = 0;
      pieceSplitState.artificialPoints.value = [];
      stageStatus.textContent = "";
      renderStages();
    };
    activation.registerDisposer(
      pieceSplitState.bluePoints.changed.add(dropStepSession),
    );
    activation.registerDisposer(
      pieceSplitState.redPoints.changed.add(dropStepSession),
    );

    const setUndoEnabled = () => {
      // Disabled until there is at least one edit to revert (point 3).
      undoButton.classList.toggle(
        "disabled",
        busy || !graphConnection.canUndo(),
      );
    };
    const setBusy = (nextBusy: boolean) => {
      busy = nextBusy;
      spinner.style.display = busy ? "" : "none";
      useImageCheckbox.disabled = busy;
      setCutPricingEnabled(!busy && pieceSplitState.useImage.value);
      for (const button of [swapButton, clearButton, applyButton, undoButton]) {
        button.classList.toggle("disabled", busy);
      }
      renderStages();
      if (!busy) render();
    };

    const render = () => {
      renderStages();
      // Focus piece label.
      const focus = currentFocusRoot();
      focusRow.textContent =
        focus !== undefined
          ? `Focus piece: ${focus.toString()}`
          : "Ctrl+click on a selected segment to place the first point.";

      // Active-colour indicator.
      removeChildren(groupRow);
      const indicator = document.createElement("span");
      indicator.textContent = pieceSplitState.blueGroup.value
        ? "Active: BLUE (will place blue point on click)"
        : "Active: RED (will place red point on click)";
      groupRow.appendChild(indicator);

      // Point lists.
      removeChildren(pointsContainer);
      const renderList = (
        label: string,
        cssClass: string,
        points: PointEntry[],
        group: "blue" | "red",
      ) => {
        const section = document.createElement("div");
        section.className = cssClass;
        const title = document.createElement("div");
        title.textContent = `${label} (${points.length})`;
        section.appendChild(title);
        for (let i = 0; i < points.length; i++) {
          const row = document.createElement("div");
          row.className = "piece-split-point-row";
          const text = document.createElement("span");
          const [x, y, z] = points[i].voxel;
          text.textContent = `  (${x}, ${y}, ${z})`;
          row.appendChild(text);
          const del = makeDeleteButton({
            title: "Remove point",
            onClick: () => pieceSplitState.removePoint(group, i),
          });
          row.appendChild(del);
          section.appendChild(row);
        }
        pointsContainer.appendChild(section);
      };
      renderList(
        "Blue points",
        "piece-split-blue",
        pieceSplitState.bluePoints.value,
        "blue",
      );
      renderList(
        "Red points",
        "piece-split-red",
        pieceSplitState.redPoints.value,
        "red",
      );

      useImageCheckbox.checked = pieceSplitState.useImage.value;
      setCutPricingEnabled(!busy && pieceSplitState.useImage.value);
      // Applying needs at least one point of each colour.
      setStepButtonsEnabled(
        pieceSplitState.bluePoints.value.length > 0 &&
          pieceSplitState.redPoints.value.length > 0,
      );
      setUndoEnabled();
    };
    render();
    activation.registerDisposer(pieceSplitState.changed.add(render));

    // --- Actions ---
    const rememberStep = (operationId: number) => {
      stepHistory.push({
        operationId,
        stage: stepStage,
        carved,
        pointsOutliveSplit,
        status: stageStatus.textContent ?? "",
      });
    };
    // The steps commit as they go, so undoing one is the only way back — and the
    // panel has to follow it, or it keeps offering the step after the one whose
    // edit has just gone away.
    const rewindStep = (revertedOperationId: number) => {
      const undone = splitStepUndone(stepHistory, revertedOperationId);
      if (undone === undefined) return;
      stepHistory.pop();
      stepStage = undone.stage;
      carved = undone.carved;
      pointsOutliveSplit = undone.pointsOutliveSplit;
      stageStatus.textContent = undone.status;
      updatePieceSplitDisplay();
    };

    const runUndo = async () => {
      if (busy) return;
      if (!graphConnection.canUndo()) {
        StatusMessage.showTemporaryMessage("Nothing to undo", 2500);
        return;
      }
      setBusy(true);
      try {
        const reverted = await graphConnection.undo();
        if (reverted !== undefined) rewindStep(reverted.operationId);
        refreshDebugOverlay(); // the overlay's piece ids are now stale
      } finally {
        setBusy(false);
      }
    };

    // Step 1: cut every multi-colour piece and write the edges its halves inherit,
    // but leave everything in one segment. What the multicut will act on is then
    // in the graph and can be looked at with Debug before anything is separated.

    // Step 2: the ordinary multicut, over the pieces step 1 left behind.
    // Normal mode: the whole split in one call. The two-step Pieces/Cut pair it
    // replaces existed to make the intermediate graph inspectable, which is
    // what advanced mode now does properly.
    const runFullSplit = async () => {
      if (busy) return;
      const blue = pieceSplitState.bluePoints.value;
      const red = pieceSplitState.redPoints.value;
      if (blue.length === 0 || red.length === 0) {
        StatusMessage.showTemporaryMessage(
          "Place at least one blue and one red point",
          5000,
        );
        return;
      }
      setBusy(true);
      const startedAt = Date.now();
      const branchId = graphConnection.graph.branchId.value;
      const oldRoot = currentFocusRoot();
      try {
        const toPayload = (p: PointEntry, color: "blue" | "red") => ({
          color,
          pieceId: p.pieceId,
          x: p.voxel[0],
          y: p.voxel[1],
          z: p.voxel[2],
          origin: p.origin,
        });
        graphConnection.assertLive();
        const { roots, components, operationId, splitPieces, cutLinesNm } =
          await graphConnection.graph.graphServer.generalSplit(
            [
              ...blue.map((p) => toPayload(p, "blue")),
              ...red.map((p) => toPayload(p, "red")),
            ],
            branchId,
            false,
            pieceSplitState.cutPricing,
          );
        const newRoots = roots.filter((root) => root !== 0n);
        if (newRoots.length === 0) {
          StatusMessage.showTemporaryMessage("No split found.", 3000);
          return;
        }
        graphConnection.pushUndo(operationId, branchId, cutLinesNm);
        rememberStep(operationId);
        // Before updateAfterSplit: the guard that drops points runs inside it,
        // and the preview of the old segment has to come off first.
        pointsOutliveSplit = true;
        updatePieceSplitDisplay();
        const carved = componentsWithCarvedParents(components, splitPieces);
        if (oldRoot !== undefined) {
          graphConnection.updateAfterSplit(
            oldRoot,
            newRoots,
            carved.components,
            carved.ambiguous.length > 0,
          );
          graphConnection.meshAddNewSegments(newRoots);
          graphConnection.noteCarvedPieces(splitPieces.map((sp) => sp.old));
          const oldRootSet = new Uint64Set();
          oldRootSet.add(oldRoot);
          const newRootSet = new Uint64Set();
          newRootSet.add(newRoots);
          graphConnection.notifyGraphEdited(oldRootSet, newRootSet);
        } else {
          const segmentsState = layer.displayState.segmentationGroupState.value;
          for (const newRoot of newRoots) {
            segmentsState.selectedSegments.add(newRoot);
            segmentsState.visibleSegments.add(newRoot);
          }
          graphConnection.meshAddNewSegments(newRoots);
        }
        refreshDebugOverlay();
        // Proofreaders cut one segment after another, and points that survive
        // the split make the next one start with a trip to Clear: a point
        // placed anywhere outside the old focus is refused, and the usual
        // escape — deselecting the segment — is switched off while the points
        // are outliving the split. Advanced mode can keep them, to undo and
        // repeat one cut with other settings.
        const kept =
          pieceSplitState.advanced.value &&
          !pieceSplitState.clearPointsAfterApply.value;
        if (!kept) clearPoints();
        renderStages();
        StatusMessage.showTemporaryMessage(
          `Separated into ${newRoots.length} root(s) — ${editTookLabel("split", startedAt)}. ${
            kept
              ? "The points stay up for comparison — Clear removes them."
              : "Points cleared."
          } Ctrl+Z undoes the split.`,
          6000,
        );
      } catch (e: unknown) {
        StatusMessage.showTemporaryMessage(
          `Split failed: ${e instanceof Error ? e.message : String(e)}`,
          8000,
        );
      } finally {
        setBusy(false);
      }
    };

    // Advanced mode drives the split by hand in three steps. The first only
    // looks; the two after it are ordinary edits, each undoable on its own.
    const toPayload = (p: PointEntry, color: "blue" | "red") => ({
      color,
      pieceId: p.pieceId,
      x: p.voxel[0],
      y: p.voxel[1],
      z: p.voxel[2],
      origin: p.origin,
    });
    const placedPoints = () => {
      const blue = pieceSplitState.bluePoints.value;
      const red = pieceSplitState.redPoints.value;
      if (blue.length === 0 || red.length === 0) {
        StatusMessage.showTemporaryMessage(
          "Place at least one blue and one red point",
          5000,
        );
        return undefined;
      }
      return [
        ...blue.map((p) => toPayload(p, "blue")),
        ...red.map((p) => toPayload(p, "red")),
      ];
    };

    // Step 1: show the points the split would place, and the pieces it would
    // carve because of them. Writes nothing.
    const runPointsStep = async () => {
      if (busy) return;
      const points = placedPoints();
      if (points === undefined) return;
      setBusy(true);
      const startedAt = Date.now();
      const branchId = graphConnection.graph.branchId.value;
      try {
        const { conflicted, artificialPoints } =
          await graphConnection.graph.graphServer.generalSplitPoints(
            points,
            branchId,
            pieceSplitState.cutPricing,
          );
        const loadedSubsource = getGraphLoadedSubsource(layer)!;
        const annotationToNanometers = new Float64Array(
          loadedSubsource.loadedDataSource.transform.inputSpace.value.scales.map(
            (x: number) => x / 1e-9,
          ),
        );
        const graphResolution = graphConnection.graph.info.scales[0]
          .resolution as unknown as [number, number, number];
        pieceSplitState.artificialPoints.value = artificialPoints.map((p) => ({
          voxel: p.voxel,
          layer: voxelToLayerPoint(
            p.voxel,
            annotationToNanometers,
            graphResolution,
          ),
          pieceId: p.pieceId,
          origin: "3d" as const,
          artificialColor: p.color,
        }));
        const tookLabel = editTookLabel("points", startedAt);
        stageStatus.textContent =
          artificialPoints.length === 0
            ? `No extra points needed — ${tookLabel}. The cut can run on the pieces as they are.`
            : `${artificialPoints.length} point(s) added on ${conflicted.length} piece(s) that both sides run through — ${tookLabel}. Nothing written yet.`;
        stepStage = 1;
      } catch (e: unknown) {
        stageStatus.textContent = `Step 1 failed: ${e instanceof Error ? e.message : String(e)}`;
        StatusMessage.showTemporaryMessage(stageStatus.textContent, 8000);
      } finally {
        setBusy(false);
      }
    };

    // Step 2: carve every piece holding both colours. This writes: the
    // sub-pieces and their edges are persisted and the segment stays whole, so
    // Debug shows the graph the cut will run over.
    const runCarveStep = async () => {
      if (busy) return;
      const points = placedPoints();
      if (points === undefined) return;
      setBusy(true);
      const startedAt = Date.now();
      const branchId = graphConnection.graph.branchId.value;
      const focus = currentFocusRoot();
      try {
        graphConnection.assertLive();
        const { roots, components, operationId, splitPieces } =
          await graphConnection.graph.graphServer.generalSplit(
            points,
            branchId,
            true,
            pieceSplitState.cutPricing,
          );
        graphConnection.pushUndo(operationId, branchId);
        rememberStep(operationId);

        // Name the two sides for step 3. A piece that was carved contributes
        // its blue half to the sources and its red half to the sinks; a piece
        // holding only one colour stands for itself.
        const wasSplit = new Set(splitPieces.map((sp) => sp.old));
        const sources = new Set<bigint>();
        const sinks = new Set<bigint>();
        for (const sp of splitPieces) {
          sources.add(sp.blue);
          sinks.add(sp.red);
        }
        for (const p of pieceSplitState.bluePoints.value) {
          if (!wasSplit.has(p.pieceId)) sources.add(p.pieceId);
        }
        for (const p of pieceSplitState.redPoints.value) {
          if (!wasSplit.has(p.pieceId)) sinks.add(p.pieceId);
        }
        const newRoots = roots.filter((root) => root !== 0n);
        // Set BEFORE the notifications below. They supersede the pieces the
        // points name, and the guard that drops points when their segment goes
        // away runs in between; with this still unset it would take the points
        // — and the handoff to step 3 — with it.
        carved = {
          sources: [...sources],
          sinks: [...sinks],
          branchId,
          // The carve keeps the segment whole, so it reports exactly one root.
          // Hold it: the old one is superseded, and asking Debug about a root
          // that no longer has pieces is a 404 rather than a graph.
          rootId: newRoots.length === 1 ? newRoots[0] : undefined,
        };
        if (newRoots.length > 0 && focus !== undefined) {
          // This step keeps the segment whole, so both halves of every parent
          // land in the one root and the parent goes in with them — which is
          // what keeps the chunks still carrying its id resolving.
          const withParents = componentsWithCarvedParents(
            components,
            splitPieces,
          );
          // The segment stays whole but its pieces changed, so the piece to
          // root mapping is stale. The response carries the new root's complete
          // piece list, which is authoritative where the local reconstruction
          // is only as fresh as the last chunk fetch.
          graphConnection.updateAfterSplit(
            focus,
            newRoots,
            withParents.components,
            withParents.ambiguous.length > 0,
          );
          graphConnection.meshAddNewSegments(newRoots);
          graphConnection.noteCarvedPieces(splitPieces.map((sp) => sp.old));
          const oldRootSet = new Uint64Set();
          oldRootSet.add(focus);
          const newRootSet = new Uint64Set();
          newRootSet.add(newRoots);
          graphConnection.notifyGraphEdited(oldRootSet, newRootSet);
        }
        updatePieceSplitDisplay();
        refreshDebugOverlay();
        stepStage = 2;
        renderStages();
        stageStatus.textContent = `Carved ${splitPieces.length} piece(s) — ${editTookLabel("carve", startedAt)}. Written — press 3 to cut, or Ctrl+Z to undo.`;
      } catch (e: unknown) {
        stageStatus.textContent = `Step 2 failed: ${e instanceof Error ? e.message : String(e)}`;
        StatusMessage.showTemporaryMessage(stageStatus.textContent, 8000);
      } finally {
        setBusy(false);
      }
    };

    // Step 3: the multicut over what step 2 wrote.
    const runCutStep = async () => {
      if (busy) return;
      if (carved === undefined) {
        StatusMessage.showTemporaryMessage("Run step 2 first", 5000);
        return;
      }
      setBusy(true);
      const startedAt = Date.now();
      const { sources, sinks, branchId, rootId } = carved;
      try {
        graphConnection.assertLive();
        const { roots, components, operationId, cutLinesNm } =
          await graphConnection.graph.graphServer.splitByPieces(
            sources,
            sinks,
            branchId,
          );
        const newRoots = roots.filter((root) => root !== 0n);
        if (newRoots.length === 0) {
          StatusMessage.showTemporaryMessage("No split found.", 3000);
          return;
        }
        graphConnection.pushUndo(operationId, branchId, cutLinesNm);
        rememberStep(operationId);
        pointsOutliveSplit = true;
        updatePieceSplitDisplay();
        const segmentsState = layer.displayState.segmentationGroupState.value;
        for (const piece of [...sources, ...sinks]) {
          segmentsState.selectedSegments.delete(piece);
          segmentsState.visibleSegments.delete(piece);
        }
        const oldRoot = rootId ?? currentFocusRoot();
        if (oldRoot !== undefined) {
          graphConnection.updateAfterSplit(oldRoot, newRoots, components);
          graphConnection.meshAddNewSegments(newRoots);
          const oldRootSet = new Uint64Set();
          oldRootSet.add(oldRoot);
          const newRootSet = new Uint64Set();
          newRootSet.add(newRoots);
          graphConnection.notifyGraphEdited(oldRootSet, newRootSet);
        } else {
          for (const newRoot of newRoots) {
            segmentsState.selectedSegments.add(newRoot);
            segmentsState.visibleSegments.add(newRoot);
          }
          graphConnection.meshAddNewSegments(newRoots);
        }
        refreshDebugOverlay();
        carved = undefined;
        stepStage = 3;
        renderStages();
        stageStatus.textContent = `Separated into ${newRoots.length} root(s) — ${editTookLabel("cut", startedAt)}. Points stay up for comparison — step 4 clears them. Ctrl+Z undoes the cut, again undoes the carve.`;
      } catch (e: unknown) {
        stageStatus.textContent = `Step 3 failed: ${e instanceof Error ? e.message : String(e)}`;
        StatusMessage.showTemporaryMessage(stageStatus.textContent, 8000);
      } finally {
        setBusy(false);
      }
    };

    const runStageByWave = (wave: number) => {
      // The buttons are disabled out of turn, but Enter and the keyboard reach
      // here too, so the order is enforced where it is decided, not only where
      // it is drawn.
      if (!stageEnabled(wave, stepStage, true)) {
        const blocked = stageBlockedReason(wave, stepStage);
        if (blocked !== undefined) {
          stageStatus.textContent = blocked;
          renderStages();
        }
        return;
      }
      if (wave === 1) return void runPointsStep();
      if (wave === 2) return void runCarveStep();
      if (wave === 3) return void runCutStep();
      return clearPoints();
    };

    // --- Click placement ---
    activation.bindInputEventMap(PIECE_SPLIT_INPUT_EVENT_MAP);
    const placePoint = async () => {
      const { mouseState } = this;
      const point = getPoint(layer, mouseState);
      if (point === undefined) return;
      // baseValue is the piece (super-voxel) at the clicked voxel; value is its
      // aggregated root. We split pieces, so always work with baseValue.
      const { value, baseValue } = layer.displayState.segmentSelectionState;
      if (baseValue === undefined || baseValue === null || baseValue === 0n) {
        StatusMessage.showTemporaryMessage(
          `No piece is selected at the click position in layer "${layer.managedLayer.name}"`,
          4000,
        );
        return;
      }
      if (!value || !segmentationGroupState.selectedSegments.has(value)) {
        StatusMessage.showTemporaryMessage(
          "Points can only be placed on selected segments",
          5000,
        );
        return;
      }
      // The first point establishes the focus segment implicitly (the focus is
      // derived from it); later points may land in any piece of that segment, in
      // the same piece or across pieces.
      const currentFocus = currentFocusRoot();
      if (currentFocus !== undefined && value !== currentFocus) {
        StatusMessage.showTemporaryMessage(
          `Point must be inside segment ${currentFocus.toString()} (clicked segment: ${value.toString()}). Remove all points to change focus.`,
          6000,
        );
        return;
      }
      const loadedSubsource = getGraphLoadedSubsource(layer)!;
      const annotationToNanometers =
        loadedSubsource.loadedDataSource.transform.inputSpace.value.scales.map(
          (x: number) => x / 1e-9,
        );
      const graphResolution = graphConnection.graph.info.scales[0]
        .resolution as unknown as [number, number, number];
      const voxel = layerPointToVoxel(
        point,
        new Float64Array(annotationToNanometers),
        graphResolution,
      );
      const origin: "2d" | "3d" =
        mouseState.pickedRenderLayer instanceof PerspectiveViewRenderLayer
          ? "3d"
          : "2d";
      // A new point asks for a new cut, so the kept points preview again.
      pointsOutliveSplit = false;
      pieceSplitState.addPoint({
        voxel,
        layer: [point[0], point[1], point[2]],
        pieceId: baseValue,
        origin,
      });
    };
    activation.bindAction("toggle-piece-mesh", (event) => {
      event.stopPropagation();
      // Debug mode binds this same gesture at mode scope and owns the piece
      // behaviour there; handling it here as well would fire both handlers on
      // one double-click and cancel out.
      if (graphConnection.state.calcadaDebugState.active.value) return;
      const sss = layer.displayState.segmentSelectionState;
      if (sss.hasSelectedSegment) {
        const seg = sss.selectedSegment;
        const group = segmentationGroupState;
        if (group.visibleSegments.has(seg)) {
          group.visibleSegments.delete(seg);
        } else {
          group.visibleSegments.add(seg);
        }
      }
    });
    activation.bindAction("place-point", (event) => {
      event.stopPropagation();
      void placePoint();
    });
    activation.bindAction("swap-group", (event) => {
      event.stopPropagation();
      pieceSplitState.swapGroup();
    });
    // Enter applies whichever mode is showing: the stage the session stopped at
    // in advanced mode, the whole split otherwise.
    activation.bindAction("apply", (event) => {
      event.stopPropagation();
      if (pieceSplitState.advanced.value) {
        runStageByWave(stepStage + 1);
      } else {
        void runFullSplit();
      }
    });
    activation.bindAction("undo", (event) => {
      event.stopPropagation();
      void runUndo();
    });
  }
}

registerTool(SegmentationUserLayer, CALCADA_PIECE_SPLIT_TOOL_ID, (layer) => {
  return new PieceSplitTool(layer, true);
});

registerTool(
  SegmentationUserLayer,
  CALCADA_MULTICUT_SEGMENTS_TOOL_ID,
  (layer) => {
    return new MulticutSegmentsTool(layer, true);
  },
);

registerTool(SegmentationUserLayer, CALCADA_MERGE_SEGMENTS_TOOL_ID, (layer) => {
  return new MergeSegmentsTool(layer, true);
});

registerTool(SegmentationUserLayer, CALCADA_FIND_PATH_TOOL_ID, (layer) => {
  return new FindPathTool(layer, true);
});

// Stage 0 serves a single ingested contact wave. The value must match the batch
// the ingest job was run with — it identifies the experiment as well as the
// wave, since two experiments both have a wave_2. When several coexist this has
// to come from the datasource parameters instead of a constant.
const CANDIDATE_FETCH_LIMIT = 50;
// A sphere holds few candidates, so trimming them to 50 buys nothing; 500 is
// the server's own maxCandidateLimit.
const SPHERE_FETCH_LIMIT = 500;
// Around a candidate's contact point after a carve: the re-bound candidate keeps
// that point, so a small sphere is enough to find it, and stays cheap.
const CARVE_REFRESH_RADIUS_NM = 1000;
// A carve touches a handful of queued candidates; more than this is not worth a
// request each.
const CARVE_REFRESH_MAX_CANDIDATES = 8;

/**
 * Turns Zetta Trace on and off.
 *
 * The tool holds no trace state — that lives in ZettaTraceSession, so the mode
 * outlives this activation and the proofreader can pick up merge or cut without
 * losing the seed and the candidate under review. Activating deliberately does
 * not deactivate: this is a toggle whose "off" is Esc or pressing the button
 * again.
 */
// Toggles the debug overlay. Like the trace this is a mode, not a modal tool:
// looking at a segment's pieces is what you do BEFORE merging or cutting them,
// so the overlay has to survive picking up another tool.
class CalcadaDebugTool extends LayerTool<SegmentationUserLayer> {
  activate(activation: ToolActivation<this>) {
    const {
      graphConnection: { value: graphConnection },
    } = this.layer;
    if (!graphConnection || !(graphConnection instanceof GraphConnection)) {
      activation.cancel();
      return;
    }
    const { calcadaDebugState } = graphConnection.state;
    calcadaDebugState.active.value = !calcadaDebugState.active.value;
    activation.cancel();
  }

  get description() {
    return "debug";
  }

  toJSON() {
    return CALCADA_DEBUG_TOOL_ID;
  }
}

registerTool(SegmentationUserLayer, CALCADA_DEBUG_TOOL_ID, (layer) => {
  return new CalcadaDebugTool(layer);
});

class ZettaTraceTool extends LayerTool<SegmentationUserLayer> {
  activate(activation: ToolActivation<this>) {
    const {
      graphConnection: { value: graphConnection },
    } = this.layer;
    if (!graphConnection || !(graphConnection instanceof GraphConnection)) {
      activation.cancel();
      return;
    }
    const segmentsState = this.layer.displayState.segmentationGroupState.value;
    if (checkSegmentationOld(segmentsState.timestamp, activation)) {
      return;
    }
    graphConnection.traceSession.toggleAim();
    // The mode owns its own keys and panel from here, so the activation has
    // nothing left to hold: releasing it lets the next tool take the slot
    // without ending the trace.
    activation.cancel();
  }

  get description() {
    return "zetta trace";
  }

  toJSON() {
    return CALCADA_ZETTA_TRACE_TOOL_ID;
  }
}

registerTool(SegmentationUserLayer, CALCADA_ZETTA_TRACE_TOOL_ID, (layer) => {
  return new ZettaTraceTool(layer, true);
});

const ANNOTATE_MERGE_LINE_TOOL_ID = "annotateMergeLine";

registerLegacyTool(
  ANNOTATE_MERGE_LINE_TOOL_ID,
  (layer, options) =>
    new MergeSegmentsPlaceLineTool(<SegmentationUserLayer>layer, options),
);

// Bulk link handler — receives all piece→root pairs from the worker in one
// transferable buffer. ONE postMessage instead of 52K individual link() RPCs.
// changed.dispatch is coalesced across all chunks that arrive in the same
// animation frame: re-uploading the equivalences hash map to the GPU is the
// expensive part (10-50ms per dispatch), so firing it once a frame instead of
// once per chunk turns 10 paralellel chunk arrivals from ~500ms of
// main-thread jank into ~50ms.
const pendingDispatch = new Set<SharedDisjointUint64Sets>();
let dispatchScheduled = false;

registerRPC(CALCADA_BULK_LINK_RPC_ID, function (x) {
  const layer = this.get(x.layer) as ChunkedGraphLayerSharedObject | undefined;
  // The layer was removed, or its LUT was cleared after the worker sent this.
  if (layer === undefined) return;
  const { graphView, segmentEquivalences: obj } = layer.group;
  if (graphView.value.lutRevision !== x.lutRevision) return;
  const buf = new BigUint64Array(x.pairs);
  let linked = 0;
  for (let i = 0; i < buf.length; i += 2) {
    const root = buf[i];
    const piece = buf[i + 1];
    // Set by an edit while this was on its way (an edit does not change the
    // LUT revision): linking the old root too would join separate segments.
    if (obj.disjointSets.has(piece)) continue;
    if (obj.disjointSets.link(root, piece)) {
      linked++;
    }
  }
  if (linked === 0) return;
  pendingDispatch.add(obj);
  if (dispatchScheduled) return;
  dispatchScheduled = true;
  requestAnimationFrame(() => {
    dispatchScheduled = false;
    const targets = Array.from(pendingDispatch);
    pendingDispatch.clear();
    for (const target of targets) {
      target.changed.dispatch();
    }
  });
});
