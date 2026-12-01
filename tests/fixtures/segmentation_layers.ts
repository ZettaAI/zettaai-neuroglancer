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
 * Real segmentation layers on fake servers: the layers, their linked groups,
 * the data sources, the Calcada graph connection and the chunk source cache
 * are the application's own. Only `fetch`, WebGL and the messages to the chunk
 * worker are replaced, so nothing leaves the test process.
 */

import "#src/datasource/calcada/register_default.js";
import "#src/datasource/precomputed/register_default.js";
import "#src/kvstore/http/register_frontend.js";
import "#src/kvstore/middleauth/register_frontend.js";
import "#src/layer/segmentation/index.js";
import "#src/sliceview/chunk_format_handlers.js";

import { afterEach, beforeEach, vi } from "vitest";

import {
  CapacitySpecification,
  ChunkManager,
  ChunkQueueManager,
} from "#src/chunk_manager/frontend.js";
import { TrackableCoordinateSpace } from "#src/coordinate_transform.js";
import { getDefaultCredentialsManager } from "#src/credentials_provider/default_manager.js";
import { SharedCredentialsManager } from "#src/credentials_provider/shared.js";
import { getDefaultDataSourceProvider } from "#src/datasource/default_provider.js";
import { SharedKvStoreContext } from "#src/kvstore/frontend.js";
import {
  LayerManager,
  LayerSelectedValues,
  makeLayer,
  MouseSelectionState,
  SelectedLayerState,
  TopLevelLayerListSpecification,
  TrackableDataSelectionState,
} from "#src/layer/index.js";
import type { SegmentationUserLayer } from "#src/layer/segmentation/index.js";
import { Position } from "#src/navigation_state.js";
import type { VolumeChunkSource } from "#src/sliceview/volume/frontend.js";
import { SegmentationRenderLayer } from "#src/sliceview/volume/segmentation_renderlayer.js";
import type { GlobalToolBinder } from "#src/ui/tool.js";
import { RefCounted } from "#src/util/disposable.js";
import { Memoize } from "#src/util/memoize.js";
import { NullarySignal, Signal } from "#src/util/signal.js";
import { RPC } from "#src/worker_rpc.js";

/** Every fake server is below this host, which does not exist. */
const FAKE_SERVER = "https://segmentation.test";

/** Another address of the same server, as `middleauth+https` would be. */
export const FAKE_SERVER_OTHER_ADDRESS = "https://segmentation.test:443";

const SCALE = {
  key: "8_8_40",
  resolution: [8, 8, 40],
  voxel_offset: [0, 0, 0],
  size: [128, 128, 128],
  chunk_sizes: [[64, 64, 64]],
  encoding: "raw",
};

function precomputedInfo() {
  return {
    "@type": "neuroglancer_multiscale_volume",
    type: "segmentation",
    data_type: "uint64",
    num_channels: 1,
    scales: [SCALE],
  };
}

export function calcadaInfo(table: string) {
  return {
    ...precomputedInfo(),
    data_dir: `${FAKE_SERVER}/segmentation/table/${table}/precomputed`,
    graph: { chunk_size: [64, 64, 64] },
    app: { supported_api_versions: [1] },
  };
}

/** Url of the Calcada graph `table`, as typed into a layer's source. */
export function calcadaUrl(table: string, server = FAKE_SERVER) {
  return `calcada://${server}/segmentation/table/${table}`;
}

export function precomputedUrl(volume: string) {
  return `precomputed://${FAKE_SERVER}/volumes/${volume}`;
}

function answer(url: URL): Response {
  const calcadaTable = url.pathname.match(
    /^\/segmentation\/table\/([^/]+)\/info$/,
  );
  if (calcadaTable !== null) {
    return Response.json(calcadaInfo(calcadaTable[1]));
  }
  if (/^\/volumes\/[^/]+\/info$/.test(url.pathname)) {
    return Response.json(precomputedInfo());
  }
  if (url.pathname.endsWith("/oldest_timestamp")) {
    return Response.json({ iso: "2026-01-01T00:00:00Z" });
  }
  if (url.pathname.endsWith("/is_latest_roots")) {
    return Response.json({ is_latest: [] });
  }
  if (/\/(branches|labeled_timestamps|filter_presets)$/.test(url.pathname)) {
    return Response.json([]);
  }
  if (url.pathname.endsWith("/annotation/tables")) {
    return Response.json({ tables: [] });
  }
  return new Response(null, { status: 404 });
}

/** Enough WebGL to construct render layers; nothing is ever drawn. */
function fakeWebGL() {
  const memoize = new Memoize<any, RefCounted>();
  return new Proxy({} as any, {
    get: (_target, property) => (property === "memoize" ? memoize : () => ({})),
  });
}

function unlimitedCapacity() {
  return new CapacitySpecification({
    defaultItemLimit: Number.POSITIVE_INFINITY,
    defaultSizeLimit: Number.POSITIVE_INFINITY,
  });
}

type ChunkWorkerPort = ConstructorParameters<typeof RPC>[0];

/** A chunk worker that ignores every message. */
function silentWorker(): ChunkWorkerPort {
  return { postMessage: () => {}, onmessage: null };
}

function makeChunkManager(worker: ChunkWorkerPort) {
  const chunkQueueManager = new ChunkQueueManager(
    new RPC(worker, /*waitUntilReady=*/ false),
    fakeWebGL(),
    /*frameNumberCounter=*/ undefined as any,
    {
      gpuMemory: unlimitedCapacity(),
      systemMemory: unlimitedCapacity(),
      download: unlimitedCapacity(),
      compute: unlimitedCapacity(),
    },
  );
  return new ChunkManager(chunkQueueManager);
}

/** What layers use of the tool binder while no tool is active. */
function idleToolBinder() {
  return {
    bindings: new Map(),
    changed: new Signal(),
    localBinders: new Set(),
    localBindersChanged: new Signal(),
    inputEventMapBinder: () => {},
    destroyTool: () => {},
    deactivate: () => {},
  } as unknown as GlobalToolBinder;
}

function emptyLayerList(worker: ChunkWorkerPort) {
  const chunkManager = makeChunkManager(worker);
  const credentialsManager = new SharedCredentialsManager(
    getDefaultCredentialsManager(),
    chunkManager.rpc!,
  );
  const kvStoreContext = new SharedKvStoreContext(
    chunkManager,
    credentialsManager,
  );
  const registry = getDefaultDataSourceProvider({
    kvStoreContext,
    credentialsManager,
  });
  const layerManager = new LayerManager();
  // Keeps layers no panel shows, as the viewer's layer list does.
  layerManager.useDirectly();
  const coordinateSpace = new TrackableCoordinateSpace();
  const selectedValues = new LayerSelectedValues(
    layerManager,
    new MouseSelectionState(),
  );
  const display = Object.assign(new RefCounted(), {
    gl: chunkManager.gl,
    container: document.createElement("div"),
    panels: new Set(),
    updateStarted: new NullarySignal(),
    updateFinished: new NullarySignal(),
    scheduleRedraw: () => {},
  });
  return new TopLevelLayerListSpecification(
    display as any,
    registry,
    layerManager,
    chunkManager,
    new TrackableDataSelectionState(coordinateSpace, selectedValues),
    new SelectedLayerState(layerManager),
    coordinateSpace,
    new Position(coordinateSpace),
    idleToolBinder(),
  );
}

export class SegmentationLayers {
  readonly list: TopLevelLayerListSpecification;

  constructor(worker: ChunkWorkerPort = silentWorker()) {
    this.list = emptyLayerList(worker);
  }

  /** Opens the layers of a link and waits until they are loaded. */
  async open(layers: { name: string; [property: string]: unknown }[]) {
    this.list.restoreState(
      layers.map((layer) => ({ type: "segmentation", ...layer })),
    );
    await vi.waitFor(() => {
      for (const { name } of layers) this.renderLayer(name);
    });
  }

  /** Adds a layer next to those already open. */
  async add(layer: { name: string; [property: string]: unknown }) {
    this.list.add(
      makeLayer(this.list, layer.name, { type: "segmentation", ...layer }),
    );
    await vi.waitFor(() => this.renderLayer(layer.name));
  }

  layer(name: string): SegmentationUserLayer {
    const layer = this.list.layerManager.getLayerByName(name)?.layer;
    if (!layer) throw new Error(`No layer ${name}`);
    return layer as SegmentationUserLayer;
  }

  /** The layer's 2-d render layer. */
  renderLayer(name: string): SegmentationRenderLayer {
    const found = this.layer(name).renderLayers.filter(
      (renderLayer) => renderLayer instanceof SegmentationRenderLayer,
    );
    if (found.length !== 1) {
      throw new Error(`Layer ${name} has ${found.length} 2-d render layers`);
    }
    return found[0];
  }

  /** The chunk source the layer's slice view reads its first scale from. */
  chunkSource(name: string): VolumeChunkSource {
    const { multiscaleSource } = this.renderLayer(name);
    const { rank } = multiscaleSource;
    const multiscaleToViewTransform = new Float32Array(rank * rank);
    for (let i = 0; i < rank; ++i) {
      multiscaleToViewTransform[i * (rank + 1)] = 1;
    }
    return this.renderLayer(name).getSources({
      displayRank: rank,
      multiscaleToViewTransform,
      modelChannelDimensionIndices: [],
    })[0][0].chunkSource;
  }

  /** Chooses the time of the layer's group, as the time picker does. */
  setTime(name: string, timestamp: number | undefined) {
    this.layer(name).displayState.segmentationGroupState.value.timestamp.value =
      timestamp;
  }

  /** How often the layer's slice view was told to read its sources again. */
  countSourceUpdates(name: string) {
    const renderLayer = this.renderLayer(name);
    const before = renderLayer.sourcesGeneration;
    return () => renderLayer.sourcesGeneration - before;
  }
}

/** A test's own answer to a request; undefined = the usual one. */
export type ServerOverride = (
  url: URL,
  init: RequestInit | undefined,
) => Promise<Response> | undefined;

/**
 * Installs the fake servers and a fresh layer list for each test.
 *
 * `worker` makes the chunk worker of one test; without it, messages to the
 * worker go nowhere. `override` sees every request first.
 */
export function segmentationLayersFixture({
  worker = silentWorker,
  override,
}: {
  worker?: () => ChunkWorkerPort;
  override?: ServerOverride;
} = {}): () => SegmentationLayers {
  let layers: SegmentationLayers;
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin !== FAKE_SERVER) {
          throw new Error(`Unexpected request to ${url.origin}`);
        }
        const response = await (override?.(url, init) ?? answer(url));
        // Unlike a fetched response, a constructed one has no url.
        return Object.defineProperty(response, "url", { value: url.href });
      }),
    );
    layers = new SegmentationLayers(worker());
  });
  afterEach(() => {
    layers.list.layerManager.clear();
    vi.unstubAllGlobals();
  });
  return () => layers;
}
