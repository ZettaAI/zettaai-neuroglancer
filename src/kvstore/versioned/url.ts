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

import type { UrlWithParsedScheme } from "#src/kvstore/url.js";
import {
  encodePathForUrl,
  ensureNoQueryOrFragmentParameters,
  kvstoreEnsureDirectoryPipelineUrl,
} from "#src/kvstore/url.js";

export const VERSIONED_SCHEME = "versioned";

// Same timestamp syntax as the OCDBT `@<time>` version specifier.
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/** Parses `2026-11-10T12:00:00Z` (optional fractional seconds) into epoch milliseconds. */
export function parseVersionTime(timestamp: string): number {
  if (!TIMESTAMP_PATTERN.test(timestamp)) {
    throw new Error(
      `Invalid version time ${JSON.stringify(timestamp)}, expected e.g. "2026-11-10T12:00:00Z"`,
    );
  }
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) {
    throw new Error(`Invalid version time ${JSON.stringify(timestamp)}`);
  }
  return time;
}

/** Formats epoch milliseconds as `2026-11-10T12:00:00Z` (milliseconds only when non-zero). */
export function formatVersionTime(time: number): string {
  return new Date(time).toISOString().replace(/\.000Z$/, "Z");
}

/**
 * Adapter URL part, e.g. `versioned:@2026-11-10T12:00:00Z/` (time chosen) or
 * `versioned:` (current data).
 */
export function formatVersionedUrlPart(time: number | undefined): string {
  return time === undefined
    ? `${VERSIONED_SCHEME}:`
    : `${VERSIONED_SCHEME}:@${formatVersionTime(time)}/`;
}

export function getVersionedUrl(
  options: { baseUrl: string; time: number | undefined },
  key: string,
): string {
  return (
    options.baseUrl +
    "|" +
    formatVersionedUrlPart(options.time) +
    encodePathForUrl(key)
  );
}

export function parseVersionedUrl(parsedUrl: UrlWithParsedScheme): {
  time: number | undefined;
  path: string;
} {
  ensureNoQueryOrFragmentParameters(parsedUrl);
  // Infallible pattern.
  const [, timestamp, path] = (parsedUrl.suffix ?? "").match(
    /^(?:@([^/]*)(?:\/|$))?(.*)$/,
  )!;
  try {
    return {
      time: timestamp === undefined ? undefined : parseVersionTime(timestamp),
      path: decodeURIComponent(path),
    };
  } catch (e) {
    throw new Error(`Invalid URL: ${parsedUrl.url}`, { cause: e });
  }
}

const VERSIONED_URL_PART_PATTERN = /\|versioned:(?:@([^/|]*)\/?)?/;

/** True if a pipeline URL reads through the `versioned:` adapter. */
export function isVersionedUrl(url: string): boolean {
  return VERSIONED_URL_PART_PATTERN.test(url);
}

/** Whether a pipeline URL already says which time to read a bucket at. */
export function hasVersionTimeInUrl(url: string): boolean {
  return url.match(VERSIONED_URL_PART_PATTERN)?.[1] !== undefined;
}

/**
 * Rewrites the time of the `versioned:` part of a pipeline URL. `undefined`
 * returns to current data. URLs without a `versioned:` part are returned as is.
 */
export function setVersionTimeInUrl(
  url: string,
  time: number | undefined,
): string {
  return url.replace(
    VERSIONED_URL_PART_PATTERN,
    "|" + formatVersionedUrlPart(time),
  );
}

/**
 * The kvstore part of a data source URL, up to and including its `versioned:`
 * part, e.g. `gs://b/layer/|versioned:@T/` from
 * `gs://b/layer/|versioned:@T/|neuroglancer-precomputed:`.
 */
export function getVersionedKvStoreUrl(url: string): string | undefined {
  const match = url.match(VERSIONED_URL_PART_PATTERN);
  if (match === null) return undefined;
  const end = url.indexOf("|", match.index! + 1);
  return end === -1 ? url : url.substring(0, end);
}

// Buckets whose object versions the `versioned:` adapter can list and read.
const BUCKET_URL_PATTERN = /^(?:gs|gs\+[a-z0-9+.-]+|s3|s3\+https?):\/\/[^|]+$/;
// `#type=mesh` and the like say what kind of precomputed data it is.
const LEGACY_PRECOMPUTED_PATTERN = /^precomputed:\/\/([^#]*)(#.*)?$/;
const PRECOMPUTED_PATTERN = /^(.*)\|neuroglancer-precomputed:(#.*)?$/;
// A whole gs:// or s3:// bucket, and the rest. With a server in the URL, the
// bucket cannot be told from it.
const BUCKET_ROOT_PATTERN = /^((?:gs|s3):\/\/[^/]+\/)(.*)$/;

function withTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : url + "/";
}

interface PlainPrecomputed {
  /** Bucket directory, e.g. `gs://b/layer/`. */
  directoryUrl: string;
  /** e.g. `#type=mesh`, or empty. */
  fragment: string;
}

/**
 * A precomputed data source in a bucket, read without the `versioned:`
 * adapter: `precomputed://gs://b/layer` or
 * `gs://b/layer/|neuroglancer-precomputed:`. `undefined` for anything else
 * (other formats, http(s), local, graphene, …).
 */
function plainPrecomputed(url: string): PlainPrecomputed | undefined {
  const match =
    url.match(LEGACY_PRECOMPUTED_PATTERN) ?? url.match(PRECOMPUTED_PATTERN);
  if (match === null || !BUCKET_URL_PATTERN.test(match[1])) return undefined;
  return {
    directoryUrl: withTrailingSlash(match[1]),
    fragment: match[2] ?? "",
  };
}

/**
 * Whether a time can be chosen for this data source: it already reads through
 * `versioned:`, or it is a precomputed layer in a GCS/S3 bucket (its chunks
 * are then read through the adapter, see `chunkUrlAtVersionTime`).
 */
export function canChooseVersionTime(url: string): boolean {
  return isVersionedUrl(url) || plainPrecomputed(url) !== undefined;
}

/**
 * The `versioned:` kvstore for a data source, with no time chosen, e.g.
 * `gs://b/layer/|versioned:` for `precomputed://gs://b/layer`. `undefined`
 * when a time cannot be chosen for it.
 */
export function versionedKvStoreUrlOf(url: string): string | undefined {
  const existing = getVersionedKvStoreUrl(url);
  if (existing !== undefined) return setVersionTimeInUrl(existing, undefined);
  const plain = plainPrecomputed(url);
  return plain === undefined
    ? undefined
    : plain.directoryUrl + "|" + formatVersionedUrlPart(undefined);
}

/**
 * Directory of the layer's files as its data source reads them, which the
 * paths in its `info` are relative to: `gs://b/layer/` from
 * `precomputed://gs://b/layer`, `gs://b/layer/|versioned:` when it is read
 * through the adapter. `undefined` when it is not a precomputed layer right in
 * such a directory, e.g. another format or inside an archive.
 */
export function layerDirectoryUrlOf(url: string): string | undefined {
  const plain = plainPrecomputed(url);
  if (plain !== undefined) return plain.directoryUrl;
  const directory = url.match(PRECOMPUTED_PATTERN)?.[1];
  return directory !== undefined && getVersionedKvStoreUrl(url) === directory
    ? kvstoreEnsureDirectoryPipelineUrl(directory)
    : undefined;
}

/**
 * Chunk URL reading `url` (a GCS/S3 directory, e.g. `gs://b/layer/8_8_40/`)
 * as it was at `time`: `gs://b/layer/8_8_40/|versioned:@<time>/`, or
 * `gs://b/layer/|versioned:@<time>/8_8_40/` when it is already read through
 * the adapter without a time. Returned unchanged without a time, when the URL
 * has its own time, and for anything that is not a plain file in such a
 * bucket (e.g. it is in an archive).
 */
export function chunkUrlAtVersionTime(
  url: string,
  time: number | undefined,
): string {
  if (time === undefined) return url;
  if (getVersionedKvStoreUrl(url) === url && !hasVersionTimeInUrl(url)) {
    return setVersionTimeInUrl(url, time);
  }
  if (!BUCKET_URL_PATTERN.test(url)) return url;
  return url + "|" + formatVersionedUrlPart(time);
}

/**
 * URL to load a data source with all of its files, metadata (`info`)
 * included, read as they were at `time`, e.g.
 * `gs://b/|versioned:@<time>/layer/|neuroglancer-precomputed:` for
 * `precomputed://gs://b/layer`. The adapter is at the bucket's root, so paths
 * like `../mesh` in `info` still work. Used when the layer's metadata at that
 * time may differ from the current one. Returned unchanged without a time,
 * when the URL has its own, or when one cannot be chosen for the source.
 */
export function dataSourceUrlAtVersionTime(
  url: string,
  time: number | undefined,
): string {
  if (time === undefined || hasVersionTimeInUrl(url)) return url;
  if (isVersionedUrl(url)) return setVersionTimeInUrl(url, time);
  const plain = plainPrecomputed(url);
  if (plain === undefined) return url;
  const { directoryUrl, fragment } = plain;
  const [, root, path] = directoryUrl.match(BUCKET_ROOT_PATTERN) ?? [
    undefined,
    directoryUrl,
    "",
  ];
  return `${root}|${formatVersionedUrlPart(time)}${path}|neuroglancer-precomputed:${fragment}`;
}
