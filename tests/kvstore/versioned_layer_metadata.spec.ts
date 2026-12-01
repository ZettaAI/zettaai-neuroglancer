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
 * The metadata files a segmentation layer reads besides its own `info`, in a
 * bucket with object versioning (TM-485).
 */

import "#src/kvstore/gcs/register.js";
import "#src/kvstore/http/register_frontend.js";
import "#src/kvstore/versioned/register.js";
import { http, HttpResponse } from "msw";
import { beforeAll, describe, expect, test } from "vitest";
import "#src/datasource/precomputed/register_default.js";
import {
  chunkUrlAtVersionTime,
  dataSourceUrlAtVersionTime,
} from "#src/kvstore/versioned/url.js";
import { metadataLoadTimeFor } from "#src/layer/metadata_at_version_time.js";
import { dataSourceProviderFixture } from "#tests/fixtures/datasource_provider.js";
import {
  createBucket,
  deleteObject,
  fakeGcsServerFixture,
  writeObject,
} from "#tests/fixtures/fake_gcs_server.js";
import { mswFixture } from "#tests/fixtures/msw";
import { sharedKvStoreContextFixture } from "#tests/fixtures/shared_kvstore_context.js";

const msw = mswFixture();
const fakeGcsServer = fakeGcsServerFixture(msw);
const sharedKvStoreContext = sharedKvStoreContextFixture();
const dataSourceProvider = dataSourceProviderFixture(sharedKvStoreContext);

const BUCKET = "layer-metadata";

/** Each part of a segmentation that has an `info` of its own, and its folder. */
const PARTS = {
  mesh: "mesh",
  skeletons: "skeletons",
  segment_properties: "properties",
};

const INFO = JSON.stringify({ type: "segmentation", scales: [], ...PARTS });

/** A segmentation whose skeletons are in a folder next to its own. */
function volumeInfo(size: number) {
  return JSON.stringify({
    "@type": "neuroglancer_multiscale_volume",
    type: "segmentation",
    data_type: "uint64",
    num_channels: 1,
    skeletons: "../skeletons_beside",
    scales: [
      {
        key: "8_8_8",
        size: [size, size, size],
        resolution: [8, 8, 8],
        chunk_sizes: [[64, 64, 64]],
        encoding: "raw",
        voxel_offset: [0, 0, 0],
      },
    ],
  });
}

function skeletonInfo(scale: number) {
  return JSON.stringify({
    "@type": "neuroglancer_skeletons",
    transform: [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0],
    vertex_attributes: [],
  });
}

let timeBefore: number;
let timeAfter: number;

async function pause() {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

function write(path: string, content: string) {
  return writeObject(fakeGcsServer, BUCKET, path, content);
}

beforeAll(async () => {
  await createBucket(fakeGcsServer, BUCKET, undefined, { versioning: true });
  const layers = [
    "unchanged",
    "added",
    "removed",
    "refused",
    "dataset/outside",
  ].concat(Object.keys(PARTS).map((part) => `changed_${part}`));
  for (const layer of layers) {
    await write(
      `${layer}/info`,
      layer === "dataset/outside"
        ? INFO.replace('"mesh":"mesh"', '"mesh":"../shared_mesh"')
        : INFO,
    );
    for (const folder of Object.values(PARTS)) {
      if (layer === "added" && folder === "mesh") continue;
      await write(`${layer}/${folder}/info`, `${folder}-v1`);
    }
  }
  await write("dataset/shared_mesh/info", "mesh-v1");
  await write("legacy/info", INFO);
  await write("dataset/volume/info", volumeInfo(64));
  await write("dataset/skeletons_beside/info", skeletonInfo(1));
  await write("typed_mesh/info", "mesh-v1");
  await write("image.zarr/zarr.json", "zarr-v1");
  await write("changed_info/info", INFO);
  await write("unreadable/info", "not json");
  await write("unchanged/8_8_8/chunk", "chunk-v1");
  await pause();
  timeBefore = Date.now();
  await pause();
  for (const [part, folder] of Object.entries(PARTS)) {
    await write(`changed_${part}/${folder}/info`, `${folder}-v2`);
  }
  await write("dataset/shared_mesh/info", "mesh-v2");
  await write("added/mesh/info", "mesh-v1");
  await write("dataset/skeletons_beside/info", skeletonInfo(2));
  await write("typed_mesh/info", "mesh-v2");
  await write("changed_info/info", `${INFO} `);
  await deleteObject(fakeGcsServer, BUCKET, "removed/mesh/info");
  await write("unchanged/8_8_8/chunk", "chunk-v2");
  await pause();
  timeAfter = Date.now();
});

async function loadTime(url: string, time: number | undefined) {
  const { kvStoreContext } = await sharedKvStoreContext();
  return metadataLoadTimeFor(kvStoreContext, url, time);
}

/** The ways to write the url of one layer, with no time in it. */
function urlsOf(layer: string) {
  return [
    `precomputed://gs://${BUCKET}/${layer}`,
    `gs://${BUCKET}/${layer}/|neuroglancer-precomputed:`,
    `gs://${BUCKET}/${layer}/|versioned:|neuroglancer-precomputed:`,
    `gs://${BUCKET}/|versioned:${layer}|neuroglancer-precomputed:`,
    `gs://${BUCKET}/|versioned:${layer}/|neuroglancer-precomputed:`,
  ];
}

describe("a layer whose own info did not change", () => {
  test.each([
    ...Object.keys(PARTS).map((part) => `changed_${part}`),
    "added",
    "removed",
  ])("%s: is loaded at the chosen time", async (layer) => {
    for (const url of urlsOf(layer)) {
      expect(await loadTime(url, timeBefore), url).toBe(timeBefore);
      expect(await loadTime(url, timeAfter), url).toBeUndefined();
    }
  });

  test("a mesh next to the layer's folder counts too", async () => {
    const url = `precomputed://gs://${BUCKET}/dataset/outside`;
    expect(await loadTime(url, timeBefore)).toBe(timeBefore);
    expect(await loadTime(url, timeAfter)).toBeUndefined();
  });

  test.each(["unchanged", "legacy", "unreadable"])(
    "%s: keeps the loaded data source",
    async (layer) => {
      for (const url of urlsOf(layer)) {
        expect(await loadTime(url, timeBefore), url).toBeUndefined();
      }
    },
  );
});

test("a time written in the url is never replaced", async () => {
  expect(
    await loadTime(`precomputed://gs://${BUCKET}/changed_info`, timeBefore),
  ).toBe(timeBefore);
  const pinned = `gs://${BUCKET}/changed_info/|versioned:@2026-01-01T00:00:00Z/|neuroglancer-precomputed:`;
  expect(await loadTime(pinned, timeBefore)).toBeUndefined();
});

test("a part that cannot be read is an error, not an unchanged part", async () => {
  (await msw()).use(
    http.get("https://storage.googleapis.com/storage/v1/b/:bucket/o", (info) =>
      new URL(info.request.url).searchParams.get("prefix") ===
      "refused/skeletons/info"
        ? new HttpResponse(null, { status: 403 })
        : undefined,
    ),
  );
  await expect(
    loadTime(`precomputed://gs://${BUCKET}/refused`, timeBefore),
  ).rejects.toThrow("No permission to list object versions");
});

test("chunks of a layer read through `versioned:` are read at the time", async () => {
  const { kvStoreContext } = await sharedKvStoreContext();
  for (const layerUrl of [
    `gs://${BUCKET}/unchanged/`,
    `gs://${BUCKET}/unchanged/|versioned:`,
    `gs://${BUCKET}/|versioned:unchanged/`,
  ]) {
    const scaleUrl = `${kvStoreContext.resolveRelativePath(layerUrl, "8_8_8")}/`;
    const atTime = async (time: number | undefined) => {
      const url = `${chunkUrlAtVersionTime(scaleUrl, time)}chunk`;
      return (await kvStoreContext.read(url))?.response.text();
    };
    expect(await atTime(timeBefore), layerUrl).toBe("chunk-v1");
    expect(await atTime(timeAfter), layerUrl).toBe("chunk-v2");
    expect(await atTime(undefined), layerUrl).toBe("chunk-v2");
  }
});

test.each([
  `gs://${BUCKET}/image.zarr/|versioned:|zarr3:`,
  `gs://${BUCKET}/|versioned:data.zip|zip:unchanged/|neuroglancer-precomputed:`,
  `precomputed://gs://${BUCKET}/no_such_layer`,
])(
  "%s: nothing to compare, so everything is loaded at the time",
  async (url) => {
    expect(await loadTime(url, timeBefore)).toBe(timeBefore);
  },
);

test.each([
  `precomputed://gs://${BUCKET}/typed_mesh#type=mesh`,
  `gs://${BUCKET}/typed_mesh/|neuroglancer-precomputed:#type=mesh`,
])("%s: its own info is compared", async (url) => {
  expect(await loadTime(url, timeBefore)).toBe(timeBefore);
  expect(await loadTime(url, timeAfter)).toBeUndefined();
  expect(dataSourceUrlAtVersionTime(url, Date.UTC(2026, 10, 10))).toBe(
    `gs://${BUCKET}/|versioned:@2026-11-10T00:00:00Z/typed_mesh/|neuroglancer-precomputed:#type=mesh`,
  );
});

test("a layer whose skeletons are beside its folder loads at the time", async () => {
  const url = `precomputed://gs://${BUCKET}/dataset/volume`;
  expect(await loadTime(url, timeBefore)).toBe(timeBefore);
  const provider = await dataSourceProvider();
  const skeletonScale = async (time: number) => {
    const { subsources } = await provider.get({
      url: dataSourceUrlAtVersionTime(url, time),
      globalCoordinateSpace: undefined as any,
      transform: undefined,
    });
    const skeletons = subsources.find(({ id }) => id === "skeletons")!;
    return skeletons.subsourceToModelSubspaceTransform![0] * 8;
  };
  expect(await skeletonScale(timeBefore)).toBe(1);
  expect(await skeletonScale(timeAfter)).toBe(2);
});

test("an archive read through `versioned:` is not read at two times", () => {
  const url = `gs://${BUCKET}/|versioned:data.zip|zip:unchanged/8_8_8/`;
  expect(chunkUrlAtVersionTime(url, timeBefore)).toBe(url);
});
