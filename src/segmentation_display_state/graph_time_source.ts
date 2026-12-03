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
 * Mesh sources that can be read at a past time of the segmentation graph
 * (TM-485).
 *
 * Layers may share a mesh source but not a graph time, so the source itself
 * never changes: each time has its own sibling source, with its own chunks.
 * This is not the bucket version time (`version_time_source.ts`): a layer's
 * graph time must not change which version of a plain bucket is read.
 */

import type { Disposable, Owned, RefCounted } from "#src/util/disposable.js";

type SiblingAtGraphTime = (timestamp: number) => Disposable;

const siblingsAtGraphTime = new WeakMap<Disposable, SiblingAtGraphTime>();

/** Lets `source` be read at a past graph time through `getSibling`. */
export function registerSiblingAtGraphTime<T extends Disposable>(
  source: T,
  getSibling: (timestamp: number) => Owned<T>,
) {
  if (!siblingsAtGraphTime.has(source)) {
    siblingsAtGraphTime.set(source, getSibling);
  }
}

/**
 * The graph time `source` is to be read at: `undefined` for the latest data,
 * and for a source that does not depend on it.
 */
export function graphTimeOfSource(
  source: Disposable,
  timestamp: number | undefined,
): number | undefined {
  return siblingsAtGraphTime.has(source) ? timestamp || undefined : undefined;
}

/**
 * `source` read at `graphTime` (from `graphTimeOfSource`), kept alive by
 * `owner`; without a time, `source` itself.
 */
export function sourceAtGraphTime<T extends Disposable>(
  source: T,
  graphTime: number | undefined,
  owner: RefCounted,
): T {
  const getSibling = siblingsAtGraphTime.get(source);
  if (graphTime === undefined || getSibling === undefined) return source;
  return owner.registerDisposer(getSibling(graphTime) as T);
}
