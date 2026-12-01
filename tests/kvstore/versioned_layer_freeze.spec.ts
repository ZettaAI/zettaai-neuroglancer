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

/** Which bucket layers a timestamped link may freeze (TM-485). */

import "#src/kvstore/gcs/register.js";
import "#src/kvstore/http/register_frontend.js";
import "#src/kvstore/versioned/register.js";
import { http, HttpResponse } from "msw";
import { beforeAll, beforeEach, expect, test } from "vitest";
import type { UserLayer } from "#src/layer/index.js";
import { canViewLayerAtVersionTime } from "#src/layer/version_time_control.js";
import {
  createBucket,
  fakeGcsServerFixture,
  writeObject,
} from "#tests/fixtures/fake_gcs_server.js";
import { mswFixture } from "#tests/fixtures/msw";
import { sharedKvStoreContextFixture } from "#tests/fixtures/shared_kvstore_context.js";

const msw = mswFixture();
const fakeGcsServer = fakeGcsServerFixture(msw);
const sharedKvStoreContext = sharedKvStoreContextFixture();

const BUCKET = "layer-freeze";
const FIRST = `precomputed://gs://${BUCKET}/first`;
const SECOND = `precomputed://gs://${BUCKET}/second`;
const INSIDE = `gs://${BUCKET}/|versioned:second/|neuroglancer-precomputed:`;
const REFUSED = "precomputed://gs://refused/layer";
const MISSING = `precomputed://gs://${BUCKET}/missing`;
const PINNED = `gs://${BUCKET}/first/|versioned:@2026-01-01T00:00:00Z/|neuroglancer-precomputed:`;
const LOCAL = "local://annotations";
const NO_HISTORY = "precomputed://https://example.com/layer";
const OTHER_FORMAT = `gs://${BUCKET}/image.zarr/|zarr3:`;

beforeAll(async () => {
  await createBucket(fakeGcsServer, BUCKET, undefined, { versioning: true });
  for (const layer of ["first", "second"]) {
    await writeObject(fakeGcsServer, BUCKET, `${layer}/info`, "{}");
  }
});

beforeEach(async () => {
  (await msw()).use(
    http.get(
      "https://storage.googleapis.com/storage/v1/b/refused/o",
      () => new HttpResponse(null, { status: 403 }),
    ),
  );
});

async function canFreeze(urls: string[]) {
  const layer = {
    dataSources: urls.map((url) => ({ spec: { url } })),
    manager: {
      dataSourceProviderRegistry: {
        sharedKvStoreContext: await sharedKvStoreContext(),
      },
    },
  };
  return canViewLayerAtVersionTime(layer as unknown as UserLayer);
}

test.each([
  { name: "one source", urls: [FIRST] },
  { name: "a folder inside `versioned:`", urls: [INSIDE] },
  { name: "every source has history", urls: [FIRST, SECOND] },
  { name: "with data saved in the layer", urls: [FIRST, LOCAL] },
  { name: "an empty source row", urls: [FIRST, ""] },
  { name: "every url has its time", urls: [PINNED, PINNED, LOCAL] },
])("frozen: $name", async ({ urls }) => {
  expect(await canFreeze(urls)).toBe(true);
});

test.each([
  { name: "versions may not be listed", urls: [REFUSED] },
  { name: "only the first source has history", urls: [FIRST, REFUSED] },
  { name: "only the second source has history", urls: [MISSING, FIRST] },
  { name: "a source outside a bucket", urls: [FIRST, NO_HISTORY] },
  { name: "a format with no past reads", urls: [FIRST, OTHER_FORMAT] },
  { name: "only one url has a time", urls: [PINNED, SECOND] },
  { name: "a time, and a source outside a bucket", urls: [PINNED, NO_HISTORY] },
  { name: "nothing but data saved in the layer", urls: [LOCAL] },
  { name: "no source", urls: [""] },
])("stays live: $name", async ({ urls }) => {
  expect(await canFreeze(urls)).toBe(false);
});
