/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/** An edit session never opens on past data (TM-485). */

import { EditSession, layerId, Resolution } from "@zettaai/edit-session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coordinateSpaceFromJson } from "#src/coordinate_transform.js";
import type { EditSessionIntent } from "#src/editing/edit_session_host.js";
import { EditSessionHost } from "#src/editing/edit_session_host.js";
import { StatusMessage } from "#src/status.js";
import { createFakeViewer } from "#tests/editing/fakes/fake_viewer.js";

vi.hoisted(() => {
  // Read by the shader code when its module loads.
  (globalThis as any).WebGL2RenderingContext ??= {
    UNSIGNED_BYTE: 0x1401,
    BYTE: 0x1400,
    UNSIGNED_SHORT: 0x1403,
    SHORT: 0x1402,
    FLOAT: 0x1406,
    INT: 0x1404,
    UNSIGNED_INT: 0x1405,
  };
});

const CURRENT_URL = "precomputed://gs://bucket/layer";
const PAST_URL =
  "gs://bucket/layer/|versioned:@2026-11-10T12:00:00Z/|neuroglancer-precomputed:";
const RESOLUTION = Resolution.from([8, 8, 40]);
const LAYERS = [
  { layerId: layerId("target"), resolutions: [RESOLUTION], writable: true },
  { layerId: layerId("reference"), resolutions: [RESOLUTION], writable: false },
];
const DIMENSIONS = { x: [8e-9, "m"], y: [8e-9, "m"], z: [4e-8, "m"] };

function intent(): EditSessionIntent {
  return {
    layers: LAYERS,
    region: { lo: [0, 0, 0], hi: [16, 16, 16], dimensions: DIMENSIONS as any },
  };
}

function config() {
  return {
    bboxVoxelCoords: [0, 0, 0, 16, 16, 16] as any,
    regionSpace: coordinateSpaceFromJson(DIMENSIONS),
    layers: LAYERS,
  };
}

function fakeLayer(url = CURRENT_URL) {
  return {
    layer: {
      dataSources: [{ spec: { url } }],
      versionTime: { value: undefined as number | undefined },
    },
  };
}

describe("a session over past data", () => {
  let host: EditSessionHost;
  let layers: Record<string, ReturnType<typeof fakeLayer>>;
  let open: ReturnType<typeof vi.spyOn>;
  let message: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    layers = { target: fakeLayer(), reference: fakeLayer() };
    const viewer = createFakeViewer();
    Object.assign(viewer.layerManager, {
      getLayerByName: (name: string) => layers[name],
    });
    host = new EditSessionHost(viewer);
    open = vi.spyOn(EditSession, "open");
    message = vi
      .spyOn(StatusMessage, "showTemporaryMessage")
      .mockReturnValue(undefined as any);
    vi.spyOn(host as any, "historyPolicyFor").mockResolvedValue(undefined);
  });

  afterEach(() => {
    host.dispose();
    vi.restoreAllMocks();
  });

  const PAST = [
    {
      what: "a chosen time",
      makePast: (name: string) => {
        layers[name].layer.versionTime.value = 1000;
      },
    },
    {
      what: "a versioned url",
      makePast: (name: string) => {
        layers[name] = fakeLayer(PAST_URL);
      },
    },
  ];

  describe.each(["target", "reference"])("on the %s layer", (name) => {
    it.each(PAST)("is not opened: $what", async ({ makePast }) => {
      makePast(name);
      await expect(host.openSession(config())).rejects.toThrow(name);
      expect(open).not.toHaveBeenCalled();
      expect(host.activeSession.value).toBeUndefined();
    });

    it.each(PAST)(
      "is not restored, and its record is kept: $what",
      async ({ makePast }) => {
        makePast(name);
        const saved = intent();
        host.state.value.value = saved;
        await host.tryRestoreFromState();
        expect(open).not.toHaveBeenCalled();
        expect(host.state.value.value).toBe(saved);
        expect(message.mock.calls.flat().join(" ")).toContain(name);
      },
    );
  });

  it("is not restored when the time appears while its layers load", async () => {
    const saved = intent();
    vi.spyOn(
      host.layerMetadataSource,
      "waitForVolumetricReady",
    ).mockImplementation(async () => {
      layers.target.layer.versionTime.value = 1000;
      throw new Error("reloading");
    });
    host.state.value.value = saved;
    await host.tryRestoreFromState();
    expect(open).not.toHaveBeenCalled();
    expect(host.state.value.value).toBe(saved);
  });

  it("is not opened when the time appears just before opening", async () => {
    vi.spyOn(host as any, "historyPolicyFor").mockImplementation(async () => {
      layers.target.layer.versionTime.value = 1000;
    });
    await expect(host.openSession(config())).rejects.toThrow("target");
    expect(open).not.toHaveBeenCalled();
  });

  it("is discarded when the time appears while it opens", async () => {
    const discard = vi.fn(async () => {});
    open.mockImplementation((async () => {
      layers.target.layer.versionTime.value = 1000;
      return { discard };
    }) as any);
    await expect(host.openSession(config())).rejects.toThrow("target");
    expect(discard).toHaveBeenCalledTimes(1);
    expect(host.activeSession.value).toBeUndefined();
    expect((host as any).chunkSource.writableLayerIds.size).toBe(0);
  });

  it("current data still reaches EditSession.open", async () => {
    open.mockRejectedValue(new Error("reached"));
    await expect(host.openSession(config())).rejects.toThrow("reached");
  });

  it("any other restore failure still clears the record", async () => {
    vi.spyOn(
      host.layerMetadataSource,
      "waitForVolumetricReady",
    ).mockRejectedValue(new Error("gone"));
    host.state.value.value = intent();
    await host.tryRestoreFromState();
    expect(host.state.value.value).toBeNull();
  });

  describe("saving", () => {
    const CHUNK = {
      layerId: layerId("target"),
      resolution: RESOLUTION,
      chunkId: "0,0,0",
      chunkCoord: [0, 0, 0],
      contentRef: "ref",
      bytes: new Uint8Array(1),
    };
    let write: ReturnType<typeof vi.fn>;
    let internals: any;

    beforeEach(() => {
      internals = host as any;
      write = vi.fn(async () => ({
        overall: "succeeded",
        outcomes: [{ status: "succeeded", layerId: CHUNK.layerId }],
      }));
      internals.saveTarget.save = write;
      internals.sessionRegions = { sessionId: "session" };
      vi.spyOn(internals.saveTarget, "withSessionRegions").mockImplementation(((
        _regions: unknown,
        save: () => unknown,
      ) => save()) as any);
      vi.spyOn(internals, "verifySavedChunks").mockResolvedValue(undefined);
      vi.spyOn(internals, "reloadLoadedChunks").mockReturnValue(undefined);
    });

    describe("edits committed before the session was closed", () => {
      beforeEach(() => {
        vi.spyOn(internals.commitTarget, "layerChunks").mockReturnValue([
          CHUNK,
        ]);
        internals.committedRegions.set(CHUNK.layerId, { sessionId: "session" });
        vi.spyOn(internals, "resetLayer").mockReturnValue(undefined);
      });

      it.each(PAST)(
        "are not written, and kept: $what",
        async ({ makePast }) => {
          makePast("target");
          const result = await host.saveCommitted([CHUNK.layerId]);
          expect(write).not.toHaveBeenCalled();
          expect(internals.resetLayer).not.toHaveBeenCalled();
          expect(result.outcomes[0]).toMatchObject({
            status: "failed",
            error: { message: expect.stringMatching(/Not saved.*target/) },
          });
        },
      );

      it("are written on current data", async () => {
        await host.saveCommitted([CHUNK.layerId]);
        expect(write).toHaveBeenCalledTimes(1);
        expect(internals.resetLayer).toHaveBeenCalledTimes(1);
      });

      it("are written when only another layer is in the past", async () => {
        layers.reference.layer.versionTime.value = 1000;
        await host.saveCommitted([CHUNK.layerId]);
        expect(write).toHaveBeenCalledTimes(1);
      });
    });

    describe("a save that has to be sent again", () => {
      beforeEach(() => {
        internals.unconfirmedChunks.set("chunk", CHUNK);
      });

      it.each(PAST)("is not sent, and kept: $what", async ({ makePast }) => {
        makePast("target");
        await expect(host.retryUnconfirmedSaves()).rejects.toThrow(
          /Not saved.*target/,
        );
        expect(write).not.toHaveBeenCalled();
        expect(host.hasUnconfirmedSaves()).toBe(true);
        expect(host.saveInProgress.value).toBe(false);
      });

      it("is sent on current data", async () => {
        await host.retryUnconfirmedSaves();
        expect(write).toHaveBeenCalledTimes(1);
      });
    });

    describe("the open session", () => {
      let save: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        save = vi.fn(async () => ({ overall: "succeeded", outcomes: [] }));
        internals.activeSession.value = {
          config: { layers: LAYERS },
          save,
          discard: async () => {},
          overlay: { differingSlots: () => [] },
          dirty: {
            isDirty: () => true,
            getDirtyChunks: () => new Set(),
            getLayerVersion: () => 0,
          },
        };
        vi.spyOn(internals, "planOwnedWrites").mockResolvedValue([]);
      });

      afterEach(() => {
        internals.activeSession.value = undefined;
      });

      const saveActive = () =>
        host.saveActive([CHUNK.layerId], undefined, "just-merged");

      it.each(PAST)("is not written: $what", async ({ makePast }) => {
        makePast("target");
        await expect(saveActive()).rejects.toThrow(/Not saved.*target/);
        expect(save).not.toHaveBeenCalled();
        expect(host.saveInProgress.value).toBe(false);
      });

      it("is not written when the time appears while the save is prepared", async () => {
        vi.spyOn(internals, "planOwnedWrites").mockImplementation(async () => {
          layers.target.layer.versionTime.value = 1000;
          return [];
        });
        await expect(saveActive()).rejects.toThrow(/Not saved.*target/);
        expect(save).not.toHaveBeenCalled();
      });

      it("is written on current data", async () => {
        await saveActive();
        expect(save).toHaveBeenCalledTimes(1);
      });
    });
  });
});
