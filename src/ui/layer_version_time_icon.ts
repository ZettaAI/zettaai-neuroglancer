/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

import { isSessionLayer } from "#src/editing/adapters/session_layer_structure_lock.js";
import type { ManagedUserLayer } from "#src/layer/index.js";
import { StatusMessage } from "#src/status.js";
import type { RefCounted } from "#src/util/disposable.js";
import { makeIcon } from "#src/widget/icon.js";

/**
 * The clock on a layer's tab while its "Version history" time is a past one
 * (TM-485), like the clock of a segmentation graph's time. Its tooltip is the
 * time; a click returns the layer to current data.
 */
export function makeLayerVersionTimeIcon(
  managedLayer: ManagedUserLayer,
  owner: RefCounted,
): HTMLElement {
  const icon = makeIcon({
    text: "🕘",
    onClick: (event) => {
      // A click on the tab itself hides the layer.
      event.stopPropagation();
      const { layer } = managedLayer;
      if (layer === null) return;
      if (isSessionLayer(managedLayer)) {
        StatusMessage.showTemporaryMessage(
          "Cannot change time: layer is locked by the active edit session.",
          4000,
        );
        return;
      }
      layer.versionTime.value = undefined;
    },
  });
  const update = () => {
    const time = managedLayer.layer?.versionTime.value;
    icon.style.display = time === undefined ? "none" : "";
    icon.title =
      time === undefined
        ? ""
        : `Bucket version: ${new Date(time)}.\nClick to return to current data.`;
  };
  update();
  // Also dispatched when the layer's version time changes.
  owner.registerDisposer(managedLayer.layerChanged.add(update));
  return icon;
}
