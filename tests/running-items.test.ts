import { test } from "node:test";
import assert from "node:assert/strict";
import { computeDescendantSummaries, runningSubtasks } from "../shared/sidebar-perf.ts";
import { sectionSessionRootsByStatus, orderHostSessionRoots } from "../shared/host-sessions.ts";
import type { TreeNode } from "../shared/tree.ts";
import type { ProviderSubagents } from "../client/running-items.ts";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listProviderSubagents } from "../shared/agent-rpc.ts";
import {
  applySubagentUpdate,
  capEntries,
  clearFailed,
  dismissSubagent,
  entryDetail,
  entryIcon,
  entryLabel,
  entryTrails,
  formatElapsed,
  hasFailed,
  isWaitingEntry,
  runningEntries,
  runningOpenByDefault,
  seedSubagents,
  type BackgroundWorkItem,
  type ProviderSubagent,
  type SubagentIndex,
} from "../shared/running-items.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import { registerAgent } from "../server/agent.ts";
import { createReact, findAll, loadClient, plain, stubModule, textOf } from "./helpers/client-sandbox.ts";

const sub = (id: string, over: Partial<ProviderSubagent> = {}): ProviderSubagent => ({
  id,
  parentAgentId: "p",
  provider: "claude",
  title: `task ${id}`,
  description: null,
  status: "running",
  createdAt: `2026-11-26T00:00:0${id.length}Z`,
  updatedAt: "2026-11-26T00:00:00Z",
  ...over,
});
const work = (id: string, over: Partial<BackgroundWorkItem> = {}): BackgroundWorkItem => ({
  id,
  kind: "shell",
  description: `bg ${id}`,
  startedAt: "2026-11-26T00:00:00Z",
  ...over,
});
const empty: SubagentIndex = new Map();

test("upserts keep running and failed sub-agents and drop finished ones", () => {
  let index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a") });
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("b") });
  assert.deepEqual([...index.get("p")!.keys()], ["a", "b"]);
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("a", { status: "completed" }) });
  assert.deepEqual([...index.get("p")!.keys()], ["b"]);
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("b", { status: "failed", updatedAt: "x" }) });
  assert.equal(index.get("p")!.get("b")!.status, "failed");
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("b", { status: "canceled" }) });
  assert.equal(index.has("p"), false);
});

test("a finished sub-agent the sidebar never saw changes nothing", () => {
  assert.equal(applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a", { status: "completed" }) }), empty);
});

test("timeline rows and repeated upserts return the same index", () => {
  const index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a") });
  assert.equal(applySubagentUpdate(index, { kind: "timeline" }), index);
  assert.equal(applySubagentUpdate(index, { kind: "upsert", subagent: sub("a") }), index);
});

test("remove drops the sub-agent and its parent when empty", () => {
  const index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a") });
  assert.equal(applySubagentUpdate(index, { kind: "remove", parentAgentId: "p", subagentId: "zz" }), index);
  assert.equal(applySubagentUpdate(index, { kind: "remove", parentAgentId: "p", subagentId: "a" }).size, 0);
});

test("clearFailed keeps running sub-agents and is a no-op without failures", () => {
  let index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a") });
  assert.equal(clearFailed(index, "p"), index);
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("b", { status: "failed" }) });
  assert.deepEqual([...clearFailed(index, "p").get("p")!.keys()], ["a"]);
});

test("seeding replaces a parent's list with its running and failed sub-agents", () => {
  const index = seedSubagents(empty, "p", [sub("a"), sub("b", { status: "completed" }), sub("c", { parentAgentId: "other" })]);
  assert.deepEqual([...index.get("p")!.keys()], ["a"]);
  assert.equal(seedSubagents(index, "p", [index.get("p")!.get("a")!]), index);
});

test("entries nest sub-agents under their parent sub-agent, then list background work by start", () => {
  const subs = new Map([
    ["w", sub("w", { createdAt: "1" })],
    ["c", sub("c", { createdAt: "2", parentSubagentId: "w" })],
    ["o", sub("o", { createdAt: "3", parentSubagentId: "gone" })],
  ]);
  const entries = runningEntries(subs, [work("late", { startedAt: "9" }), work("early", { startedAt: "1" })]);
  assert.deepEqual(entries.map((e) => [e.key, e.depth]), [
    ["sub:w", 0],
    ["sub:c", 1],
    ["sub:o", 0],
    ["bg:early", 0],
    ["bg:late", 0],
  ]);
});

test("capping keeps failed sub-agents visible and preserves order", () => {
  const subs = new Map([
    ["a", sub("a", { createdAt: "1" })],
    ["b", sub("b", { createdAt: "2" })],
    ["f", sub("f", { createdAt: "3", status: "failed" })],
  ]);
  const entries = runningEntries(subs, [work("x")]);
  const { visible, hidden } = capEntries(entries, 2);
  assert.deepEqual(visible.map((e) => e.key), ["sub:a", "sub:f"]);
  assert.equal(hidden, 2);
  assert.equal(capEntries(entries, 10).hidden, 0);
  assert.equal(hasFailed(entries), true);
});

test("labels, details and icons fall back sensibly", () => {
  const [bg] = runningEntries(undefined, [work("1", { description: null, command: "sleep 9", kind: "monitor" })]);
  assert.equal(entryLabel(bg), "sleep 9");
  assert.equal(entryDetail(bg), null);
  assert.equal(entryIcon(bg), "Activity");
  const [s] = runningEntries(new Map([["a", sub("a", { title: " ", description: "desc", subtitle: "3 tools" })]]), []);
  assert.equal(entryLabel(s), "desc");
  assert.equal(entryDetail(s), "3 tools");
  assert.equal(entryIcon(s), "Bot");
  const [dup] = runningEntries(new Map([["a", sub("a", { title: "Explore", subtitle: "Explore · Haiku 5.5" })]]), []);
  assert.equal(entryDetail(dup), "Haiku 5.5");
  const [fanout] = runningEntries(
    new Map([["a", sub("a", { title: "Explore", description: "Audit auth routes", subtitle: "Explore · Haiku 4.5 · 3 tools" })]]),
    [],
  );
  assert.equal(entryLabel(fanout), "Audit auth routes", "description distinguishes parallel sub-agents");
  assert.equal(entryDetail(fanout), "Explore · Haiku 4.5 · 3 tools");
  const [fanoutNoSub] = runningEntries(
    new Map([["a", sub("a", { title: "Explore", description: "Audit auth routes", subtitle: null })]]),
    [],
  );
  assert.equal(entryLabel(fanoutNoSub), "Audit auth routes");
  assert.equal(entryDetail(fanoutNoSub), "Explore");
  const [f] = runningEntries(new Map([["a", sub("a", { status: "failed" })]]), []);
  assert.equal(entryIcon(f), "CircleX");
});

test("upserts update description and subtitle even when status and updatedAt match", () => {
  const index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("a", { description: "one", subtitle: "1 tool" }) });
  const updated = applySubagentUpdate(index, { kind: "upsert", subagent: sub("a", { description: "one", subtitle: "4 tools" }) });
  assert.notEqual(updated, index);
  assert.equal(updated.get("p")!.get("a")!.subtitle, "4 tools");
});

test("dismissSubagent drops failed sub-agents, keeps running ones, and capEntries keeps focused keepKey", () => {
  let index = applySubagentUpdate(empty, { kind: "upsert", subagent: sub("run", { status: "running" }) });
  index = applySubagentUpdate(index, { kind: "upsert", subagent: sub("fail", { status: "failed" }) });
  assert.equal(dismissSubagent(index, "p", "run"), index, "running sub-agent is not dismissed");
  const after = dismissSubagent(index, "p", "fail");
  assert.deepEqual([...after.get("p")!.keys()], ["run"]);

  const entries = runningEntries(
    new Map([
      ["1", sub("1", { createdAt: "1" })],
      ["2", sub("2", { createdAt: "2" })],
      ["3", sub("3", { createdAt: "3" })],
    ]),
    [],
  );
  const capped = capEntries(entries, 1, "sub:3");
  assert.deepEqual(capped.visible.map((e) => e.key), ["sub:3"]);
  assert.equal(capped.hidden, 2);
});

test("seedSubagents guards against resurrecting acknowledged failures and older snapshots", () => {
  const oldFail = sub("old-fail", { status: "failed", updatedAt: "2026-12-01T00:00:00Z" });
  const liveRun = sub("live-run", { status: "running", updatedAt: "2026-12-04T00:00:01Z" });
  const seededQuiet = seedSubagents(empty, "p", [oldFail, liveRun], { includeFailed: false });
  assert.deepEqual([...seededQuiet.get("p")!.keys()], ["live-run"], "read session skips historical failures");

  // A failure already shown in this client survives a reconnect resync, and newer live updates win.
  let current = applySubagentUpdate(empty, {
    kind: "upsert",
    subagent: sub("seen-fail", { status: "failed", updatedAt: "2026-12-04T00:00:02Z" }),
  });
  current = applySubagentUpdate(current, {
    kind: "upsert",
    subagent: sub("born-during-fetch", { status: "running", updatedAt: "2026-12-04T00:00:09Z" }),
  });
  current = applySubagentUpdate(current, {
    kind: "upsert",
    subagent: sub("finished-offline", { status: "running", updatedAt: "2026-12-04T00:00:01Z" }),
  });
  const resynced = seedSubagents(
    current,
    "p",
    [
      sub("seen-fail", { status: "failed", updatedAt: "2026-12-04T00:00:02Z" }),
      sub("finished-offline", { status: "completed", updatedAt: "2026-12-04T00:00:04Z" }),
    ],
    { includeFailed: false, changedDuringList: new Set(["born-during-fetch"]) },
  );
  assert.deepEqual([...resynced.get("p")!.keys()].sort(), ["born-during-fetch", "seen-fail"]);
});

test("formatElapsed formats compact durations and handles invalid dates", () => {
  const t0 = Date.parse("2026-12-04T06:00:00Z");
  assert.equal(formatElapsed("", t0), null);
  assert.equal(formatElapsed("not-a-date", t0), null);
  assert.equal(formatElapsed("2026-12-04T06:00:05Z", t0), "0s", "clamps small clock skew");
  assert.equal(formatElapsed("2026-12-04T05:59:18Z", t0), "42s");
  assert.equal(formatElapsed("2026-12-04T05:56:56Z", t0), "3m 04s");
  assert.equal(formatElapsed("2026-12-04T05:35:00Z", t0), "25m");
  assert.equal(formatElapsed("2026-12-04T03:45:00Z", t0), "2h 15m");
  assert.equal(formatElapsed("2026-12-02T03:00:00Z", t0), "2d 3h");
});

test("trails continue lines to later siblings and to what follows the list", () => {
  const entries = [{ depth: 0 }, { depth: 1 }, { depth: 1 }, { depth: 0 }];
  assert.deepEqual(entryTrails(entries, false), [
    { continues: [], last: false },
    { continues: [true], last: false },
    { continues: [true], last: true },
    { continues: [], last: true },
  ]);
  assert.deepEqual(entryTrails([{ depth: 0 }], true), [{ continues: [], last: false }]);
});

test("sidebar host events promote an idle folded tree and remove its priority when a provider stops", async () => {
  type Observer = { snapshot: () => void; update: (message: unknown) => void };
  const observers = new Map<string, Observer>();
  const released: string[] = [];
  const { react, mount } = createReact();
  const effects: (() => void)[] = [];
  const cleanups: (() => void)[] = [];
  const useEffect = (effect: () => (() => void) | void, deps: readonly unknown[]) => {
    const prev = react.useRef<readonly unknown[] | undefined>(undefined);
    if (prev.current && deps.every((v, i) => Object.is(v, prev.current![i]))) return;
    prev.current = deps;
    effects.push(() => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); });
  };
  const hosts = [{ serverId: "one", status: "online" }, { serverId: "off", status: "offline" }];
  const plugin = {
    useHosts: () => hosts,
    useRpc: () => async () => ({ done: false, subagents: {} }),
    getPaseoClient: (id: string) => ({
      observeEvents: (events: string[], { signal }: { signal: AbortSignal }) => {
        assert.equal(JSON.stringify(events), JSON.stringify(["agent.provider_subagents.update"]));
        assert.equal(signal.aborted, false);
        return {
          subscribe: (observer: Observer) => observers.set(id, observer),
          release: async () => { released.push(id); },
        };
      },
    }),
  };
  const shared = await import("../shared/running-items.ts");
  const { useProviderSubagents } = loadClient<typeof import("../client/running-items.ts")>("client/running-items.ts", [], {
    react: { ...react, useEffect }, globals: { AbortController }, modules: {
      "../shared/running-items": shared, "@getpaseo/plugin/client": plugin,
    },
  });
  const mounted = mount(() => useProviderSubagents("one"), null);
  const flush = () => { while (effects.length) effects.shift()!(); };
  flush();
  assert.deepEqual([...observers.keys()], ["one"]);
  const one = observers.get("one")!;
  one.snapshot();
  const store = (): ProviderSubagents => mounted.tree();
  assert.equal(store().epochs.get("one"), 1);
  const send = (payload: unknown) => one.update({ type: "agent.provider_subagents.update", payload });
  const leaf = (key: string): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children: [] });
  const root: TreeNode = { kind: "workspace", key: "ws", agentKey: "parent", children: [leaf("nested")] };
  const roots = [leaf("other-host"), root];
  const refs = new Map([["other-host", { hostId: "off", id: "p" }], ["nested", { hostId: "one", id: "p" }]]);
  const rows = roots.map(node => ({ node }));
  const status = new Map(); // No parent has an active turn; no child row is mounted.
  const assertRunning = (n: number, providerCount = n) => {
    const counts = shared.runningProviderCounts(refs, store().byHost);
    const summaries = computeDescendantSummaries([{ projectKey: "project", roots }], status, counts);
    assert.equal(runningSubtasks(summaries.get("ws")), n);
    assert.equal(runningSubtasks(summaries.get("nested")), providerCount);
    assert.equal(runningSubtasks(summaries.get("other-host")), 0);
    assert.deepEqual(sectionSessionRootsByStatus(rows, status, summaries), n ? [["running", [rows[1]]], ["done", [rows[0]]]] : [["done", rows]]);
    assert.deepEqual(orderHostSessionRoots(rows, { status, summaries, sortMode: "manual", nodeMeta: new Map(), levelPinOrder: new Map() }), n ? [rows[1], rows[0]] : rows);
  };
  for (const first of ["chat", "provider"]) {
    status.set("nested", { bucket: "running", activeTurn: true });
    send({ kind: "upsert", subagent: sub("a") });
    assertRunning(2, 1);
    const stopChat = () => status.delete("nested");
    const stopProvider = () => send({ kind: "remove", parentAgentId: "p", subagentId: "a" });
    if (first === "chat") { stopChat(); assertRunning(1, 1); stopProvider(); }
    else { stopProvider(); assertRunning(1, 0); stopChat(); }
    assertRunning(0);
  }
  send({ kind: "upsert", subagent: sub("a") });
  assertRunning(1);
  // An unrelated host connecting must not tear down this stream or lose its active provider job.
  hosts[1].status = "online";
  mounted.update(null);
  flush();
  assert.equal(observers.get("one"), one);
  assertRunning(1);
  const before = store().byHost;
  send({ kind: "timeline" });
  one.update({ type: "agent.background_work.update", payload: { kind: "heartbeat" } });
  assert.equal(store().byHost, before);
  for (const ending of ["failed", "completed", "canceled", "remove"] as const) {
    send({ kind: "upsert", subagent: sub("a") });
    assertRunning(1);
    // A list that started before this live stop also includes a job the sidebar has never seen.
    const late = store().load("one", async () => ({ p: [sub("a"), sub("unseen")] }), new Set());
    send({ kind: "remove", parentAgentId: "p", subagentId: "unseen" });
    send(ending === "remove" ? { kind: "remove", parentAgentId: "p", subagentId: "a" } : { kind: "upsert", subagent: sub("a", { status: ending }) });
    await late;
    assertRunning(0);
  }
  for (const cleanup of cleanups) cleanup();
  assert.deepEqual(released, ["one", "off"]);
  send({ kind: "upsert", subagent: sub("late") });
  assertRunning(0);
});

test("remote discovery unwraps Paseo 0.23 lists and skips handles without list support", async () => {
  const effects: (() => void)[] = [];
  const { react, mount } = createReact();
  const { useSyncProviderLists } = loadClient<typeof import("../client/running-items.ts")>("client/running-items.ts", [], {
    react: { ...react, useEffect: (fn: () => void) => effects.push(fn) }, modules: {
      "@getpaseo/plugin/client": {
        useRpc: () => undefined,
        getPaseoClient: () => ({ agents: { ref: (id: string) => id === "old" ? {} : {
          providerSubagents: { list: async () => ({ subagents: id === "p" ? [sub("a")] : [] }) },
        } } }),
      },
    },
  });
  const refs = new Map(["p", "empty", "old"].map(id => [id, { kind: "agent" as const, id, key: id, hostId: "remote" }]));
  let lists: Record<string, readonly ProviderSubagent[]> = {};
  const sink: ProviderSubagents = {
    epochs: new Map([["remote", 1]]), byHost: new Map(), forAgent: () => undefined,
    subscribe: () => () => {}, acknowledge() {}, dismiss() {},
    async load(_host, fetch) { lists = await fetch(); },
  };
  mount(() => useSyncProviderLists("local", sink, refs, new Map()), null);
  for (const effect of effects) effect();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(seedSubagents(new Map(), "p", lists.p).get("p")?.get("a")?.status, "running");
  assert.deepEqual(plain(lists), { p: [sub("a")], empty: [] });
});

test("initial discovery reaches idle parents after the first 200 without mounting their rows", async () => {
  const ids = Array.from({ length: 205 }, (_, i) => `p${i}`);
  const refs = new Map(ids.map(id => [id, { kind: "agent" as const, id, key: id, hostId: "one" }]));
  const last = ids.at(-1)!;
  const batches: string[][] = [];
  const effects: (() => void)[] = [];
  const { react, mount } = createReact();
  const { useSyncProviderLists } = loadClient<typeof import("../client/running-items.ts")>("client/running-items.ts", [], {
    react: { ...react, useEffect: (fn: () => void) => effects.push(fn) }, modules: {
      "@getpaseo/plugin/client": { useRpc: () => async ({ parentAgentIds }: { parentAgentIds: string[] }) => {
        batches.push([...parentAgentIds]);
        return { done: true, subagents: parentAgentIds.includes(last) ? { [last]: [sub("active", { parentAgentId: last })] } : {} };
      } },
    },
  });
  let index: SubagentIndex = new Map();
  const sink: ProviderSubagents = {
    epochs: new Map([["one", 1]]), byHost: new Map(), forAgent: () => undefined,
    subscribe: () => () => {}, acknowledge() {}, dismiss() {},
    async load(_host, fetch, includeFailedFor) {
      for (const [parent, list] of Object.entries(await fetch()))
        index = seedSubagents(index, parent, list, { includeFailed: includeFailedFor.has(parent) });
    },
  };
  mount(() => useSyncProviderLists("one", sink, refs, new Map()), null);
  for (const effect of effects) effect();
  await new Promise<void>(resolve => setImmediate(resolve)); // drain the chain of asynchronous batches
  assert.deepEqual(batches.flat(), ids);
  assert.ok(batches.every(batch => batch.length <= 32));
  assert.equal(index.get(last)?.get("active")?.status, "running");
});

test("heartbeats and other background kinds wait; shells, monitors and sub-agents work", () => {
  const bg = (kind: string) => ({ type: "background" as const, key: `bg:${kind}`, depth: 0 as const, item: { id: kind, kind, description: null, startedAt: "2026-01-01T00:00:00Z" } });
  const subEntry = { type: "subagent" as const, key: "sub:a", depth: 0 as const, subagent: { id: "a", parentAgentId: "p", provider: "claude", title: null, description: null, status: "running" as const, createdAt: "", updatedAt: "" } };
  assert.equal(isWaitingEntry(bg("heartbeat")), true);
  assert.equal(isWaitingEntry(bg("shell")), false);
  assert.equal(isWaitingEntry(bg("monitor")), false);
  assert.equal(isWaitingEntry(subEntry), false);
  assert.equal(runningOpenByDefault([bg("heartbeat")]), false, "only waiting: starts folded");
  assert.equal(runningOpenByDefault([bg("heartbeat"), bg("shell")]), true, "something works: starts open");
  assert.equal(runningOpenByDefault([subEntry]), true);
  assert.equal(runningOpenByDefault([subEntry], false), true);
  assert.equal(runningOpenByDefault([subEntry], true), false, "sub-agents start folded when defaultCollapseSubagents is on");
  assert.equal(runningOpenByDefault([subEntry, bg("heartbeat")], true), false);
  assert.equal(runningOpenByDefault([bg("shell")], true), false, "shells start folded when defaultCollapseSubagents is on");
  assert.equal(runningOpenByDefault([bg("monitor")], true), false, "monitors start folded when defaultCollapseSubagents is on");
  assert.equal(runningOpenByDefault([subEntry, bg("shell")], true), false, "all running items start folded when defaultCollapseSubagents is on");
  assert.equal(runningOpenByDefault([bg("shell")], false), true);
  assert.equal(runningOpenByDefault([bg("monitor")], false), true);
});

test("Node folds running items independently by default even when child sessions are expanded", () => {
  const runtime = createReact();
  const subEntry = {
    type: "subagent" as const,
    key: "sub:a",
    depth: 0 as const,
    subagent: { id: "a", parentAgentId: "p", provider: "claude", title: null, description: null, status: "running" as const, createdAt: "", updatedAt: "" },
  };
  let seenCollapseFlag: boolean | undefined;
  let openGroups = new Set<string>();
  const toggledGroups: string[] = [];
  const toggledNodes: string[] = [];
  const { Node } = loadClient<typeof import("../client/tree/node.tsx")>("client/tree/node.tsx", [], {
    react: runtime.react,
    modules: {
      "../../shared/sidebar-logic": { visibleChildrenForNode: () => [] },
      "../keyed-store": { useKeyed: () => null },
      "./context": { TrailContext: { Provider: "Trail" }, DragTargetContext: { Provider: "DragTarget" } },
      "./running": {
        runningFoldKeys: (k: string) => ({ closed: `run:${k}:closed`, opened: `run:${k}:open` }),
        useRunning: () => [subEntry],
        RunningRow: "RunningRow",
        RunningMoreRow: "RunningMoreRow",
      },
      "./session-rows": { WorkspaceRow: "WorkspaceRow", AgentRow: "AgentRow" },
      "../../shared/running-items": {
        capEntries: (entries: unknown[]) => ({ visible: entries, hidden: 0 }),
        entryTrails: () => [{ continues: [], last: true }],
        isWaitingEntry: () => false,
        runningOpenByDefault: (entries: typeof subEntry[], collapse = false) => {
          seenCollapseFlag = collapse;
          return collapse ? false : entries.length > 0;
        },
      },
    },
  });
  const makeCtx = (defaultCollapseSubagents: boolean, nodeOpen = true) => ({
    isNodeOpen: () => nodeOpen,
    toggleNode: (key: string) => { toggledNodes.push(key); },
    activePath: { activeNodeKey: null, ancestorNodes: new Set() },
    settings: { grouping: "project", keepActiveVisibleWhenCollapsed: true, defaultCollapseSubagents, maxRunningRows: 4 },
    isLevelPinned: () => false,
    agentWorkspace: new Map(),
    agentRefs: new Map([["p", { key: "p", hostId: "h", id: "p" }]]),
    isGroupOpen: (key: string) => openGroups.has(key),
    toggleGroup: (key: string) => { toggledGroups.push(key); },
    focusedSubagentParentKey: null,
    focusedSubagentEntryKey: null,
    g: { slotX: () => 0 },
  });
  const child = { kind: "agent", key: "c", ownsWorkspace: false, children: [] };
  const leafNode = { kind: "agent", key: "p", ownsWorkspace: true, children: [] };
  const props = { node: leafNode, group: "project", depth: 0, place: null, trailContinues: [], trailLast: true, ctx: makeCtx(true) };
  const mounted = runtime.mount(Node as never, props as never);
  assert.equal(seenCollapseFlag, true);
  assert.equal(findAll(mounted.tree(), (el) => el.type === "RunningRow").length, 0, "folded by default");

  openGroups = new Set(["run:p:open"]);
  mounted.update(props as never);
  assert.equal(findAll(mounted.tree(), (el) => el.type === "RunningRow").length, 1, "opens when expanded");

  openGroups = new Set();
  mounted.update({ ...props, ctx: makeCtx(false) } as never);
  assert.equal(seenCollapseFlag, false);
  assert.equal(findAll(mounted.tree(), (el) => el.type === "RunningRow").length, 1, "open by default when setting is off");

  // Parent with expanded child sessions still keeps running work independently folded by default.
  const parentNode = { kind: "agent", key: "p", ownsWorkspace: true, children: [child] };
  openGroups = new Set();
  mounted.update({ ...props, node: parentNode, ctx: makeCtx(true, true) } as never);
  assert.equal(findAll(mounted.tree(), (el) => el.type === "RunningRow").length, 0, "folded despite open parent");
  const badge = findAll(mounted.tree(), (el) => el.type === "AgentRow")[0]!.props.runningBadge;
  assert.equal(badge.open, false);
  badge.toggle();
  assert.deepEqual(toggledGroups, ["run:p:open"], "badge toggles running work alone");
  assert.deepEqual(toggledNodes, []);

  openGroups = new Set(["run:p:open"]);
  mounted.update({ ...props, node: parentNode, ctx: makeCtx(true, true) } as never);
  assert.equal(findAll(mounted.tree(), (el) => el.type === "RunningRow").length, 1, "opens independently");

  mounted.update({ ...props, node: parentNode, ctx: makeCtx(true, false) } as never);
  assert.equal(findAll(mounted.tree(), (el) => el.type === "RunningRow").length, 0, "hides when parent collapses");
});

test("RowCapsule expands folded running items before collapsing an open parent", () => {
  const toggledNodes: string[] = [];
  const toggledRunning: string[] = [];
  const { RowCapsule } = loadClient<typeof import("../client/tree/row.tsx")>("client/tree/row.tsx", [], {
    modules: {
      "../../shared/sidebar-perf": { runningSubtasks: () => 0 },
      "../keyed-store": { useKeyed: () => ({ totalCount: 1, runningCount: 0, needsCount: 0, failedCount: 0, attentionCount: 0 }) },
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (k: string) => k }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon" },
    },
  });
  const ctx = {
    toggleNode: (key: string) => { toggledNodes.push(key); },
    descendantSummary: new Map(),
  } as never;
  const node = { kind: "agent" as const, key: "p", ownsWorkspace: true, children: [{ kind: "agent" as const, key: "c", ownsWorkspace: false, children: [] }] };
  const closedBadge = { count: 1, active: 1, failedCount: 0, open: false, toggle: () => { toggledRunning.push("run"); } };
  const openBadge = { ...closedBadge, open: true };

  const openParentFoldedRunning = RowCapsule({ node, open: true, running: closedBadge, ctx });
  assert.equal(openParentFoldedRunning.props.shown, false);
  openParentFoldedRunning.props.onToggle();
  assert.deepEqual(toggledRunning, ["run"]);
  assert.deepEqual(toggledNodes, []);

  const openParentOpenRunning = RowCapsule({ node, open: true, running: openBadge, ctx });
  assert.equal(openParentOpenRunning.props.shown, true);
  openParentOpenRunning.props.onToggle();
  assert.deepEqual(toggledNodes, ["p"]);

  const closedParentFoldedRunning = RowCapsule({ node, open: false, running: closedBadge, ctx });
  assert.equal(closedParentFoldedRunning.props.shown, false);
  closedParentFoldedRunning.props.onToggle();
  assert.deepEqual(toggledNodes, ["p", "p"]);
});

test("agent.provider-subagents.list lists running and failed sub-agents on ownHost only", async () => {
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const queried: string[] = [];
  const pool = createLocalDaemonPool(async (): Promise<LocalDaemon> => ({
    connect: async () => {},
    close: async () => {},
    getLastServerInfoMessage: () => ({ serverId: "srv_own" }),
    clearAgentAttention: async () => {},
    markWorkspaceUnread: async () => {},
    cancelAgent: async () => {},
    updateAgent: async () => {},
    renameProject: async () => ({ customName: null }),
    setProjectIcon: async () => {},
    createTerminal: async () => ({ terminal: { id: "term_1" } }),
    removeProject: async () => ({ removedWorkspaceIds: [] }),
    listProviderSubagents: async (parentAgentId: string) => {
      queried.push(parentAgentId);
      if (parentAgentId === "gone") throw new Error("not found");
      return {
        subagents: [
          sub("r1", { parentAgentId, status: "running" }),
          sub("f1", { parentAgentId, status: "failed" }),
          sub("c1", { parentAgentId, status: "completed" }),
        ],
      };
    },
  }));
  const server = {
    handle(contract: { name: string }, handler: (input: unknown) => Promise<unknown>) {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;
  const stop = registerAgent(server, pool);
  try {
    const call = handlers.get(listProviderSubagents.name)!;
    const remote = await call({ hostId: "srv_other", parentAgentIds: ["p1"] });
    assert.deepEqual(remote, { done: false, subagents: {} });
    assert.deepEqual(queried, []);

    const local = listProviderSubagents.output.parse(
      await call({ hostId: "srv_own", parentAgentIds: ["p1", "p1", "gone"] }),
    );
    assert.equal(local.done, true);
    assert.deepEqual(queried.sort(), ["gone", "p1"]);
    assert.deepEqual(
      local.subagents.p1.map((item) => item.id),
      ["r1", "f1"],
      "completed sub-agents are filtered on the server",
    );
  } finally {
    await stop();
  }
});

test("workspace-layout opens paseo/subagent tabs on ownHost, switches workspace first when needed, and falls back elsewhere", () => {
  const wl = loadClient<{
    extractWorkspaceLayout(client: unknown): ((id: string) => unknown) | undefined;
    readFocusedSubagentKey(state: unknown, hostId: string): string | null;
    openProviderSubagentTab(input: Record<string, unknown>): boolean;
    subagentTabKey(h: string, p: string, s: string): string;
  }>("client/workspace-layout.ts");

  assert.equal(wl.extractWorkspaceLayout({}), undefined);
  const events: string[] = [];
  const client = {
    workspaceLayout(workspaceId: string) {
      return {
        open(target: { panelId: string; params?: Record<string, string> }, opts?: { placement?: { type: string } }) {
          events.push(`layout.open:${workspaceId}:${target.panelId}:${target.params?.parentAgentId}:${target.params?.subagentId}:${opts?.placement?.type ?? "focused"}`);
          return { tabId: "tab-1", paneId: "pane-1" };
        },
        get: () => ({
          focusedTabId: "t_sub",
          tabs: [
            { id: "t_main", paneId: "p1", panelId: "paseo/agent", params: { agentId: "ag_1" } },
            { id: "t_sub", paneId: "p1", panelId: "paseo/subagent", params: { parentAgentId: "ag_1", subagentId: "sub_9" } },
          ],
        }),
        subscribe: () => () => {},
      };
    },
  };
  const layout = wl.extractWorkspaceLayout(client)!;
  assert.equal(typeof layout, "function");
  assert.equal(
    wl.readFocusedSubagentKey(client.workspaceLayout("ws_1").get(), "srv_a"),
    wl.subagentTabKey("srv_a", "ag_1", "sub_9"),
  );
  assert.equal(
    wl.readFocusedSubagentKey({ focusedTabId: "t_main", tabs: client.workspaceLayout("ws_1").get().tabs }, "srv_a"),
    null,
  );

  const wsRef = { kind: "workspace", key: '["srv_a","ws_1"]', hostId: "srv_a", id: "ws_1" };
  const parentRef = { kind: "agent", key: '["srv_a","ag_1"]', hostId: "srv_a", id: "ag_1" };
  const navigation = {
    openWorkspace: (ref: { id: string }) => events.push(`nav.ws:${ref.id}`),
    openAgent: (ref: { id: string }) => events.push(`nav.agent:${ref.id}`),
    openTerminal: () => {},
    openProject: () => {},
  };

  // Already in workspace: opens tab and calls dismiss(), without redundant openWorkspace.
  assert.equal(
    wl.openProviderSubagentTab({
      parent: parentRef,
      subagentId: "sub_9",
      ownHost: "srv_a",
      workspaceRef: wsRef,
      activeWorkspaceKey: wsRef.key,
      workspaceLayout: layout,
      navigation,
      dismiss: () => events.push("dismiss"),
    }),
    true,
  );
  assert.deepEqual(plain(events), [
    "layout.open:ws_1:paseo/subagent:ag_1:sub_9:focused",
    "dismiss",
  ]);

  // Switching from another workspace: openWorkspace runs BEFORE layout.open, plus side-pane placement.
  events.length = 0;
  assert.equal(
    wl.openProviderSubagentTab({
      parent: parentRef,
      subagentId: "sub_9",
      placement: { type: "beside" },
      ownHost: "srv_a",
      workspaceRef: wsRef,
      activeWorkspaceKey: '["srv_a","ws_other"]',
      workspaceLayout: layout,
      navigation,
      dismiss: () => events.push("dismiss"),
    }),
    true,
  );
  assert.deepEqual(plain(events), [
    "nav.ws:ws_1",
    "layout.open:ws_1:paseo/subagent:ag_1:sub_9:beside",
  ]);

  // Remote host never touches ownHost's workspaceLayout; falls back to openAgent.
  events.length = 0;
  const remoteParent = { kind: "agent", key: '["srv_b","ag_2"]', hostId: "srv_b", id: "ag_2" };
  const remoteWs = { kind: "workspace", key: '["srv_b","ws_2"]', hostId: "srv_b", id: "ws_2" };
  assert.equal(
    wl.openProviderSubagentTab({
      parent: remoteParent,
      subagentId: "sub_remote",
      ownHost: "srv_a",
      workspaceRef: remoteWs,
      activeWorkspaceKey: remoteWs.key,
      workspaceLayout: layout,
      navigation,
      dismiss: () => events.push("dismiss"),
    }),
    false,
  );
  assert.deepEqual(plain(events), ["nav.agent:ag_2"]);
});

test("separate sidebar bundles open a native tab through the matching host across reloads", async () => {
  const globals = { globalThis: {} };
  const load = () => loadClient<typeof import("../client/workspace-layout")>("client/workspace-layout.ts", [], { globals });
  const sidebar = load();
  const remote = load();
  const events: unknown[] = [];
  const layout = (id: string) => ({
    open(target: unknown) { events.push([id, target]); return { tabId: "sub", paneId: null }; },
    get: () => ({ focusedTabId: null, tabs: [] }),
    subscribe: () => () => {},
  });
  const register = () => remote.registerSubagentHost(layout, Promise.resolve({ hostId: "devbox" }));
  const old = register();
  const current = register();
  await Promise.resolve();
  old();
  const open = (hostId: string) => sidebar.openProviderSubagentTab({
    parent: { kind: "agent", hostId: "devbox", id: "parent", key: "p" },
    workspaceRef: { kind: "workspace", hostId, id: "ws", key: "w" },
    activeWorkspaceKey: "w", ownHost: "local", subagentId: "child",
    workspaceLayout: () => { throw new Error("wrong host"); },
    navigation: { openAgent() { events.push("fallback"); }, openWorkspace() {}, openTerminal() {}, openProject() {} },
    dismiss() { events.push("dismiss"); },
  });
  assert.equal(open("devbox"), true);
  assert.equal(open("local"), false);
  current();
  assert.equal(open("devbox"), false);
  assert.deepEqual(plain(events), [
    ["ws", { panelId: "paseo/subagent", params: { parentAgentId: "parent", subagentId: "child" } }],
    "dismiss", "fallback", "fallback",
  ]);
});

test("RunningRow opens sub-agent and background-work tabs on ownHost, dismisses failures, and falls back on remote hosts", async () => {
  const { react, mount } = createReact();
  const sharedRunning = await import("../shared/running-items.ts");
  const sharedBgLog = await import("../shared/background-work-log.ts");
  const bgStore = loadClient<Record<string, unknown>>("client/background-work-store.ts", [], { react });
  const wl = loadClient<Record<string, unknown>>("client/workspace-layout.ts", [], {
    react,
    modules: {
      "../shared/background-work-log": sharedBgLog,
      "./background-work-store": bgStore,
    },
  });
  const keyedStore = loadClient<Record<string, unknown>>("client/keyed-store.ts", [], { react });
  const hoverCard = loadClient<Record<string, unknown>>("client/tree/hover-card.tsx", [], {
    react,
    modules: { "@getpaseo/plugin/client/ui": stubModule({ Icon: "Icon" }) },
  });

  const copied: string[] = [];
  const stopped: string[] = [];
  const dismissed: string[] = [];
  const actions: string[] = [];
  type CapturedMenu = {
    title: string;
    items: { id: string; label: string; onPress(): void }[];
    details?: unknown;
    showDetailsOnWeb?: boolean;
  };
  let openedMenu: CapturedMenu | null = null;
  const currentMenu = (): CapturedMenu | null => openedMenu;

  const mod = loadClient<{
    RunningRow: (props: Record<string, unknown>) => unknown;
  }>("client/tree/running.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": stubModule({
        useTranslation: () => ({ t: (k: string) => k }),
      }),
      "@getpaseo/plugin/client/ui": stubModule({
        Icon: "Icon",
        copyText: async (txt: string) => { copied.push(txt); },
        useToast: () => ({ show: () => {}, error: () => {} }),
      }),
      "../../shared/running-items": sharedRunning,
      "../workspace-layout": wl,
      "../keyed-store": keyedStore,
      "./hover-card": hoverCard,
      "../marks": { StatusMark: "StatusMark" },
      "../running-items": {
        stopBackgroundWork: async (_ref: unknown, item: { id: string }) => { stopped.push(item.id); },
        useAgentSubagents: () => undefined,
        useBackgroundWork: () => [],
        useSeedSubagents: () => {},
      },
      "./row": { Row: "Row" },
    },
  });

  const expand = (node: unknown): unknown => {
    if (node === null || node === undefined || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(expand);
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (typeof el.type === "function") return expand((el.type as (p: Record<string, unknown>) => unknown)(el.props));
    const children =
      typeof el.props?.children === "function"
        ? (el.props.children as (hovered: boolean) => unknown)(true)
        : el.props?.children;
    const card = typeof el.props?.card === "function" ? (el.props.card as () => unknown)() : null;
    return {
      type: el.type,
      props: {
        ...el.props,
        children: card ? [expand(children), expand(card)] : expand(children),
      },
    };
  };

  const parentRef = { kind: "agent", key: '["srv_a","ag_1"]', hostId: "srv_a", id: "ag_1" };
  const wsRef = { kind: "workspace", key: '["srv_a","ws_1"]', hostId: "srv_a", id: "ws_1" };
  const tabKey = (wl.subagentTabKey as (h: string, p: string, s: string) => string)("srv_a", "ag_1", "sub_1");

  const makeCtx = (overrides: Record<string, unknown> = {}) => ({
    ownHost: "srv_a",
    workspaceLayout: (wsId: string) => ({
      open: (target: { panelId: string; params?: Record<string, string> }, opts?: { placement?: { type: string } }) => {
        const paramKey = target.params?.subagentId ?? target.params?.agentId ?? "";
        actions.push(`open:${wsId}:${target.panelId}:${paramKey}:${opts?.placement?.type ?? "focused"}`);
        return { tabId: "t1", paneId: "p1" };
      },
      get: () => ({ focusedTabId: null, tabs: [] }),
      subscribe: () => () => {},
    }),
    activeSubagent: {
      subscribe: () => () => {},
      get: (k: string) => (k === tabKey ? true : undefined),
    },
    hasFocusedSubagentTab: false,
    compact: false,
    p: { foreground: "#fff", muted: "#888", danger: "#f00" },
    g: { titleLine: 18, titleFontSize: 13 },
    settings: { boldActiveTitle: true },
    agentWorkspace: new Map([[parentRef.key, wsRef.key]]),
    workspaceRefs: new Map([[wsRef.key, wsRef]]),
    subagents: {
      dismiss: (_ref: unknown, id: string) => dismissed.push(id),
    },
    view: {
      active: { workspace: wsRef, agent: parentRef },
      navigation: {
        openWorkspace: (r: { id: string }) => actions.push(`ws:${r.id}`),
        openAgent: (r: { id: string }) => actions.push(`agent:${r.id}`),
        openTerminal: () => {},
        openProject: () => {},
      },
      dismiss: () => actions.push("dismiss"),
    },
    guard: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    openContextMenu: (
      title: string,
      _x: number,
      _y: number,
      items: { id: string; label: string; onPress(): void }[],
      details?: unknown,
      showDetailsOnWeb?: boolean,
    ) => {
      openedMenu = { title, items, details, showDetailsOnWeb };
    },
    ...overrides,
  });

  // 1. Running provider sub-agent: active highlight, click opens tab, menu & hover support side-pane open.
  const [subEntry] = sharedRunning.runningEntries(
    new Map([["sub_1", sub("sub_1", { title: "Explore", description: "Trace layout store", subtitle: "Explore · Haiku 4.5" })]]),
    [],
  );
  const subTree = expand(mount(mod.RunningRow, { entry: subEntry, parent: parentRef, depth: 1, ctx: makeCtx() }).tree());
  const subRow = findAll(subTree, (el) => el.type === "Row")[0]!;
  assert.equal(subRow.props.active, true, "focused paseo/subagent marks RunningRow active");
  assert.equal(subRow.props.cardAlways, true);
  assert.ok(textOf(subTree).includes("Trace layout store"));

  subRow.props.onPress();
  assert.deepEqual(plain(actions), ["open:ws_1:paseo/subagent:sub_1:focused", "dismiss"]);

  actions.length = 0;
  const besideBtn = findAll(subTree, (el) => el.props?.accessibilityLabel === "runningOpenBeside")[0]!;
  besideBtn.props.onPress({ stopPropagation() {} });
  assert.deepEqual(plain(actions), ["open:ws_1:paseo/subagent:sub_1:beside", "dismiss"]);

  subRow.props.onContextMenu(10, 20);
  assert.deepEqual(
    plain(openedMenu!.items.map((i) => i.id)),
    ["open-subagent", "open-beside", "open-parent", "copy-title"],
  );

  // 2. Failed provider sub-agent: hover button & menu dismiss it.
  const [failEntry] = sharedRunning.runningEntries(
    new Map([["sub_f", sub("sub_f", { status: "failed", description: "Broken task" })]]),
    [],
  );
  const failTree = expand(mount(mod.RunningRow, { entry: failEntry, parent: parentRef, depth: 1, ctx: makeCtx() }).tree());
  const dismissBtn = findAll(failTree, (el) => el.props?.accessibilityLabel === "runningDismiss")[0]!;
  dismissBtn.props.onPress({ stopPropagation() {} });
  assert.deepEqual(plain(dismissed), ["sub_f"]);

  // 3. Background task on ownHost: pressing opens custom background-work tab; hover offers side-pane + stop; menu offers open & beside.
  actions.length = 0;
  openedMenu = null;
  const [bgEntry] = sharedRunning.runningEntries(undefined, [
    work("bg_1", {
      kind: "shell",
      description: "Watch server",
      command: "npm run dev -- --port 5173 --host 127.0.0.1",
      canStop: true,
    }),
  ]);
  const bgTree = expand(mount(mod.RunningRow, { entry: bgEntry, parent: parentRef, depth: 1, ctx: makeCtx() }).tree());
  const bgRow = findAll(bgTree, (el) => el.type === "Row")[0]!;
  assert.ok(
    textOf(bgTree).includes("npm run dev -- --port 5173 --host 127.0.0.1"),
    "hover card includes full command",
  );

  bgRow.props.onPress({ nativeEvent: { clientX: 40, clientY: 80 } });
  assert.deepEqual(plain(actions), ["open:ws_1:background-work:ag_1:focused", "dismiss"]);
  assert.equal(openedMenu, null);

  actions.length = 0;
  const bgBesideBtn = findAll(bgTree, (el) => el.props?.accessibilityLabel === "runningOpenBeside")[0]!;
  bgBesideBtn.props.onPress({ stopPropagation() {} });
  assert.deepEqual(plain(actions), ["open:ws_1:background-work:ag_1:beside", "dismiss"]);

  bgRow.props.onContextMenu(12, 24);
  const ownBgMenu = currentMenu();
  assert.ok(ownBgMenu);
  assert.deepEqual(
    plain(ownBgMenu.items.map((i) => i.id)),
    ["open-background", "open-beside", "stop", "open-parent", "copy-command", "copy-title"],
  );
  await ownBgMenu.items.find((i) => i.id === "copy-command")!.onPress();
  assert.deepEqual(plain(copied), ["npm run dev -- --port 5173 --host 127.0.0.1"]);

  // 4. Remote host fallback: pressing while already on parent opens details popover; pressing while away switches to parent.
  actions.length = 0;
  openedMenu = null;
  const remoteCtx = makeCtx({ ownHost: "srv_other" });
  const bgRemoteTree = expand(mount(mod.RunningRow, { entry: bgEntry, parent: parentRef, depth: 1, ctx: remoteCtx }).tree());
  findAll(bgRemoteTree, (el) => el.type === "Row")[0]!.props.onPress({ nativeEvent: { clientX: 40, clientY: 80 } });
  assert.deepEqual(plain(actions), [], "does not no-op openAgent when already on parent on remote host");
  const bgMenu = currentMenu();
  assert.ok(bgMenu);
  assert.equal(bgMenu.showDetailsOnWeb, true);
  assert.deepEqual(
    plain(bgMenu.items.map((i) => i.id)),
    ["stop", "open-parent", "copy-command", "copy-title"],
  );

  openedMenu = null;
  const awayCtx = makeCtx({
    ownHost: "srv_other",
    view: {
      active: { workspace: wsRef, agent: { kind: "agent", key: '["srv_a","ag_other"]', hostId: "srv_a", id: "ag_other" } },
      navigation: {
        openWorkspace: (r: { id: string }) => actions.push(`ws:${r.id}`),
        openAgent: (r: { id: string }) => actions.push(`agent:${r.id}`),
        openTerminal: () => {},
        openProject: () => {},
      },
      dismiss: () => actions.push("dismiss"),
    },
  });
  const bgAway = expand(mount(mod.RunningRow, { entry: bgEntry, parent: parentRef, depth: 1, ctx: awayCtx }).tree());
  findAll(bgAway, (el) => el.type === "Row")[0]!.props.onPress();
  assert.deepEqual(plain(actions), ["agent:ag_1"]);
  assert.equal(openedMenu, null);
});
