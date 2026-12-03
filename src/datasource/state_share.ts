import { ReadableHttpKvStore } from "#src/kvstore/http/common.js";
import { joinBaseUrlAndPath } from "#src/kvstore/url.js";
import { StatusMessage } from "#src/status.js";
import {
  checkSegments,
  describeSegmentChecks,
  findLiveSegments,
  withSegmentsInLink,
} from "#src/timestamped_share/current_segments.js";
import {
  freezeLayersInState,
  liveLayerNames,
  TIMESTAMPED_SHARE_TOOLTIP,
  timestampedShareMessage,
  withoutEditSession,
} from "#src/timestamped_share/frozen_state.js";
import { findTimeFreezableLayers } from "#src/timestamped_share/time_freezable_layers.js";
import { RefCounted } from "#src/util/disposable.js";
import { bigintToStringJsonReplacer } from "#src/util/json.js";
import type { Viewer } from "#src/viewer.js";
import { makeIcon } from "#src/widget/icon.js";

type StateServer = {
  url: string;
  default?: boolean;
};

type StateServers = {
  [name: string]: StateServer;
};

declare const STATE_SERVERS: StateServers | undefined;

export const stateShareEnabled =
  typeof STATE_SERVERS !== "undefined" && Object.keys(STATE_SERVERS).length > 0;

/** Long enough to read which layers are not frozen. */
const TIMESTAMPED_MESSAGE_DURATION_MS = 15000;

/**
 * How long a timestamped link waits for buckets and graph servers, all checked
 * at once. Without an answer it is still made, and the message says so.
 *
 * Chromium allows copying only for about 5 s after the click, and the link
 * must still be saved on the state server in that time.
 */
const TIMESTAMPED_CHECKS_LIMIT_MS = 3000;

export class StateShare extends RefCounted {
  // call it a widget? no because it doesn't pop out?
  element = document.createElement("div");
  button = makeIcon({
    text: "Share",
    title: "Share State (Shift+click: timestamped share)",
  });
  timestampedButton = makeIcon({
    text: "Timestamped share",
  });
  selectStateServerElement?: HTMLSelectElement;

  constructor(viewer: Viewer) {
    super();

    if (typeof STATE_SERVERS === "undefined") {
      throw new Error(
        "Cannot construct StateSare without defining STATE_SERVERS",
      );
    }

    // The top row is `align-items: stretch`, so this wrapper stretches to the
    // (taller) row height defined by the editing topbar. Center its contents
    // vertically so the "Share" label lines up with the sibling icons (which
    // center themselves via `.neuroglancer-icon { align-self: center }`).
    this.element.style.display = "flex";
    this.element.style.alignItems = "center";

    // if more than one state server, add UI so users can select the state server to use
    if (Object.keys(STATE_SERVERS).length > 1) {
      const selectEl = document.createElement("select");
      selectEl.style.marginRight = "5px";

      this.registerDisposer(
        viewer.selectedStateServer.changed.add(() => {
          const valueFromState = viewer.selectedStateServer.value;
          if (
            Object.values(STATE_SERVERS)
              .map((s) => s.url)
              .includes(valueFromState)
          ) {
            selectEl.value = valueFromState;
          }
        }),
      );

      this.registerEventListener(selectEl, "change", () => {
        viewer.selectedStateServer.value = selectEl.value;
      });

      for (const [name, stateServer] of Object.entries(STATE_SERVERS)) {
        const option = document.createElement("option");
        option.textContent = name;
        option.value = stateServer.url;
        option.selected = !!stateServer.default;
        selectEl.appendChild(option);
      }

      this.element.appendChild(selectEl);
      this.selectStateServerElement = selectEl;
    }

    this.element.appendChild(this.button);

    // The viewer's styled hint (`fast_tooltip.ts`), not the browser's.
    this.timestampedButton.dataset.tooltip = TIMESTAMPED_SHARE_TOOLTIP;
    this.element.appendChild(this.timestampedButton);

    // Shift+Share is a shortcut for the timestamped share.
    this.registerEventListener(this.button, "click", (event: MouseEvent) => {
      if (event.shiftKey) {
        this.shareTimestamped(viewer);
      } else {
        this.share(
          viewer,
          viewer.state.toJSON(),
          "Share link copied to clipboard",
        );
      }
    });
    this.registerEventListener(this.timestampedButton, "click", () =>
      this.shareTimestamped(viewer),
    );
  }

  /**
   * Shares a copy of the state with every layer that can be frozen in time
   * pinned to now, and its segments brought up to date (TM-485). The viewer
   * itself keeps showing current data.
   */
  private shareTimestamped(viewer: Viewer) {
    // To the millisecond: a whole second would leave out edits made in it.
    const clickTime = Date.now();
    const state = viewer.state.toJSON();
    const { layerManager } = viewer;
    const liveSegments = findLiveSegments(layerManager, state);
    const limit = new AbortController();
    const limitTimer = setTimeout(
      () => limit.abort(),
      TIMESTAMPED_CHECKS_LIMIT_MS,
    );
    StatusMessage.forPromise(
      Promise.all([
        findTimeFreezableLayers(layerManager, limit.signal),
        checkSegments(liveSegments, clickTime, limit.signal),
      ])
        .then(([layers, time]) => {
          const frozen = freezeLayersInState(
            withSegmentsInLink(state, liveSegments),
            layers,
            time,
          );
          this.share(
            viewer,
            withoutEditSession(frozen.state),
            timestampedShareMessage(
              frozen.frozenLayerNames,
              time,
              liveLayerNames(frozen.state, frozen.frozenLayerNames),
              describeSegmentChecks(liveSegments),
            ),
            TIMESTAMPED_MESSAGE_DURATION_MS,
          );
        })
        .finally(() => clearTimeout(limitTimer)),
      {
        initialMessage: "Checking which layers can be frozen in time.",
        delay: true,
        errorPrefix: "Timestamped share failed: ",
      },
    );
  }

  private share(
    viewer: Viewer,
    state: unknown,
    copiedMessage: string,
    messageDurationMs?: number,
  ) {
    const selectedStateServer = this.selectStateServerElement
      ? this.selectStateServerElement.value
      : Object.values(STATE_SERVERS!)[0].url;

    const { store, path } =
      viewer.dataSourceProvider.sharedKvStoreContext.kvStoreContext.getKvStore(
        selectedStateServer,
      );

    if (!(store instanceof ReadableHttpKvStore)) {
      throw new Error(
        `Non-HTTP protocol not supported: ${selectedStateServer}`,
      );
    }

    StatusMessage.forPromise(
      store
        .fetchOkImpl(joinBaseUrlAndPath(store.baseUrl, path), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state, bigintToStringJsonReplacer),
        })
        .then((response) => response.json())
        .then((res) => {
          const stateUrlProtcol = new URL(res).protocol;
          const stateUrlWithoutProtocol = res.substring(stateUrlProtcol.length);
          const protocol = new URL(selectedStateServer).protocol;
          const link = `${window.location.origin}/#!${protocol}${stateUrlWithoutProtocol}`;
          navigator.clipboard.writeText(link).then(
            () => {
              StatusMessage.showTemporaryMessage(
                copiedMessage,
                messageDurationMs,
              );
            },
            () => {
              StatusMessage.showTemporaryMessage(
                "The share link was created but could not be copied to the clipboard. Try again.",
                8000,
              );
            },
          );
        })
        .catch(() => {
          StatusMessage.showTemporaryMessage(
            "Could not access state server.",
            4000,
          );
        }),
      {
        initialMessage: `Posting state to ${selectedStateServer}.`,
        delay: true,
        errorPrefix: "",
      },
    );
  }

  disposed() {
    this.element.remove();
    super.disposed();
  }
}
