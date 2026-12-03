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
 * Segments another user edited since this page was loaded (TM-485): the page
 * does not know, so a timestamped link must not save their old ids with a time
 * at which they no longer exist. The layers are real; every server is fake.
 */

import "#src/datasource/graphene/register_default.js";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { StateShare } from "#src/datasource/state_share.js";
import { StatusMessage } from "#src/status.js";
import type { Viewer } from "#src/viewer.js";
import {
  calcadaInfo,
  calcadaUrl,
  precomputedUrl,
  segmentationLayersFixture,
} from "#tests/fixtures/segmentation_layers.js";

vi.hoisted(() => {
  (globalThis as any).STATE_SERVERS = {
    fake: { url: "https://segmentation.test/state" },
  };
});

/** Layers whose bucket never says whether its versions can be listed. */
const silentBuckets = vi.hoisted(() => new Set<string>());

vi.mock("#src/layer/version_time_control.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canViewLayerAtVersionTime: (layer: { managedLayer: { name: string } }) =>
    silentBuckets.has(layer.managedLayer.name)
      ? new Promise(() => {})
      : Promise.resolve(false),
}));

const CLICKED_AT = Date.UTC(2026, 10, 27, 10, 15, 3) + 900;
const CHOSEN_BEFORE = Date.UTC(2026, 9, 1);
const LIMIT_MS = 3000;
const GRAPHENE_URL =
  "graphene://https://segmentation.test/segmentation/table/pychunkedgraph";

/** What a fake server is asked, and the link's answer to it. */
interface RootsQuestion {
  table: string;
  branch: string | null;
  roots: string[];
}

type RootsAnswer = Record<string, string[]>;

const posted: any[] = [];
const questions: RootsQuestion[] = [];
let answerLatestRoots: (
  question: RootsQuestion,
) => RootsAnswer | Promise<Response>;
let answerIsLatest: (roots: string[]) => boolean[] | Promise<Response>;

function respond<T>(
  answer: T | Promise<Response>,
  body: (answer: T) => object,
) {
  return answer instanceof Promise
    ? answer
    : Promise.resolve(Response.json(body(answer)));
}

const layers = segmentationLayersFixture({
  override: (url, init) => {
    const { pathname } = url;
    if (pathname === "/state") {
      posted.push(JSON.parse(init!.body as string));
      return Promise.resolve(
        Response.json("https://segmentation.test/state/1"),
      );
    }
    if (pathname.endsWith("/table/pychunkedgraph/info")) {
      return Promise.resolve(Response.json(calcadaInfo("pychunkedgraph")));
    }
    if (pathname.endsWith("/latest_roots") && !pathname.includes("is_")) {
      const question = {
        table: pathname.split("/").at(-2)!,
        branch: url.searchParams.get("branch_id"),
        roots: JSON.parse(init!.body as string).root_ids,
      };
      questions.push(question);
      return respond(answerLatestRoots(question), (roots) => ({ roots }));
    }
    if (pathname.endsWith("/pychunkedgraph/is_latest_roots")) {
      return respond(
        answerIsLatest(JSON.parse(init!.body as string).node_ids),
        (is_latest) => ({ is_latest }),
      );
    }
    return undefined;
  },
});

/** Every root is current, but for those in `edited`. */
function currentBut(edited: RootsAnswer) {
  return ({ roots }: RootsQuestion): RootsAnswer =>
    Object.fromEntries(roots.map((root) => [root, edited[root] ?? [root]]));
}

const never = () => new Promise<Response>(() => {});
const notFound = () => Promise.resolve(new Response(null, { status: 404 }));

let messages: string[];
let share: StateShare | undefined;
let now: number;

beforeEach(() => {
  posted.length = 0;
  messages = [];
  silentBuckets.clear();
  now = CLICKED_AT;
  answerLatestRoots = currentBut({});
  answerIsLatest = (roots) => roots.map(() => true);
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.spyOn(StatusMessage, "showTemporaryMessage").mockImplementation(
    (message: string) => {
      messages.push(message);
      return undefined as any;
    },
  );
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: () => Promise.resolve() },
  });
});

afterEach(() => {
  share?.dispose();
  share = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (navigator as any).clipboard;
});

/** Opens a page, then lets its servers answer as they will at the click. */
async function openPage(
  specs: { name: string; [property: string]: unknown }[],
) {
  await layers().open(specs);
  // Let what opening the layers asks for end first.
  await new Promise((resolve) => setTimeout(resolve, 20));
  messages.length = 0;
  questions.length = 0;
  const { list } = layers();
  share = new StateShare({
    layerManager: list.layerManager,
    dataSourceProvider: list.dataSourceProviderRegistry,
    state: { toJSON: () => ({ layers: list.toJSON() }) },
  } as unknown as Viewer);
}

function click() {
  share!.timestampedButton.dispatchEvent(new MouseEvent("click"));
}

function sharedLayer(name: string) {
  expect(posted).toHaveLength(1);
  return posted[0].layers.find(
    (layer: { name: string }) => layer.name === name,
  );
}

async function clickAndWait() {
  click();
  await vi.waitFor(() => expect(messages).toHaveLength(1));
}

const calcada = (segments: string[], more: object = {}) => ({
  name: "calcada",
  source: calcadaUrl("graph"),
  segments,
  ...more,
});

const graphene = (segments: string[], more: object = {}) => ({
  name: "graphene",
  source: GRAPHENE_URL,
  segments,
  ...more,
});

describe("Calcada", () => {
  test("current segments keep the exact time of the click", async () => {
    await openPage([calcada(["100", "!101"])]);
    answerLatestRoots = (question) => {
      now = CLICKED_AT + 300;
      return currentBut({})(question);
    };
    await clickAndWait();
    expect(sharedLayer("calcada").segments).toEqual(["100", "!101"]);
    expect(sharedLayer("calcada").timestamp).toBe(CLICKED_AT);
    expect(questions).toEqual([
      { table: "graph", branch: null, roots: ["100", "101"] },
    ]);
    expect(messages[0]).not.toMatch(/segment\(s\)|reload/i);
  });

  test("a merged segment is replaced, at a time after the answer", async () => {
    await openPage([
      calcada(["100", "!101"]),
      { name: "second", source: calcadaUrl("second"), segments: ["7"] },
    ]);
    answerLatestRoots = (question) => {
      now += 100;
      return currentBut({ 100: ["200"] })(question);
    };
    await clickAndWait();
    // Two questions (+100 each), then the time is taken, then both again.
    expect(sharedLayer("calcada").segments).toEqual(["200", "!101"]);
    expect(sharedLayer("calcada").timestamp).toBe(CLICKED_AT + 200);
    expect(sharedLayer("second").timestamp).toBe(CLICKED_AT + 200);
    expect(questions.map(({ table, roots }) => [table, roots])).toEqual([
      ["graph", ["100", "101"]],
      ["second", ["7"]],
      ["graph", ["200", "101"]],
      ["second", ["7"]],
    ]);
    expect(messages[0]).toMatch(/updated in the link: 1 segment\(s\)/i);
    expect(messages[0]).toMatch(/reload/i);
  });

  test("a split segment becomes all its parts, hidden ones stay hidden", async () => {
    await openPage([calcada(["100", "!101"])]);
    answerLatestRoots = currentBut({ 100: ["1", "2"], 101: ["2", "3"] });
    await clickAndWait();
    // 2 comes from both: it is shown, as the visible one was.
    expect(sharedLayer("calcada").segments).toEqual(["1", "2", "!3"]);
  });

  test("a segment edited again during the check is followed further", async () => {
    await openPage([calcada(["100"])]);
    const answers: RootsAnswer[] = [
      { 100: ["200"] },
      { 200: ["300"] },
      { 300: ["300"] },
    ];
    answerLatestRoots = () => {
      now += 100;
      return answers.shift()!;
    };
    await clickAndWait();
    expect(sharedLayer("calcada").segments).toEqual(["300"]);
    expect(sharedLayer("calcada").timestamp).toBe(CLICKED_AT + 200);
    expect(messages[0]).toMatch(/updated in the link: 1 segment\(s\)/i);
    expect(messages[0]).not.toMatch(/could not be confirmed/i);
  });

  test("a segment the server does not find stays, and the message names it", async () => {
    await openPage([calcada(["100", "!101", "102"])]);
    answerLatestRoots = (question) => {
      now = CLICKED_AT + 300;
      return currentBut({ 100: [], 101: [] })(question);
    };
    await clickAndWait();
    expect(sharedLayer("calcada").segments).toEqual(["100", "!101", "102"]);
    expect(sharedLayer("calcada").timestamp).toBe(CLICKED_AT);
    expect(questions).toHaveLength(1);
    expect(messages[0]).toMatch(
      /did not find these segments in calcada: 100, 101\./i,
    );
    expect(messages[0]).toMatch(/share again/i);
    // Nothing shows that they are gone, or that the page is old.
    expect(messages[0]).not.toMatch(/no longer exist|removed|reload/i);
  });

  test("a new segment the server does not find yet stays", async () => {
    await openPage([calcada(["100"])]);
    answerLatestRoots = (question) => {
      now += 100;
      return currentBut({ 100: ["200"], 200: [] })(question);
    };
    await clickAndWait();
    expect(sharedLayer("calcada").segments).toEqual(["200"]);
    expect(sharedLayer("calcada").timestamp).toBe(CLICKED_AT + 100);
    expect(messages[0]).toMatch(/updated in the link: 1 segment\(s\)/i);
    expect(messages[0]).toMatch(
      /did not find these segments in calcada: 200\./i,
    );
  });

  test("a segment found when asked again needs no warning", async () => {
    await openPage([
      calcada(["100"]),
      { name: "second", source: calcadaUrl("second"), segments: ["7"] },
    ]);
    // "second" changes, so "calcada" is asked again.
    const found: RootsAnswer[] = [{ 100: [] }, { 100: ["100"] }];
    answerLatestRoots = (question) =>
      question.table === "graph"
        ? found.shift()!
        : currentBut({ 7: ["8"] })(question);
    await clickAndWait();
    expect(found).toEqual([]);
    expect(sharedLayer("calcada").segments).toEqual(["100"]);
    expect(sharedLayer("second").segments).toEqual(["8"]);
    expect(messages[0]).not.toMatch(
      /did not find|could not be confirmed|could not check/i,
    );
  });

  test("the selection on screen does not change", async () => {
    await openPage([calcada(["100", "!101"])]);
    answerLatestRoots = currentBut({ 100: ["200"], 101: [] });
    await clickAndWait();
    expect(sharedLayer("calcada").segments).toEqual(["200", "!101"]);
    const { selectedSegments, visibleSegments, timestamp } =
      layers().layer("calcada").displayState.segmentationGroupState.value;
    expect([...selectedSegments]).toEqual([100n, 101n]);
    expect([...visibleSegments]).toEqual([100n]);
    expect(timestamp.value).toBeUndefined();
  });

  test("a layer at a chosen time is left alone", async () => {
    await openPage([calcada(["100"], { timestamp: CHOSEN_BEFORE })]);
    answerLatestRoots = currentBut({ 100: ["200"] });
    await clickAndWait();
    expect(questions).toEqual([]);
    expect(sharedLayer("calcada").segments).toEqual(["100"]);
    expect(sharedLayer("calcada").timestamp).toBe(CHOSEN_BEFORE);
  });

  test("the branch on screen at the click is asked", async () => {
    await openPage([calcada(["100"])]);
    const graph = layers().layer("calcada").displayState.segmentationGroupState
      .value.graph.value as any;
    graph.branchId.value = 16;
    await new Promise((resolve) => setTimeout(resolve, 20));
    layers()
      .layer("calcada")
      .displayState.segmentationGroupState.value.selectedSegments.add(100n);
    questions.length = messages.length = 0;
    await clickAndWait();
    expect(questions.map(({ branch }) => branch)).toEqual(["16"]);
  });

  test("more segments than the server takes at once are all checked", async () => {
    const segments = Array.from({ length: 201 }, (_, i) => String(1000 + i));
    await openPage([calcada(segments)]);
    answerLatestRoots = currentBut({ 1200: ["5"] });
    await clickAndWait();
    expect(sharedLayer("calcada").segments.at(-1)).toBe("5");
    expect(questions.map(({ roots }) => roots.length)).toEqual([
      200, 1, 200, 1,
    ]);
  });

  test("a server that cannot answer leaves ids and time, with a warning", async () => {
    await openPage([calcada(["100"])]);
    answerLatestRoots = notFound;
    await clickAndWait();
    expect(sharedLayer("calcada").segments).toEqual(["100"]);
    expect(sharedLayer("calcada").timestamp).toBe(CLICKED_AT);
    expect(messages[0]).toMatch(/could not check segments in calcada/i);
  });

  test("an answer that leaves a segment out counts as no answer", async () => {
    await openPage([calcada(["100", "101"])]);
    answerLatestRoots = () => ({ 100: ["200"] });
    await clickAndWait();
    expect(sharedLayer("calcada").segments).toEqual(["100", "101"]);
    expect(messages[0]).toMatch(/could not check segments in calcada/i);
  });
});

describe("graphene", () => {
  test("out-of-date segments stay, and the message names them", async () => {
    await openPage([graphene(["100", "!101", "102"])]);
    answerIsLatest = (roots) => roots.map((root) => root === "102");
    await clickAndWait();
    expect(sharedLayer("graphene").segments).toEqual(["100", "!101", "102"]);
    expect(sharedLayer("graphene").timestamp).toBe(CLICKED_AT);
    expect(messages[0]).toMatch(
      /out-of-date segments in graphene: 100, 101\./i,
    );
    expect(messages[0]).toMatch(/share again/i);
  });

  test("current segments need no warning", async () => {
    await openPage([graphene(["100"])]);
    await clickAndWait();
    expect(messages[0]).not.toMatch(/out-of-date|could not check/i);
  });

  test("a segment edited before the link's later time is also named", async () => {
    await openPage([calcada(["100"]), graphene(["7"])]);
    answerLatestRoots = currentBut({ 100: ["200"] });
    const isLatest = [true, false];
    answerIsLatest = () => [isLatest.shift()!];
    await clickAndWait();
    expect(messages[0]).toMatch(/out-of-date segments in graphene: 7\./i);
  });

  test("a layer at a chosen time is left alone", async () => {
    await openPage([graphene(["100"], { timestamp: CHOSEN_BEFORE })]);
    answerIsLatest = (roots) => roots.map(() => false);
    await clickAndWait();
    expect(messages[0]).not.toMatch(/out-of-date/i);
  });
});

describe("the time limit", () => {
  async function expectLinkOnlyAtLimit() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    click();
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect(posted).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(messages).toHaveLength(1);
  }

  test("Calcada and graphene servers that never answer, together", async () => {
    await openPage([calcada(["100"]), graphene(["7"])]);
    answerLatestRoots = never;
    answerIsLatest = never;
    await expectLinkOnlyAtLimit();
    expect(sharedLayer("calcada").segments).toEqual(["100"]);
    expect(sharedLayer("calcada").timestamp).toBe(CLICKED_AT);
    expect(sharedLayer("graphene").segments).toEqual(["7"]);
    expect(sharedLayer("graphene").timestamp).toBe(CLICKED_AT);
    expect(messages[0]).toMatch(
      /could not check segments in calcada, graphene/i,
    );
  });

  test("segments that keep changing: the last ids and time, with a warning", async () => {
    await openPage([calcada(["100"])]);
    let round = 0;
    answerLatestRoots = ({ roots }) => {
      if (++round === 3) return never();
      now += 100;
      return { [roots[0]]: [String(round * 1000)] };
    };
    await expectLinkOnlyAtLimit();
    expect(sharedLayer("calcada").segments).toEqual(["2000"]);
    expect(sharedLayer("calcada").timestamp).toBe(CLICKED_AT + 200);
    expect(messages[0]).toMatch(/could not be confirmed in calcada/i);
  });

  test("one silent server does not lose another layer's new ids", async () => {
    await openPage([calcada(["100"]), graphene(["7"])]);
    answerLatestRoots = (question) => {
      now = CLICKED_AT + 100;
      return currentBut({ 100: ["200"] })(question);
    };
    answerIsLatest = never;
    await expectLinkOnlyAtLimit();
    expect(sharedLayer("calcada").segments).toEqual(["200"]);
    expect(sharedLayer("calcada").timestamp).toBeGreaterThanOrEqual(
      CLICKED_AT + 100,
    );
    expect(sharedLayer("graphene").timestamp).toBe(
      sharedLayer("calcada").timestamp,
    );
    expect(messages[0]).toMatch(/could not check segments in graphene/i);
  });

  test("a bucket that never answers stays live and is named", async () => {
    silentBuckets.add("bucket");
    await openPage([
      calcada(["100"]),
      { name: "bucket", source: precomputedUrl("volume") },
    ]);
    await expectLinkOnlyAtLimit();
    expect(sharedLayer("calcada").timestamp).toBe(CLICKED_AT);
    expect(sharedLayer("bucket").versionTime).toBeUndefined();
    expect(messages[0]).toContain(
      "Not frozen, will show current data: bucket.",
    );
  });
});
