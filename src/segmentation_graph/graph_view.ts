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
 * The view of the segmentation graph shown by one group of linked layers
 * (TM-485). Each render layer passes its group's view to `getSources`, so
 * layers read their own group's time even when they share a data source.
 */

import type { WatchableValueInterface } from "#src/trackable_value.js";

export interface GraphView {
  /** Time to read the graph at (epoch milliseconds); unset = latest. */
  readonly timestamp: number | undefined;
  /**
   * Changes whenever the group's LUT (base segment -> root) is cleared or
   * replaced, and is never the same for two groups. Part of the chunk source
   * key: the LUT is filled as chunks arrive, so an emptied LUT needs chunks
   * that were not cached before. Starts at 1; 0 means "no group".
   */
  readonly lutRevision: number;
  /** Changes only when the group's time or branch does. */
  readonly viewChange: number;
}

let lastLutRevision = 0;

/** Keeps the `GraphView` of one group; only its timestamp is saved. */
export class GroupGraphView {
  private lutRevision = ++lastLutRevision;
  private viewChange = 0;

  constructor(private timestamp: WatchableValueInterface<number | undefined>) {
    timestamp.changed.add(() => this.noteViewChange());
  }

  get value(): GraphView {
    const { lutRevision, viewChange } = this;
    return { timestamp: this.timestamp.value, lutRevision, viewChange };
  }

  /** The group's LUT was cleared or replaced. */
  noteLutReset() {
    this.lutRevision = ++lastLutRevision;
  }

  /** The group's time or branch changed. */
  noteViewChange() {
    ++this.viewChange;
  }
}
