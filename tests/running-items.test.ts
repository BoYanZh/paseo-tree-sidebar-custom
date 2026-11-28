import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import {
  applySubagentUpdate,
  capEntries,
  clearFailed,
  entryDetail,
  entryIcon,
  entryLabel,
  entryTrails,
  hasFailed,
  isWaitingEntry,
  runningEntries,
  runningOpenByDefault,
  seedSubagents,
  type BackgroundWorkItem,
  type ProviderSubagent,
  type SubagentIndex,
} from "../shared/running-items.ts";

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
  const [f] = runningEntries(new Map([["a", sub("a", { status: "failed" })]]), []);
  assert.equal(entryIcon(f), "CircleX");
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

test("the sub-agent subscription runs per online host, ignores timeline rows and releases on cleanup", async () => {
  type Observer = { update: (message: any) => void };
  const observers = new Map<string, Observer>();
  const released: string[] = [];
  let state: ReadonlyMap<string, SubagentIndex> = new Map();
  let cleanup: (() => void) | undefined;
  const react = {
    useState: () => [state, (update: any) => { state = typeof update === "function" ? update(state) : update; }],
    useEffect: (effect: () => (() => void) | void) => { cleanup = effect() ?? undefined; },
    useCallback: <T extends (...args: any[]) => any>(fn: T) => fn,
    useMemo: <T,>(fn: () => T) => fn(),
    useRef: <T,>(value: T) => ({ current: value }),
    useSyncExternalStore: () => undefined,
  };
  const plugin = {
    useHosts: () => [{ serverId: "one", status: "online" }, { serverId: "off", status: "offline" }],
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
  const source = readFileSync(join(process.cwd(), "client/running-items.ts"), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const shared = await import("../shared/running-items.ts");
  const moduleExports: { useProviderSubagents?: (enabled: boolean) => unknown } = {};
  const require = (name: string) => (name === "react" ? react : name === "../shared/running-items" ? shared : plugin);
  runInNewContext(js, { exports: moduleExports, require, AbortController, Map, Set, JSON });
  moduleExports.useProviderSubagents!(true);
  assert.deepEqual([...observers.keys()], ["one"]);
  const one = observers.get("one")!;
  one.update({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("a") } });
  const before = state;
  one.update({ type: "agent.provider_subagents.update", payload: { kind: "timeline" } });
  one.update({ type: "agent.background_work.update", payload: {} });
  assert.equal(state, before);
  assert.deepEqual([...state.get("one")!.get("p")!.keys()], ["a"]);
  cleanup!();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(released, ["one"]);
  one.update({ type: "agent.provider_subagents.update", payload: { kind: "upsert", subagent: sub("late") } });
  assert.deepEqual([...state.get("one")!.get("p")!.keys()], ["a"]);
});

test("heartbeats and other background kinds wait; shells, monitors and sub-agents work", () => {
  const bg = (kind: string) => ({ type: "background" as const, key: `bg:${kind}`, depth: 0 as const, item: { id: kind, kind, description: null, startedAt: "2026-01-01T00:00:00Z" } });
  const sub = { type: "subagent" as const, key: "sub:a", depth: 0 as const, subagent: { id: "a", parentAgentId: "p", provider: "claude", title: null, description: null, status: "running" as const, createdAt: "", updatedAt: "" } };
  assert.equal(isWaitingEntry(bg("heartbeat")), true);
  assert.equal(isWaitingEntry(bg("shell")), false);
  assert.equal(isWaitingEntry(bg("monitor")), false);
  assert.equal(isWaitingEntry(sub), false);
  assert.equal(runningOpenByDefault([bg("heartbeat")]), false, "only waiting: starts folded");
  assert.equal(runningOpenByDefault([bg("heartbeat"), bg("shell")]), true, "something works: starts open");
  assert.equal(runningOpenByDefault([sub]), true);
});
