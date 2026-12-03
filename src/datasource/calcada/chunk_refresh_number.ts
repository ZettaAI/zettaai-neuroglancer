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
 * How many times any Calcada layer on the page refreshed its chunks: `_g` in
 * chunk requests (TM-485). It keeps the browser from reusing a redirect it
 * cached before an edit. One number for the whole page, because the same
 * chunk can be requested by several groups and through several addresses; a
 * number per group or per data source could repeat an old url.
 *
 * 0 until the first refresh (`_g` is then left out), and it only grows.
 */
let refreshNumber = 0;

export function currentChunkRefreshNumber() {
  return refreshNumber;
}

export function startNextChunkRefresh() {
  ++refreshNumber;
}
