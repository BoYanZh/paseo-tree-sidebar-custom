import assert from "node:assert/strict";
import { test } from "node:test";
import { orderHostSessionRoots, retainSameHostParents, sortSessionRootsByPriority } from "../shared/host-sessions.ts";
import type { NodeMeta } from "../shared/sidebar-logic.ts";
import type { AgentStatusEntry } from "../shared/sidebar-perf.ts";
import { buildTree, type TreeNode } from "../shared/tree.ts";

test("cross-host links become roots, and same-host children stay nested across projects", () => {
  const agents = new Map([
    ["parent", { hostId: "a" }],
    ["local-child", { hostId: "a" }],
    ["remote-child", { hostId: "b" }],
  ]);
  const links = new Map<string, string | null>([
    ["local-child", "parent"],
    ["remote-child", "parent"],
    ["parent", null],
  ]);
  const tree = buildTree({
    workspaces: ["ws-parent", "ws-local", "ws-remote"],
    agents: [...agents.keys()],
    workspaceProject: new Map([["ws-parent", "repo-1"], ["ws-local", "repo-2"], ["ws-remote", "repo-3"]]),
    agentWorkspace: new Map([["parent", "ws-parent"], ["local-child", "ws-local"], ["remote-child", "ws-remote"]]),
    agentParent: retainSameHostParents(links, agents, agents),
    workspaceParentAgent: new Map(),
  });
  const root = tree.find((project) => project.projectKey === "repo-1")?.roots[0];
  assert.deepEqual(root?.children.map((child) => child.key), ["local-child"]);
  assert.deepEqual(tree.find((project) => project.projectKey === "repo-3")?.roots.map((node) => node.key), ["ws-remote"]);
});

test("hosts order sessions by input, review, working and done while keeping ties stable", () => {
  const makeNode = (key: string, children: readonly TreeNode[] = []): TreeNode => ({
    kind: "agent", key, ownsWorkspace: true, children,
  });
  const status = new Map<string, AgentStatusEntry>([
    ["working", { bucket: "running", activeTurn: true }],
    ["read-me", { bucket: "attention", activeTurn: false }],
    ["failed", { bucket: "failed", activeTurn: false }],
    ["permission", { bucket: "running", activeTurn: true, pendingPermission: true }],
    ["ws-agent", { bucket: "needs_input", activeTurn: false }],
  ]);
  const emptyWs: TreeNode = { kind: "workspace", key: "ws-empty", agentKey: null, children: [] };
  const activeWs: TreeNode = { kind: "workspace", key: "ws-waiting", agentKey: "ws-agent", children: [] };
  const rows = [
    emptyWs,
    makeNode("done"), makeNode("working"), makeNode("read-me"),
    makeNode("parent", [makeNode("permission")]), makeNode("failed"),
    activeWs,
  ].map((node) => ({ node }));
  assert.deepEqual(sortSessionRootsByPriority(rows, status).map(({ node }) => node.key),
    ["parent", "ws-waiting", "read-me", "failed", "working", "ws-empty", "done"]);
});

test("orderHostSessionRoots breaks same-priority ties across projects by sortMode and level pins", () => {
  const makeWs = (key: string, agentKey: string): TreeNode => ({
    kind: "workspace", key, agentKey, children: [],
  });
  const rows = [
    { projectKey: "proj-a", node: makeWs("ws-old-done", "ag-old-done") },
    { projectKey: "proj-a", node: makeWs("ws-running", "ag-running") },
    { projectKey: "proj-b", node: makeWs("ws-new-done", "ag-new-done") },
    { projectKey: "proj-b", node: makeWs("ws-pinned-done", "ag-pinned-done") },
    { projectKey: "proj-c", node: makeWs("ws-waiting", "ag-waiting") },
  ];
  const status = new Map<string, AgentStatusEntry>([
    ["ag-old-done", { bucket: "done", activeTurn: false }],
    ["ag-running", { bucket: "running", activeTurn: true }],
    ["ag-new-done", { bucket: "done", activeTurn: false }],
    ["ag-pinned-done", { bucket: "done", activeTurn: false }],
    ["ag-waiting", { bucket: "needs_input", activeTurn: false }],
  ]);
  const nodeMeta = new Map<string, NodeMeta>([
    ["ws-old-done", { lastPromptMs: 100, lastActivityMs: 100, createdMs: 100 }],
    ["ws-running", { lastPromptMs: 150, lastActivityMs: 150, createdMs: 150 }],
    ["ws-new-done", { lastPromptMs: 500, lastActivityMs: 500, createdMs: 500 }],
    ["ws-pinned-done", { lastPromptMs: 50, lastActivityMs: 50, createdMs: 50 }],
    ["ws-waiting", { lastPromptMs: 20, lastActivityMs: 20, createdMs: 20 }],
  ]);
  const levelPinOrder = new Map<string, number>([["ws-pinned-done", 0]]);

  // Priority strictly wins (waiting > running > done); within done, level pin beats newer prompt, and newer proj-b beats older proj-a.
  const byPrompt = orderHostSessionRoots(rows, { status, sortMode: "last_prompt", nodeMeta, levelPinOrder });
  assert.deepEqual(
    byPrompt.map((r) => r.node.key),
    ["ws-waiting", "ws-running", "ws-pinned-done", "ws-new-done", "ws-old-done"],
  );

  // Manual mode keeps input order within the same priority tier while still enforcing priority.
  const manual = orderHostSessionRoots(rows, { status, sortMode: "manual", nodeMeta, levelPinOrder: new Map() });
  assert.deepEqual(
    manual.map((r) => r.node.key),
    ["ws-waiting", "ws-running", "ws-old-done", "ws-new-done", "ws-pinned-done"],
  );
});
