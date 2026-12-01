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
 * Which view of the graph a LUT (base segment -> root) belongs to (TM-485).
 * Used by the page and by the chunk worker.
 */
export interface LutView {
  /** `GraphView.lutRevision` of the group that shows it. */
  readonly lutRevision: number;
  readonly branchId: number;
  /** Epoch milliseconds; unset or 0 = latest. */
  readonly timestamp: number | undefined;
}

export function isLiveView({ timestamp }: Pick<LutView, "timestamp">) {
  return (timestamp ?? 0) === 0;
}

/** Whether a LUT read for `read` may fill the LUT shown for `shown`. */
export function sameLutView(read: LutView, shown: LutView) {
  return (
    read.lutRevision === shown.lutRevision &&
    read.branchId === shown.branchId &&
    (read.timestamp ?? 0) === (shown.timestamp ?? 0)
  );
}
