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
  reconcileProjectRanks,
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

test("status grouping: holds active project across same-project chat switches and releases when switching projects or exiting", () => {
  const rows: { node: TreeNode }[] = [
    { node: { kind: "workspace", key: "ws-a", agentKey: "agent-a", children: [] } },
    { node: { kind: "workspace", key: "ws-b", agentKey: "agent-b", children: [] } },
    { node: { kind: "workspace", key: "ws-c", agentKey: "agent-c", children: [] } },
  ];
  const blocks: ProjectTree[] = [
    { projectKey: "p1", roots: [rows[0]!.node, rows[1]!.node] },
    { projectKey: "p2", roots: [rows[2]!.node] },
  ];
  const agentWorkspace = new Map([
    ["agent-a", "ws-a"],
    ["agent-b", "ws-b"],
    ["agent-c", "ws-c"],
  ]);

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

  // Click into agent-a (p1): Paseo clears attention -> done in the very same render.
  const targetA: ActiveSessionTarget = { agentKey: "agent-a", workspaceKey: "ws-a", projectKey: "p1" };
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

  let freeze: ActiveSessionFreeze | null = reconcileActiveSessionFreeze(
    null,
    live0,
    targetA,
    live1,
    blocks,
    agentWorkspace,
  );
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
  freeze = reconcileActiveSessionFreeze(freeze, live1, targetA, live2, blocks, agentWorkspace);
  assert.deepEqual(sectionsFor(applyActiveSessionFreeze(live2, freeze)), [
    ["review", ["ws-a", "ws-b"]],
    ["done", ["ws-c"]],
  ]);

  // Switch to agent-b in the SAME project p1 (and agent-b clears attention -> done):
  // BOTH agent-a and agent-b stay frozen in review!
  const targetB: ActiveSessionTarget = { agentKey: "agent-b", workspaceKey: "ws-b", projectKey: "p1" };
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
  freeze = reconcileActiveSessionFreeze(freeze, live2, targetB, live3, blocks, agentWorkspace);
  assert.deepEqual(sectionsFor(applyActiveSessionFreeze(live3, freeze)), [
    ["review", ["ws-a", "ws-b"]],
    ["done", ["ws-c"]],
  ]);

  // Switch to agent-c in a DIFFERENT project p2 (and agent-c starts running):
  // p1 is immediately released (agent-a moves to running, agent-b moves to done), while agent-c stays in done!
  const targetC: ActiveSessionTarget = { agentKey: "agent-c", workspaceKey: "ws-c", projectKey: "p2" };
  const live4 = makeLive({
    nodeMeta: {
      "agent-a": meta(5000),
      "ws-a": meta(5000, 5000),
      "agent-b": meta(1000),
      "ws-b": meta(1000, 1000),
      "agent-c": meta(6000),
      "ws-c": meta(6000, 6000),
    },
    agentStatus: {
      "agent-a": { bucket: "running", activeTurn: true },
      "agent-b": { bucket: "done", activeTurn: false },
      "agent-c": { bucket: "running", activeTurn: true },
    },
  });
  freeze = reconcileActiveSessionFreeze(freeze, live3, targetC, live4, blocks, agentWorkspace);
  assert.deepEqual(sectionsFor(applyActiveSessionFreeze(live4, freeze)), [
    ["running", ["ws-a"]],
    ["done", ["ws-c", "ws-b"]],
  ]);

  // Exit agent-c (no active session): p2 is released and agent-c moves to running!
  freeze = reconcileActiveSessionFreeze(freeze, live4, null, live4, blocks, agentWorkspace);
  assert.equal(freeze, null);
  assert.deepEqual(sectionsFor(applyActiveSessionFreeze(live4, freeze)), [
    ["running", ["ws-c", "ws-a"]],
    ["done", ["ws-b"]],
  ]);
});

test("project grouping: keeps entire active project order and rank frozen across chat switches and sibling updates", () => {
  const blocks: ProjectTree[] = [
    {
      projectKey: "proj-1",
      roots: [
        { kind: "workspace", key: "ws-1a", agentKey: "a1", children: [] },
        { kind: "workspace", key: "ws-1b", agentKey: "a2", children: [] },
        { kind: "workspace", key: "ws-1c", agentKey: "a3", children: [] },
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
    ["a3", "ws-1c"],
    ["b1", "ws-2a"],
  ]);

  const live0 = makeLive({
    nodeMeta: {
      a1: meta(3000),
      "ws-1a": meta(3000, 3000),
      a2: meta(2000),
      "ws-1b": meta(2000, 2000),
      a3: meta(1000),
      "ws-1c": meta(1000, 1000),
      b1: meta(2500),
      "ws-2a": meta(2500, 2500),
    },
    agentStatus: {
      a1: { bucket: "done", activeTurn: false },
      a2: { bucket: "done", activeTurn: false },
      a3: { bucket: "done", activeTurn: false },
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

  // Before clicking: proj-2 is first (running), proj-1 has [ws-1a, ws-1b, ws-1c].
  assert.deepEqual(layoutFor(live0), [
    ["proj-2", ["ws-2a"]],
    ["proj-1", ["ws-1a", "ws-1b", "ws-1c"]],
  ]);

  // Click into a2 (ws-1b) and send a prompt -> live a2 becomes running at 9000.
  const targetA2: ActiveSessionTarget = { agentKey: "a2", workspaceKey: "ws-1b", projectKey: "proj-1" };
  const live1 = makeLive({
    nodeMeta: {
      a1: meta(3000),
      "ws-1a": meta(3000, 3000),
      a2: meta(9000),
      "ws-1b": meta(9000, 9000),
      a3: meta(1000),
      "ws-1c": meta(1000, 1000),
      b1: meta(2500),
      "ws-2a": meta(2500, 2500),
    },
    agentStatus: {
      a1: { bucket: "done", activeTurn: false },
      a2: { bucket: "running", activeTurn: true },
      a3: { bucket: "done", activeTurn: false },
      b1: { bucket: "running", activeTurn: true },
    },
  });

  let freeze = reconcileActiveSessionFreeze(null, live0, targetA2, live1, blocks, agentWorkspace);
  assert.deepEqual(layoutFor(applyActiveSessionFreeze(live1, freeze)), [
    ["proj-2", ["ws-2a"]],
    ["proj-1", ["ws-1a", "ws-1b", "ws-1c"]],
  ]);

  // Switch to a1 in the SAME proj-1, AND unvisited sibling a3 gets attention at 10000:
  // Order inside proj-1 and proj-1's rank STILL do not change!
  const targetA1: ActiveSessionTarget = { agentKey: "a1", workspaceKey: "ws-1a", projectKey: "proj-1" };
  const live2 = makeLive({
    nodeMeta: {
      a1: meta(3000),
      "ws-1a": meta(3000, 3000),
      a2: meta(9000),
      "ws-1b": meta(9000, 9000),
      a3: meta(10000),
      "ws-1c": meta(10000, 10000),
      b1: meta(2500),
      "ws-2a": meta(2500, 2500),
    },
    agentStatus: {
      a1: { bucket: "done", activeTurn: false },
      a2: { bucket: "running", activeTurn: true },
      a3: { bucket: "attention", activeTurn: false },
      b1: { bucket: "running", activeTurn: true },
    },
  });
  freeze = reconcileActiveSessionFreeze(freeze, live1, targetA1, live2, blocks, agentWorkspace);
  assert.deepEqual(layoutFor(applyActiveSessionFreeze(live2, freeze)), [
    ["proj-2", ["ws-2a"]],
    ["proj-1", ["ws-1a", "ws-1b", "ws-1c"]],
  ]);

  // Switch to b1 in proj-2 -> proj-1 immediately unfreezes: proj-1 jumps above proj-2 (attention)
  // and its rows reorder to [ws-1c, ws-1b, ws-1a]!
  const targetB1: ActiveSessionTarget = { agentKey: "b1", workspaceKey: "ws-2a", projectKey: "proj-2" };
  freeze = reconcileActiveSessionFreeze(freeze, live2, targetB1, live2, blocks, agentWorkspace);
  assert.deepEqual(layoutFor(applyActiveSessionFreeze(live2, freeze)), [
    ["proj-1", ["ws-1c", "ws-1b", "ws-1a"]],
    ["proj-2", ["ws-2a"]],
  ]);
});

test("project grouping: archiving the rank-leading chat holds project order until switching projects", () => {
  const newest: TreeNode = { kind: "workspace", key: "ws-new", agentKey: "new", children: [] };
  const older: TreeNode = { kind: "workspace", key: "ws-old", agentKey: "old", children: [] };
  const other: TreeNode = { kind: "workspace", key: "ws-other", agentKey: "other", children: [] };
  const live = makeLive({
    nodeMeta: {
      "ws-new": meta(3000, 3000),
      "ws-old": meta(1000, 1000),
      "ws-other": meta(2000, 2000),
    },
    agentStatus: { new: { bucket: "attention", activeTurn: false } },
  });
  const ranksFor = (blocks: ProjectTree[]) => projectSessionRanks(blocks, live.agentStatus, live.nodeMeta, new Map());
  const before = [{ projectKey: "a", roots: [newest, older] }, { projectKey: "b", roots: [other] }];
  const snapshot = reconcileProjectRanks(null, "a", ranksFor(before));
  assert.ok(snapshot);

  const after = [{ projectKey: "b", roots: [other] }, { projectKey: "a", roots: [older] }];
  const liveRanks = ranksFor(after);
  for (const selected of ["a", null]) {
    const held = reconcileProjectRanks(snapshot, selected, liveRanks);
    assert.ok(held);
    const ordered = orderProjectBlocks(after, held.ranks);
    assert.deepEqual(ordered.map((b) => b.projectKey), ["a", "b"]);
    assert.deepEqual(ordered[0]?.roots, [older]);
  }

  const cleared = reconcileProjectRanks(snapshot, null, liveRanks);
  const switched = reconcileProjectRanks(cleared, "b", liveRanks);
  assert.ok(switched);
  assert.deepEqual(orderProjectBlocks(after, switched.ranks).map((b) => b.projectKey), ["b", "a"]);
});

test("project grouping: a newly opened project ranks by its first chat's creation before any prompt", () => {
  const existing: ProjectTree = {
    projectKey: "existing", roots: [{ kind: "workspace", key: "existing-ws", agentKey: "existing-chat", children: [] }],
  };
  const empty: ProjectTree = { projectKey: "new", roots: [] };
  const created: ProjectTree = {
    ...empty, roots: [{ kind: "workspace", key: "new-ws", agentKey: "new-chat", children: [] }],
  };
  const live = makeLive({ nodeMeta: {
    "existing-ws": meta(1000, 1000),
    "new-chat": meta(2500, 0, 2000),
  } });
  const ranksFor = (blocks: ProjectTree[]) => projectSessionRanks(blocks, live.agentStatus, live.nodeMeta, new Map());
  const before = reconcileProjectRanks(null, "existing", ranksFor([existing, empty]));
  const opened = reconcileProjectRanks(before, "new", ranksFor([existing, empty]));
  const after = reconcileProjectRanks(opened, "new", ranksFor([existing, created]));
  assert.ok(after);
  assert.deepEqual(orderProjectBlocks([existing, created], after.ranks).map((b) => b.projectKey), ["new", "existing"]);

  const archived = reconcileProjectRanks(after, null, ranksFor([existing, empty]));
  assert.equal(archived, after);
  const switched = reconcileProjectRanks(archived, "existing", ranksFor([existing, empty]));
  assert.ok(switched);
  assert.deepEqual(orderProjectBlocks([existing, empty], switched.ranks).map((b) => b.projectKey), ["existing", "new"]);
});

test("host grouping: holds priority and timestamp order while active in same project", () => {
  const rows: { node: TreeNode }[] = [
    { node: { kind: "workspace", key: "ws-a", agentKey: "agent-a", children: [] } },
    { node: { kind: "workspace", key: "ws-b", agentKey: "agent-b", children: [] } },
  ];
  const blocks: ProjectTree[] = [
    { projectKey: "p1", roots: [rows[0]!.node] },
    { projectKey: "p2", roots: [rows[1]!.node] },
  ];
  const agentWorkspace = new Map([
    ["agent-a", "ws-a"],
    ["agent-b", "ws-b"],
  ]);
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
  const targetA: ActiveSessionTarget = { agentKey: "agent-a", workspaceKey: "ws-a", projectKey: "p1" };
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
  let freeze = reconcileActiveSessionFreeze(null, live0, targetA, live1, blocks, agentWorkspace);
  assert.deepEqual(orderFor(applyActiveSessionFreeze(live1, freeze)), ["ws-a", "ws-b"]);

  // Leave agent-a -> drops below running ws-b.
  freeze = reconcileActiveSessionFreeze(freeze, live1, null, live1, blocks, agentWorkspace);
  assert.deepEqual(orderFor(applyActiveSessionFreeze(live1, freeze)), ["ws-b", "ws-a"]);
});

test("resolveActiveSessionTarget unifies workspace-only, primary-agent, focused-subagent, and delegated-child views", () => {
  const rowAgentByWorkspace = new Map([["ws-1", "agent-1"]]);
  const agentWorkspace = new Map([
    ["agent-1", "ws-1"],
    ["child-1", "ws-1"],
    ["delegated-child", "ws-2"],
    ["agent-2", "ws-2"],
  ]);
  const workspaceProject = new Map([
    ["ws-1", "proj-1"],
    ["ws-2", "proj-2"],
    ["ws-empty", "proj-1"],
  ]);
  const tree: ProjectTree[] = [
    {
      projectKey: "proj-1",
      roots: [
        {
          kind: "workspace",
          key: "ws-1",
          agentKey: "agent-1",
          children: [
            { kind: "agent", key: "child-1", ownsWorkspace: false, children: [] },
            { kind: "agent", key: "delegated-child", ownsWorkspace: false, foreignProject: "proj-2", children: [] },
          ],
        },
      ],
      idle: [{ kind: "workspace", key: "ws-empty", agentKey: null, children: [] }],
    },
    {
      projectKey: "proj-2",
      roots: [{ kind: "workspace", key: "ws-2", agentKey: "agent-2", children: [] }],
    },
  ];

  assert.equal(
    resolveActiveSessionTarget({
      activeAgentKey: null,
      activeWorkspaceKey: null,
      focusedSubagentParentKey: null,
      rowAgentByWorkspace,
      agentWorkspace,
      workspaceProject,
      tree,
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
    workspaceProject,
    tree,
  });
  const fromAgent = resolveActiveSessionTarget({
    activeAgentKey: "agent-1",
    activeWorkspaceKey: "ws-1",
    focusedSubagentParentKey: null,
    rowAgentByWorkspace,
    agentWorkspace,
    workspaceProject,
    tree,
  });
  const fromSubagentTab = resolveActiveSessionTarget({
    activeAgentKey: null,
    activeWorkspaceKey: "ws-1",
    focusedSubagentParentKey: "agent-1",
    rowAgentByWorkspace,
    agentWorkspace,
    workspaceProject,
    tree,
  });
  assert.deepEqual(fromWs, { agentKey: "agent-1", workspaceKey: "ws-1", projectKey: "proj-1" });
  assert.deepEqual(fromAgent, fromWs);
  assert.deepEqual(fromSubagentTab, fromWs);

  // Child agent resolves to itself plus its shared workspace and project.
  assert.deepEqual(
    resolveActiveSessionTarget({
      activeAgentKey: "child-1",
      activeWorkspaceKey: "ws-1",
      focusedSubagentParentKey: null,
      rowAgentByWorkspace,
      agentWorkspace,
      workspaceProject,
      tree,
    }),
    { agentKey: "child-1", workspaceKey: "ws-1", projectKey: "proj-1" },
  );

  // Cross-project delegated child nested under proj-1 resolves to proj-1 (where it is drawn).
  assert.deepEqual(
    resolveActiveSessionTarget({
      activeAgentKey: "delegated-child",
      activeWorkspaceKey: "ws-2",
      focusedSubagentParentKey: null,
      rowAgentByWorkspace,
      agentWorkspace,
      workspaceProject,
      tree,
    }),
    { agentKey: "delegated-child", workspaceKey: "ws-2", projectKey: "proj-1" },
  );

  // Empty workspace resolves with agentKey: null and its projectKey.
  assert.deepEqual(
    resolveActiveSessionTarget({
      activeAgentKey: null,
      activeWorkspaceKey: "ws-empty",
      focusedSubagentParentKey: null,
      rowAgentByWorkspace,
      agentWorkspace,
      workspaceProject,
      tree,
    }),
    { agentKey: null, workspaceKey: "ws-empty", projectKey: "proj-1" },
  );
});

test("backfills late-loaded metadata and projectKey on mount, prunes removed chats, and reuses live map references when unchanged", () => {
  const targetUnloaded: ActiveSessionTarget = { agentKey: "a", workspaceKey: "ws-a", projectKey: null };
  const targetLoaded: ActiveSessionTarget = { agentKey: "a", workspaceKey: "ws-a", projectKey: "p1" };
  const treeWithOne: ProjectTree[] = [
    { projectKey: "p1", roots: [{ kind: "workspace", key: "ws-a", agentKey: "a", children: [] }] },
  ];
  const agentWorkspace = new Map([["a", "ws-a"]]);

  // Initial mount while session metadata and project mapping have not loaded yet.
  const emptyFreeze = reconcileActiveSessionFreeze(
    null,
    EMPTY_LIVE_SESSION_SORT_INPUTS,
    targetUnloaded,
    EMPTY_LIVE_SESSION_SORT_INPUTS,
  );
  assert.equal(applyActiveSessionFreeze(EMPTY_LIVE_SESSION_SORT_INPUTS, emptyFreeze), EMPTY_LIVE_SESSION_SORT_INPUTS);

  // Metadata and projectKey arrive -> upgraded in place, and live maps are reused because they match.
  const loaded = makeLive({
    nodeMeta: { a: meta(1000), "ws-a": meta(1000, 1000) },
    agentStatus: { a: { bucket: "done", activeTurn: false } },
    providerCounts: {},
  });
  const backfilled = reconcileActiveSessionFreeze(
    emptyFreeze,
    EMPTY_LIVE_SESSION_SORT_INPUTS,
    targetLoaded,
    loaded,
    treeWithOne,
    agentWorkspace,
  );
  assert.equal(backfilled?.target.projectKey, "p1");
  assert.equal(applyActiveSessionFreeze(loaded, backfilled), loaded);

  // Subsequent provider subagent spawn while still active is frozen until leaving.
  const spawned = makeLive({
    nodeMeta: { a: meta(1000), "ws-a": meta(1000, 1000) },
    agentStatus: { a: { bucket: "done", activeTurn: false } },
    providerCounts: { a: 2 },
  });
  const stillFrozen = reconcileActiveSessionFreeze(backfilled, loaded, targetLoaded, spawned, treeWithOne, agentWorkspace);
  assert.equal(stillFrozen, backfilled);
  const applied = applyActiveSessionFreeze(spawned, stillFrozen);
  assert.equal(applied.nodeMeta, spawned.nodeMeta);
  assert.equal(applied.agentStatus, spawned.agentStatus);
  assert.equal(applied.providerCounts.get("a"), undefined);

  // If another chat in p1 is archived (leaves tree), it is pruned from freeze so live maps stay reusable.
  const treeWithTwo: ProjectTree[] = [
    {
      projectKey: "p1",
      roots: [
        { kind: "workspace", key: "ws-a", agentKey: "a", children: [] },
        { kind: "workspace", key: "ws-b", agentKey: "b", children: [] },
      ],
    },
  ];
  const liveTwo = makeLive({
    nodeMeta: { a: meta(1000), "ws-a": meta(1000, 1000), b: meta(2000), "ws-b": meta(2000, 2000) },
    agentStatus: {
      a: { bucket: "done", activeTurn: false },
      b: { bucket: "done", activeTurn: false },
    },
    providerCounts: {},
  });
  const freezeTwo = reconcileActiveSessionFreeze(null, liveTwo, targetLoaded, liveTwo, treeWithTwo, agentWorkspace);
  const freezeAfterArchive = reconcileActiveSessionFreeze(freezeTwo, liveTwo, targetLoaded, loaded, treeWithOne, agentWorkspace);
  assert.equal(applyActiveSessionFreeze(loaded, freezeAfterArchive), loaded);
});
