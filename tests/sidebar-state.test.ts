import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EMPTY_COLLAPSE_STATE,
  applySidebarStatePatch,
  getSidebarState,
  isGroupOpen,
  normalizeCollapseState,
  patchSidebarState,
  setSidebarState,
  toggleGroupOpen,
  toggleProjectPin,
  type SidebarCollapseState,
} from "../shared/sidebar-state.ts";
import * as sidebarState from "../shared/sidebar-state.ts";
import * as activityFreeze from "../shared/activity-freeze.ts";
import * as sidebarLogic from "../shared/sidebar-logic.ts";
import { registerSidebarState } from "../server/sidebar-state.ts";
import { createReact, loadClient, plain } from "./helpers/client-sandbox.ts";
import { projectOrderKey } from "../shared/project-order.ts";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a closed-by-default group opens and closes, and the choice round-trips", () => {
  const opened = toggleGroupOpen(EMPTY_COLLAPSE_STATE, "idle:p");
  assert.equal(isGroupOpen("idle:p", opened), true);
  assert.equal(isGroupOpen("idle:p", EMPTY_COLLAPSE_STATE), false);
  assert.equal(isGroupOpen("idle:p", toggleGroupOpen(opened, "idle:p")), false);
});

test("project pins persist host + root keys independently from chat pins and folds", () => {
  const mac = projectOrderKey("mac", "/repo");
  const devbox = projectOrderKey("devbox", "/repo");
  const original = { ...EMPTY_COLLAPSE_STATE, levelPins: ["child"], topPins: ["chat"], collapsedProjects: [mac] };
  let state = toggleProjectPin(original, mac);
  state = toggleProjectPin(state, devbox);
  assert.deepEqual(state.projectPins, [mac, devbox]);
  assert.deepEqual(state.topPins, original.topPins);
  assert.deepEqual(state.levelPins, original.levelPins);
  assert.deepEqual(state.collapsedProjects, original.collapsedProjects);
  assert.deepEqual(original.projectPins, []);
  state = toggleProjectPin(state, mac);
  assert.deepEqual(state.projectPins, [devbox]);
  state = toggleProjectPin(state, mac);
  assert.deepEqual(state.projectPins, [devbox, mac], "re-pinning adds the project after existing pins");
  assert.deepEqual(normalizeCollapseState({ ...state, projectPins: ["", mac, mac, devbox] }).projectPins, [mac, devbox]);
});

test("project pin controller saves scoped patches, reorders visible peers and rolls back failed saves", async () => {
  const runtime = createReact();
  const mac = projectOrderKey("mac", "/repo");
  const devbox = projectOrderKey("devbox", "/repo");
  const hidden = projectOrderKey("offline", "/repo");
  let state: SidebarCollapseState | undefined = {
    ...EMPTY_COLLAPSE_STATE,
    projectPins: [mac, hidden, devbox],
    topPins: ["chat"],
    agentPinsMigrated: true,
  };
  let failure = false;
  let errors = 0;
  let invalidated = 0;
  const patches: sidebarState.SidebarStatePatch[] = [];
  const { useSidebarCollapse } = loadClient("client/sidebar/use-sidebar-prefs.ts", [], {
    react: runtime.react,
    modules: {
      "../../shared/sidebar-state": sidebarState,
      "../tree/reveal": { markToggle: () => {} },
      "@getpaseo/plugin/client": {
        useRpc: (rpc: unknown) =>
          rpc === getSidebarState
            ? () => Promise.resolve(state)
            : (patch: sidebarState.SidebarStatePatch) => {
                patches.push(patch);
                if (failure) return Promise.reject(new Error("save failed"));
                return Promise.resolve(applySidebarStatePatch(state ?? EMPTY_COLLAPSE_STATE, patch));
              },
        useSettings: () => ({ status: "loading", values: {}, revision: null, saving: false }),
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: () => { errors++; } }) },
      "@tanstack/react-query": {
        useQuery: () => ({ data: state }),
        useQueryClient: () => ({
          getQueryData: () => state,
          setQueryData: (_key: unknown, next: SidebarCollapseState) => { state = next; },
          invalidateQueries: () => { invalidated++; return Promise.resolve(); },
        }),
      },
    },
  });
  const controller = runtime.mount(() => useSidebarCollapse(true), undefined).tree();
  assert.equal(controller.ready, true);
  controller.reorderProjectPins([devbox, mac]);
  assert.deepEqual(state.projectPins, [devbox, hidden, mac], "hidden pins keep their slots");
  assert.deepEqual(state.topPins, ["chat"]);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].op, "reorderProjectPins");
  await flush();

  controller.toggleProjectPin(mac);
  assert.deepEqual(state.projectPins, [devbox, hidden]);
  await flush();

  const previous = state;
  failure = true;
  controller.toggleProjectPin(devbox);
  assert.deepEqual(state.projectPins, [hidden], "pin updates optimistically");
  await flush();
  assert.equal(state, previous, "a failed save restores the previous pin order");
  assert.equal(errors, 1);
  assert.equal(invalidated, 1);
});

test("setNodesOpen expands or collapses a batch of nodes in one patch", () => {
  const base = { ...EMPTY_COLLAPSE_STATE, expandedNodes: ["a"], collapsedNodes: ["b"] };
  const expanded = applySidebarStatePatch(base, {
    op: "setNodesOpen",
    nodeKeys: ["b", "c"],
    open: true,
    defaultCollapseSubagents: true,
  });
  assert.deepEqual(expanded.expandedNodes, ["a", "b", "c"]);
  assert.deepEqual(expanded.collapsedNodes, []);

  const collapsed = applySidebarStatePatch(expanded, {
    op: "setNodesOpen",
    nodeKeys: ["a", "b", "c"],
    open: false,
    defaultCollapseSubagents: true,
  });
  assert.deepEqual(collapsed.expandedNodes, []);
  assert.deepEqual(collapsed.collapsedNodes, []);
});

test("unloaded sidebar state ignores activity freezes and applies toggle patches without caching EMPTY_COLLAPSE_STATE", async () => {
  const runtime = createReact();
  let cache: SidebarCollapseState | undefined = undefined;
  let serverState: SidebarCollapseState = {
    ...EMPTY_COLLAPSE_STATE,
    projectPins: ["pinned-proj"],
    topPins: ["pinned-chat"],
    agentPinsMigrated: true,
  };
  const patches: sidebarState.SidebarStatePatch[] = [];
  const { useSidebarCollapse } = loadClient("client/sidebar/use-sidebar-prefs.ts", [], {
    react: runtime.react,
    modules: {
      "../../shared/sidebar-state": sidebarState,
      "../tree/reveal": { markToggle: () => {} },
      "@getpaseo/plugin/client": {
        useRpc: (rpc: unknown) =>
          rpc === getSidebarState
            ? () => Promise.resolve(serverState)
            : (patch: sidebarState.SidebarStatePatch) => {
                patches.push(patch);
                serverState = applySidebarStatePatch(serverState, patch);
                return Promise.resolve(serverState);
              },
        useSettings: () => ({ status: "loading", values: {}, revision: null, saving: false }),
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: () => {} }) },
      "@tanstack/react-query": {
        useQuery: () => ({ data: cache }),
        useQueryClient: () => ({
          getQueryData: () => cache,
          setQueryData: (_key: unknown, next: SidebarCollapseState) => { cache = next; },
          invalidateQueries: () => Promise.resolve(),
        }),
      },
    },
  });

  const mounted = runtime.mount(() => useSidebarCollapse(true), undefined);
  assert.equal(mounted.tree().ready, false);

  // An automatic activity-freeze write while state is still loading must not touch cache or RPC.
  mounted.tree().setActivityFreezes({
    a1: { frozenAt: "2026-12-05T10:00:00.000Z", serverAt: "2026-12-07T16:00:00.000Z" },
  });
  assert.equal(cache, undefined);
  assert.equal(patches.length, 0);

  // A user toggle before query resolves patches only that project on the server, preserving pins.
  mounted.tree().toggleProject("proj-1");
  assert.equal(cache, undefined, "does not pollute query cache with EMPTY_COLLAPSE_STATE");
  await flush();
  assert.deepEqual(plain(patches), [{ op: "setProjectCollapsed", projectStableKey: "proj-1", collapsed: true }]);
  const readCache = () => cache as SidebarCollapseState | undefined;
  assert.deepEqual(plain(readCache()?.projectPins), ["pinned-proj"]);
  assert.deepEqual(plain(readCache()?.topPins), ["pinned-chat"]);
  assert.deepEqual(plain(readCache()?.collapsedProjects), ["proj-1"]);
});

test("useActivityFreeze waits until stateReady before saving freezes", () => {
  const baseRuntime = createReact();
  const pendingEffects: (() => void)[] = [];
  const reactWithEffects = {
    ...baseRuntime.react,
    useEffect(fn: () => void) {
      baseRuntime.react.useEffect();
      pendingEffects.push(fn);
    },
  };
  let agents: { key: string; items: { key: string }[] }[] = [
    { key: "idle\u001f1\u001f2026-12-05T10:00:00.000Z", items: [{ key: "a1" }] },
  ];
  const saved: activityFreeze.ActivityFreezeMap[] = [];
  const { useActivityFreeze } = loadClient("client/sidebar/use-activity-freeze.ts", [], {
    react: reactWithEffects,
    modules: {
      "@getpaseo/plugin/client": { useAgents: () => agents },
      "../../shared/sidebar-logic": sidebarLogic,
      "../../shared/activity-freeze": activityFreeze,
    },
  });

  let ready = false;
  let savedFreezes: activityFreeze.ActivityFreezeMap | undefined = undefined;
  const mounted = baseRuntime.mount(
    () => useActivityFreeze(() => true, savedFreezes, (next: activityFreeze.ActivityFreezeMap) => saved.push(next), ready),
    undefined,
  );
  while (pendingEffects.length) pendingEffects.shift()!();
  assert.equal(saved.length, 0);

  // Attention clears before sidebar.state.get resolves: freeze applies locally, zero RPC saves yet.
  agents = [{ key: "idle\u001f0\u001f2026-12-07T16:00:00.000Z", items: [{ key: "a1" }] }];
  mounted.update(undefined);
  while (pendingEffects.length) pendingEffects.shift()!();
  assert.equal(saved.length, 0);
  assert.deepEqual(plain(mounted.tree()), {
    a1: { frozenAt: "2026-12-05T10:00:00.000Z", serverAt: "2026-12-07T16:00:00.000Z" },
  });

  // Once stateReady becomes true, the captured freeze is persisted cleanly.
  ready = true;
  savedFreezes = {};
  mounted.update(undefined);
  while (pendingEffects.length) pendingEffects.shift()!();
  assert.equal(saved.length, 1);
  assert.deepEqual(plain(saved[0]), {
    a1: { frozenAt: "2026-12-05T10:00:00.000Z", serverAt: "2026-12-07T16:00:00.000Z" },
  });
});

test("server patchSidebarState merges scoped updates and legacy setSidebarState rejects uninitialized wipes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tree-sidebar-patch-"));
  try {
    const file = join(dir, "sidebar-state.json");
    const initial: SidebarCollapseState = {
      projectPins: ["proj-a"],
      collapsedProjects: ["proj-b"],
      expandedNodes: ["node-1"],
      collapsedNodes: [],
      levelPins: ["node-2"],
      topPins: ["chat-1"],
      agentPinsMigrated: true,
    };
    await writeFile(file, JSON.stringify(initial));
    const handlers = new Map<unknown, (input: unknown) => Promise<SidebarCollapseState>>();
    registerSidebarState({ handle: (rpc: unknown, handler: never) => handlers.set(rpc, handler) } as never, file);

    const patch = handlers.get(patchSidebarState)!;
    const set = handlers.get(setSidebarState)!;

    // Legacy client sending EMPTY_COLLAPSE_STATE (agentPinsMigrated: false) cannot wipe saved structure.
    const blocked = await set({
      ...EMPTY_COLLAPSE_STATE,
      activityFreezes: { c1: { frozenAt: "2026-12-05T10:00:00.000Z", serverAt: "2026-12-07T16:00:00.000Z" } },
    });
    assert.deepEqual(blocked.projectPins, ["proj-a"]);
    assert.deepEqual(blocked.topPins, ["chat-1"]);
    assert.equal(blocked.agentPinsMigrated, true);
    assert.deepEqual(blocked.activityFreezes, {
      c1: { frozenAt: "2026-12-05T10:00:00.000Z", serverAt: "2026-12-07T16:00:00.000Z" },
    });

    // Scoped patch from a second client only changes the targeted field.
    const afterFreezeClear = await patch({ op: "setActivityFreezes", activityFreezes: {} });
    assert.equal(afterFreezeClear.activityFreezes, undefined);
    assert.deepEqual(afterFreezeClear.projectPins, ["proj-a"]);
    assert.deepEqual(afterFreezeClear.topPins, ["chat-1"]);

    const [afterPin, afterFold] = await Promise.all([
      patch({ op: "setTopPins", agentKeys: ["chat-2"], pinned: true }),
      patch({ op: "setProjectCollapsed", projectStableKey: "proj-c", collapsed: true }),
    ]);
    assert.deepEqual(afterFold.topPins, ["chat-1", "chat-2"]);
    assert.deepEqual(afterFold.collapsedProjects, ["proj-b", "proj-c"]);
    assert.deepEqual(afterPin.projectPins, ["proj-a"]);

    const onDisk = JSON.parse(await readFile(file, "utf8")) as SidebarCollapseState;
    assert.deepEqual(onDisk.topPins, ["chat-1", "chat-2"]);
    assert.deepEqual(onDisk.collapsedProjects, ["proj-b", "proj-c"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
