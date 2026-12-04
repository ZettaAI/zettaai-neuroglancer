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
 * Zetta (TM-523): a layer viewed at a past time also uses the metadata of
 * that time: its `info` (scales, bounds) and the `info` of its meshes,
 * skeletons and segment properties.
 *
 * A data source is loaded once, with the current metadata; choosing a time
 * only makes it read its chunks at that time, which is fast. That is right
 * as long as the metadata did not change since. So for each chosen time the
 * layer's metadata at that time is compared with the current one: when they
 * differ, or cannot be compared, the data source is loaded again with
 * everything read at that time. Only precomputed metadata can be compared.
 */

import type { KvStoreContext } from "#src/kvstore/context.js";
import { kvstoreEnsureDirectoryPipelineUrl } from "#src/kvstore/url.js";
import { CLOCK_SKEW_MARGIN_MS } from "#src/kvstore/versioned/object_version_history_cache.js";
import {
  canChooseVersionTime,
  chunkUrlAtVersionTime,
  hasVersionTimeInUrl,
  layerDirectoryUrlOf,
  setVersionTimeInUrl,
  versionedKvStoreUrlOf,
} from "#src/kvstore/versioned/url.js";
import type { UserLayer } from "#src/layer/index.js";
import type { LayerDataSource } from "#src/layer/layer_data_source.js";

/**
 * From this time on, the current metadata may be newer than what the page has
 * loaded: it keeps what it read once, at any moment since it was opened. The
 * margin is for a bucket whose clock differs from this machine's.
 */
const MAY_HAVE_CHANGED_SINCE_LOADED =
  performance.timeOrigin - CLOCK_SKEW_MARGIN_MS;

/** Keys of a layer's `info` naming a folder that has its own `info`. */
const PARTS_WITH_INFO = ["mesh", "skeletons", "segment_properties"];

async function readInfoText(
  kvStoreContext: KvStoreContext,
  directoryUrl: string,
): Promise<string | undefined> {
  const response = await kvStoreContext.read(directoryUrl + "info");
  return response === undefined ? undefined : response.response.text();
}

async function isInfoSame(
  kvStoreContext: KvStoreContext,
  directoryUrl: string,
  time: number,
): Promise<boolean> {
  const [infoAtTime, currentInfo] = await Promise.all([
    readInfoText(kvStoreContext, chunkUrlAtVersionTime(directoryUrl, time)),
    readInfoText(kvStoreContext, directoryUrl),
  ]);
  return infoAtTime === currentInfo;
}

/** Folders, relative to the layer, of the parts `info` names. */
function partFolders(info: string | undefined): string[] {
  if (info === undefined) return [];
  let parsed: Record<string, unknown> | null;
  try {
    parsed = JSON.parse(info);
  } catch {
    // The data source itself reports an `info` that cannot be read.
    return [];
  }
  return PARTS_WITH_INFO.map((part) => parsed?.[part]).filter(
    (folder) => typeof folder === "string",
  );
}

/**
 * Time to load the data source `url` at so that its metadata matches the
 * layer's `time`: `undefined` (the current data source) when its metadata at
 * `time` is the same as the current one, when its url has its own time, or
 * when no time is chosen; otherwise `time`, also when there is no metadata to
 * compare. Rejects when the metadata cannot be read.
 */
export async function metadataLoadTimeFor(
  kvStoreContext: KvStoreContext,
  url: string,
  time: number | undefined,
): Promise<number | undefined> {
  if (time === undefined || hasVersionTimeInUrl(url)) return undefined;
  const kvStoreUrl = versionedKvStoreUrlOf(url);
  if (kvStoreUrl === undefined) return undefined;
  const layerDirectoryUrl = layerDirectoryUrlOf(url);
  if (layerDirectoryUrl === undefined) return time;
  const versionedDirectoryUrl = kvstoreEnsureDirectoryPipelineUrl(kvStoreUrl);
  const [infoAtTime, currentInfo] = await Promise.all([
    readInfoText(
      kvStoreContext,
      setVersionTimeInUrl(versionedDirectoryUrl, time),
    ),
    readInfoText(kvStoreContext, versionedDirectoryUrl),
  ]);
  if (infoAtTime === undefined || infoAtTime !== currentInfo) return time;
  const partsSame = await Promise.all(
    partFolders(currentInfo).map((folder) =>
      isInfoSame(
        kvStoreContext,
        kvstoreEnsureDirectoryPipelineUrl(
          kvStoreContext.resolveRelativePath(layerDirectoryUrl, folder),
        ),
        time,
      ),
    ),
  );
  return partsSame.every(Boolean) ? undefined : time;
}

/**
 * Keeps every data source of `layer` loaded with the metadata of the layer's
 * time. Returns the function that stops watching.
 */
export function keepMetadataAtVersionTime(layer: UserLayer): () => void {
  // What each data source was last checked for (URL and time), so the
  // reloads this causes do not start the same check again.
  const checked = new WeakMap<LayerDataSource, string>();

  const check = (dataSource: LayerDataSource) => {
    const { url } = dataSource.spec;
    const time = layer.versionTime.value;
    const key = `${time}|${url}`;
    if (url.length === 0 || checked.get(dataSource) === key) return;
    checked.set(dataSource, key);
    if (time === undefined) {
      dataSource.loadAtVersionTime(undefined);
      return;
    }
    if (time > MAY_HAVE_CHANGED_SINCE_LOADED) {
      const canLoadAtTime =
        canChooseVersionTime(url) && !hasVersionTimeInUrl(url);
      dataSource.loadAtVersionTime(canLoadAtTime ? time : undefined);
      return;
    }
    const { kvStoreContext } =
      layer.manager.dataSourceProviderRegistry.sharedKvStoreContext;
    metadataLoadTimeFor(kvStoreContext, url, time).then(
      (loadTime) => {
        if (dataSource.wasDisposed || checked.get(dataSource) !== key) return;
        dataSource.loadAtVersionTime(loadTime);
      },
      () => {
        // Not comparable (e.g. no permission): current metadata may be wrong
        // for that time. Read at the time, the data source shows its error.
        if (dataSource.wasDisposed || checked.get(dataSource) !== key) return;
        dataSource.loadAtVersionTime(time);
      },
    );
  };

  const checkAll = () => {
    for (const dataSource of layer.dataSources) check(dataSource);
  };
  const removeTimeListener = layer.versionTime.changed.add(checkAll);
  const removeSourcesListener = layer.dataSourcesChanged.add(checkAll);
  return () => {
    removeTimeListener();
    removeSourcesListener();
  };
}
