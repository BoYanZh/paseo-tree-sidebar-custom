import assert from "node:assert/strict";
import test from "node:test";
import {
  EMPTY_LIVE_SESSION_SORT_INPUTS,
  applyActiveSessionFreeze,
  reconcileActiveSessionFreeze,
  resolveActiveSessionTarget,
  type ActiveSessionFreeze,
  type ActiveSessionTarget,
  type LiveSessionSortInputs,
} from "../shared/active-session-freeze.ts";
import {
  orderHostSessionRoots,
  orderProjectBlocks,
  projectSessionRanks,
  sectionSessionRootsByStatus,
} from "../shared/host-sessions.ts";
import { sortSessionTreeByActivity, type NodeMeta } from "../shared/sidebar-logic.ts";
import { computeDescendantSummaries, type AgentStatusEntry } from "../shared/sidebar-perf.ts";
import type { ProjectTree, TreeNode } from "../shared/tree.ts";

function makeLive(entries: {
  nodeMeta?: Record<string, NodeMeta>;
  agentStatus?: Record<string, AgentStatusEntry>;
  providerCounts?: Record<string, number>;
}): LiveSessionSortInputs {
  return {
    nodeMeta: new Map(Object.entries(entries.nodeMeta ?? {})),
    agentStatus: new Map(Object.entries(entries.agentStatus ?? {})),
    providerCounts: new Map(Object.entries(entries.providerCounts ?? {})),
  };
}

function meta(lastActivityMs: number, lastPromptMs = 0, createdMs = 100): NodeMeta {
  return { lastPromptMs, lastActivityMs, createdMs };
}

test("status grouping: holds clicked unread session in review until switching away or exiting", () => {
  const rows: { node: TreeNode }[] = [
    { node: { kind: "workspace", key: "ws-a", agentKey: "agent-a", children: [] } },
    { node: { kind: "workspace", key: "ws-b", agentKey: "agent-b", children: [] } },
    { node: { kind: "workspace", key: "ws-c", agentKey: "agent-c", children: [] } },
  ];
  const blocks: ProjectTree[] = [{ projectKey: "p1", roots: rows.map((r) => r.node) }];

  const live0 = makeLive({
    nodeMeta: {
      "agent-a": meta(2000),
      "ws-a": meta(2000, 2000),
      "agent-b": meta(1000),
      "ws-b": meta(1000, 1000),
      "agent-c": meta(3000),
      "ws-c": meta(3000, 3000),
    },
    agentStatus: {
      "agent-a": { bucket: "attention", activeTurn: false },
      "agent-b": { bucket: "attention", activeTurn: false },
      "agent-c": { bucket: "done", activeTurn: false },
    },
  });

  const sectionsFor = (inputs: LiveSessionSortInputs) => {
    const summaries = computeDescendantSummaries(blocks, inputs.agentStatus, inputs.providerCounts);
    return sectionSessionRootsByStatus(rows, inputs.agentStatus, summaries, inputs.nodeMeta).map(
      ([section, list]) => [section, list.map((r) => r.node.key)] as const,
    );
  };

  assert.deepEqual(sectionsFor(live0), [
    ["review", ["ws-a", "ws-b"]],
    ["done", ["ws-c"]],
  ]);

  // Click into agent-a: Paseo clears attention -> done in the very same render.
  const targetA: ActiveSessionTarget = { agentKey: "agent-a", workspaceKey: "ws-a" };
  const live1 = makeLive({
    nodeMeta: {
      "agent-a": meta(2000),
      "ws-a": meta(2000, 2000),
      "agent-b": meta(1000),
      "ws-b": meta(1000, 1000),
      "agent-c": meta(3000),
      "ws-c": meta(3000, 3000),
    },
    agentStatus: {
      "agent-a": { bucket: "done", activeTurn: false },
      "agent-b": { bucket: "attention", activeTurn: false },
      "agent-c": { bucket: "done", activeTurn: false },
    },
  });

  let freeze: ActiveSessionFreeze | null = reconcileActiveSessionFreeze(null, live0, targetA, live1);
  assert.deepEqual(sectionsFor(applyActiveSessionFreeze(live1, freeze)), [
    ["review", ["ws-a", "ws-b"]],
    ["done", ["ws-c"]],
  ]);

  // While still in agent-a, user sends a prompt (running + newer timestamp): still stays in review!
  const live2 = makeLive({
    nodeMeta: {
      "agent-a": meta(5000),
      "ws-a": meta(5000, 5000),
      "agent-b": meta(1000),
      "ws-b": meta(1000, 1000),
      "agent-c": meta(3000),
      "ws-c": meta(3000, 3000),
    },
    agentStatus: {
      "agent-a": { bucket: "running", activeTurn: true },
      "agent-b": { bucket: "attention", activeTurn: false },
      "agent-c": { bucket: "done", activeTurn: false },
    },
  });
  freeze = reconcileActiveSessionFreeze(freeze, live1, targetA, live2);
  assert.deepEqual(sectionsFor(applyActiveSessionFreeze(live2, freeze)), [
    ["review", ["ws-a", "ws-b"]],
    ["done", ["ws-c"]],
  ]);

  // Switch to agent-b (and agent-b clears attention -> done in the same render):
  // agent-a immediately moves to running, while agent-b stays in review!
  const targetB: ActiveSessionTarget = { agentKey: "agent-b", workspaceKey: "ws-b" };
  const live3 = makeLive({
    nodeMeta: {
      "agent-a": meta(5000),
      "ws-a": meta(5000, 5000),
      "agent-b": meta(1000),
      "ws-b": meta(1000, 1000),
      "agent-c": meta(3000),
      "ws-c": meta(3000, 3000),
    },
    agentStatus: {
      "agent-a": { bucket: "running", activeTurn: true },
      "agent-b": { bucket: "done", activeTurn: false },
      "agent-c": { bucket: "done", activeTurn: false },
    },
  });
  freeze = reconcileActiveSessionFreeze(freeze, live2, targetB, live3);
  assert.deepEqual(sectionsFor(applyActiveSessionFreeze(live3, freeze)), [
    ["review", ["ws-b"]],
    ["running", ["ws-a"]],
    ["done", ["ws-c"]],
  ]);

  // Exit agent-b (no active session): agent-b now moves to done!
  freeze = reconcileActiveSessionFreeze(freeze, live3, null, live3);
  assert.equal(freeze, null);
  assert.deepEqual(sectionsFor(applyActiveSessionFreeze(live3, freeze)), [
    ["running", ["ws-a"]],
    ["done", ["ws-c", "ws-b"]],
  ]);
});

test("project grouping: holds both row order within project and project rank until leaving session", () => {
  const blocks: ProjectTree[] = [
    {
      projectKey: "proj-1",
      roots: [
        { kind: "workspace", key: "ws-1a", agentKey: "a1", children: [] },
        { kind: "workspace", key: "ws-1b", agentKey: "a2", children: [] },
      ],
    },
    {
      projectKey: "proj-2",
      roots: [{ kind: "workspace", key: "ws-2a", agentKey: "b1", children: [] }],
    },
  ];
  const agentWorkspace = new Map([
    ["a1", "ws-1a"],
    ["a2", "ws-1b"],
    ["b1", "ws-2a"],
  ]);

  const live0 = makeLive({
    nodeMeta: {
      a1: meta(3000),
      "ws-1a": meta(3000, 3000),
      a2: meta(1000),
      "ws-1b": meta(1000, 1000),
      b1: meta(2000),
      "ws-2a": meta(2000, 2000),
    },
    agentStatus: {
      a1: { bucket: "done", activeTurn: false },
      a2: { bucket: "done", activeTurn: false },
      b1: { bucket: "running", activeTurn: true },
    },
  });

  const layoutFor = (inputs: LiveSessionSortInputs) => {
    const sortedBlocks = blocks.map((b) => ({
      ...b,
      roots: sortSessionTreeByActivity(b.roots, inputs.nodeMeta),
    }));
    const ranks = projectSessionRanks(sortedBlocks, inputs.agentStatus, inputs.nodeMeta, agentWorkspace);
    return orderProjectBlocks(sortedBlocks, ranks).map((b) => [b.projectKey, b.roots.map((r) => r.key)] as const);
  };

  // Before clicking: proj-2 is first (running), proj-1 has [ws-1a, ws-1b].
  assert.deepEqual(layoutFor(live0), [
    ["proj-2", ["ws-2a"]],
    ["proj-1", ["ws-1a", "ws-1b"]],
  ]);

  // Click into a2 (ws-1b) and send a prompt -> live a2 becomes running at 9000.
  const targetA2: ActiveSessionTarget = { agentKey: "a2", workspaceKey: "ws-1b" };
  const live1 = makeLive({
    nodeMeta: {
      a1: meta(3000),
      "ws-1a": meta(3000, 3000),
      a2: meta(9000),
      "ws-1b": meta(9000, 9000),
      b1: meta(2000),
      "ws-2a": meta(2000, 2000),
    },
    agentStatus: {
      a1: { bucket: "done", activeTurn: false },
      a2: { bucket: "running", activeTurn: true },
      b1: { bucket: "running", activeTurn: true },
    },
  });

  let freeze = reconcileActiveSessionFreeze(null, live0, targetA2, live1);
  // While inside a2: proj-2 stays first and ws-1b stays second inside proj-1!
  assert.deepEqual(layoutFor(applyActiveSessionFreeze(live1, freeze)), [
    ["proj-2", ["ws-2a"]],
    ["proj-1", ["ws-1a", "ws-1b"]],
  ]);

  // Leave a2 -> proj-1 jumps above proj-2 (both running, higher lastPromptMs) and ws-1b moves to top of proj-1!
  freeze = reconcileActiveSessionFreeze(freeze, live1, null, live1);
  assert.deepEqual(layoutFor(applyActiveSessionFreeze(live1, freeze)), [
    ["proj-1", ["ws-1b", "ws-1a"]],
    ["proj-2", ["ws-2a"]],
  ]);
});

test("host grouping: holds priority and timestamp order while active", () => {
  const rows: { node: TreeNode }[] = [
    { node: { kind: "workspace", key: "ws-a", agentKey: "agent-a", children: [] } },
    { node: { kind: "workspace", key: "ws-b", agentKey: "agent-b", children: [] } },
  ];
  const blocks: ProjectTree[] = [{ projectKey: "p1", roots: rows.map((r) => r.node) }];
  const levelPinOrder = new Map<string, number>();

  const live0 = makeLive({
    nodeMeta: {
      "agent-a": meta(1000),
      "ws-a": meta(1000, 1000),
      "agent-b": meta(2000),
      "ws-b": meta(2000, 2000),
    },
    agentStatus: {
      "agent-a": { bucket: "attention", activeTurn: false },
      "agent-b": { bucket: "running", activeTurn: true },
    },
  });

  const orderFor = (inputs: LiveSessionSortInputs) => {
    const summaries = computeDescendantSummaries(blocks, inputs.agentStatus, inputs.providerCounts);
    return orderHostSessionRoots(rows, {
      sortMode: "last_activity",
      nodeMeta: inputs.nodeMeta,
      levelPinOrder,
      status: inputs.agentStatus,
      summaries,
    }).map((r) => r.node.key);
  };

  assert.deepEqual(orderFor(live0), ["ws-a", "ws-b"]);

  // Click agent-a -> attention clears to done.
  const targetA: ActiveSessionTarget = { agentKey: "agent-a", workspaceKey: "ws-a" };
  const live1 = makeLive({
    nodeMeta: {
      "agent-a": meta(1000),
      "ws-a": meta(1000, 1000),
      "agent-b": meta(2000),
      "ws-b": meta(2000, 2000),
    },
    agentStatus: {
      "agent-a": { bucket: "done", activeTurn: false },
      "agent-b": { bucket: "running", activeTurn: true },
    },
  });
  let freeze = reconcileActiveSessionFreeze(null, live0, targetA, live1);
  assert.deepEqual(orderFor(applyActiveSessionFreeze(live1, freeze)), ["ws-a", "ws-b"]);

  // Leave agent-a -> drops below running ws-b.
  freeze = reconcileActiveSessionFreeze(freeze, live1, null, live1);
  assert.deepEqual(orderFor(applyActiveSessionFreeze(live1, freeze)), ["ws-b", "ws-a"]);
});

test("resolveActiveSessionTarget unifies workspace-only, primary-agent, and focused-subagent views", () => {
  const rowAgentByWorkspace = new Map([["ws-1", "agent-1"]]);
  const agentWorkspace = new Map([
    ["agent-1", "ws-1"],
    ["child-1", "ws-1"],
  ]);

  assert.equal(
    resolveActiveSessionTarget({
      activeAgentKey: null,
      activeWorkspaceKey: null,
      focusedSubagentParentKey: null,
      rowAgentByWorkspace,
      agentWorkspace,
    }),
    null,
  );

  // Opening workspace before agent focuses resolves to the same target as opening its primary agent.
  const fromWs = resolveActiveSessionTarget({
    activeAgentKey: null,
    activeWorkspaceKey: "ws-1",
    focusedSubagentParentKey: null,
    rowAgentByWorkspace,
    agentWorkspace,
  });
  const fromAgent = resolveActiveSessionTarget({
    activeAgentKey: "agent-1",
    activeWorkspaceKey: "ws-1",
    focusedSubagentParentKey: null,
    rowAgentByWorkspace,
    agentWorkspace,
  });
  const fromSubagentTab = resolveActiveSessionTarget({
    activeAgentKey: null,
    activeWorkspaceKey: "ws-1",
    focusedSubagentParentKey: "agent-1",
    rowAgentByWorkspace,
    agentWorkspace,
  });
  assert.deepEqual(fromWs, { agentKey: "agent-1", workspaceKey: "ws-1" });
  assert.deepEqual(fromAgent, fromWs);
  assert.deepEqual(fromSubagentTab, fromWs);

  // Child agent resolves to itself plus its shared workspace.
  assert.deepEqual(
    resolveActiveSessionTarget({
      activeAgentKey: "child-1",
      activeWorkspaceKey: "ws-1",
      focusedSubagentParentKey: null,
      rowAgentByWorkspace,
      agentWorkspace,
    }),
    { agentKey: "child-1", workspaceKey: "ws-1" },
  );

  // Empty workspace resolves with agentKey: null.
  assert.deepEqual(
    resolveActiveSessionTarget({
      activeAgentKey: null,
      activeWorkspaceKey: "ws-empty",
      focusedSubagentParentKey: null,
      rowAgentByWorkspace,
      agentWorkspace,
    }),
    { agentKey: null, workspaceKey: "ws-empty" },
  );
});

test("backfills late-loaded metadata on mount and reuses live map references when unchanged", () => {
  const targetA: ActiveSessionTarget = { agentKey: "a", workspaceKey: "ws-a" };

  // Initial mount while session metadata has not loaded yet.
  const emptyFreeze = reconcileActiveSessionFreeze(
    null,
    EMPTY_LIVE_SESSION_SORT_INPUTS,
    targetA,
    EMPTY_LIVE_SESSION_SORT_INPUTS,
  );
  assert.equal(applyActiveSessionFreeze(EMPTY_LIVE_SESSION_SORT_INPUTS, emptyFreeze), EMPTY_LIVE_SESSION_SORT_INPUTS);

  // Metadata arrives for the first time -> backfilled, and live maps are reused because they match.
  const loaded = makeLive({
    nodeMeta: { a: meta(1000), "ws-a": meta(1000, 1000) },
    agentStatus: { a: { bucket: "done", activeTurn: false } },
    providerCounts: {},
  });
  const backfilled = reconcileActiveSessionFreeze(emptyFreeze, EMPTY_LIVE_SESSION_SORT_INPUTS, targetA, loaded);
  assert.equal(applyActiveSessionFreeze(loaded, backfilled), loaded);

  // Subsequent provider subagent spawn while still active is frozen until leaving.
  const spawned = makeLive({
    nodeMeta: { a: meta(1000), "ws-a": meta(1000, 1000) },
    agentStatus: { a: { bucket: "done", activeTurn: false } },
    providerCounts: { a: 2 },
  });
  const stillFrozen = reconcileActiveSessionFreeze(backfilled, loaded, targetA, spawned);
  const applied = applyActiveSessionFreeze(spawned, stillFrozen);
  assert.equal(applied.nodeMeta, spawned.nodeMeta);
  assert.equal(applied.agentStatus, spawned.agentStatus);
  assert.equal(applied.providerCounts.get("a"), undefined);
});
