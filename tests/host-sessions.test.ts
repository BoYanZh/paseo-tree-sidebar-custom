import assert from "node:assert/strict";
import { test } from "node:test";
import { orderHostSessionRoots, orderProjectBlocks, pickHostNewWorkspaceProject, projectSessionPriorities, sectionSessionRootsByStatus, sessionTreeParents, sortSessionRootsByPriority } from "../shared/host-sessions.ts";
import type { SidebarGrouping } from "../shared/sidebar-settings.ts";
import type { NodeMeta } from "../shared/sidebar-logic.ts";
import type { AgentStatusEntry } from "../shared/sidebar-perf.ts";
import { buildTree, type TreeNode } from "../shared/tree.ts";

function delegatedSessions(grouping: SidebarGrouping, hidden: string | null = null, parentPresent = true) {
  const agents = new Map([
    ...(parentPresent ? [["parent", { hostId: "devbox" }] as const] : []),
    ["local-child", { hostId: "devbox" }],
    ["remote-child", { hostId: "mac" }],
  ]);
  const workspaces = new Map([
    ["ws-parent", { hostId: "devbox" }],
    ["ws-local", { hostId: "devbox" }],
    ["ws-remote", { hostId: "mac" }],
    ["ws-empty", { hostId: "mac" }],
  ]);
  const links = new Map<string, string | null>([["local-child", "parent"], ["remote-child", "parent"]]);
  const agentWorkspace = new Map([["parent", "ws-parent"], ["local-child", "ws-local"], ["remote-child", "ws-remote"]]);
  const shown = (ws: string | undefined) => ws !== hidden;
  return buildTree({
    workspaces: [...workspaces.keys()],
    agents: [...agents.keys()],
    workspaceProject: new Map([["ws-parent", "repo-1"], ["ws-local", "repo-2"], ["ws-remote", "repo-3"], ["ws-empty", "repo-3"]]),
    agentWorkspace,
    agentParent: sessionTreeParents(grouping, links, agents, agents, (child, parent) => shown(agentWorkspace.get(child)) && shown(agentWorkspace.get(parent))),
    workspaceParentAgent: sessionTreeParents(grouping, new Map([["ws-empty", "parent"]]), workspaces, agents, (child, parent) => shown(child) && shown(agentWorkspace.get(parent))),
  });
}

test("Status and Project nest Mac work under its devbox parent without changing the parent's chat status", () => {
  for (const grouping of ["status", "project"] as const) {
    const blocks = delegatedSessions(grouping);
    const root = blocks.find((p) => p.projectKey === "repo-1")!.roots[0];
    const remote = blocks.find((p) => p.projectKey === "repo-3")!;
    assert.deepEqual(root.children.map((child) => child.key), ["local-child", "remote-child", "ws-empty"]);
    assert.deepEqual(remote.roots, []);
    assert.deepEqual(remote.pointers?.map((p) => p.agents), [["remote-child"]]);
    const status = new Map<string, AgentStatusEntry>([["remote-child", { bucket: "needs_input", activeTurn: false }]]);
    assert.equal(sectionSessionRootsByStatus([{ node: root }], status)[0][0], "done");
    assert.ok(projectSessionPriorities(blocks, status).get("repo-1")! < projectSessionPriorities(blocks, status).get("repo-2")!);
  }
});

test("Host keeps Mac work in the Mac group and preserves same-host nesting", () => {
  const blocks = delegatedSessions("host");
  const remote = blocks.find((p) => p.projectKey === "repo-3")!;
  assert.deepEqual(blocks.find((p) => p.projectKey === "repo-1")?.roots[0].children.map((child) => child.key), ["local-child"]);
  assert.deepEqual(remote.roots.map((node) => node.key), ["ws-remote"]);
  assert.deepEqual(remote.idle?.map((node) => node.key), ["ws-empty"]);
});

test("remote work stays in its own project when the parent is hidden or unavailable", () => {
  for (const blocks of [delegatedSessions("status", "ws-parent"), delegatedSessions("project", null, false)]) {
    const remote = blocks.find((p) => p.projectKey === "repo-3")!;
    assert.deepEqual(remote.roots.map((node) => node.key), ["ws-remote"]);
    assert.deepEqual(remote.idle?.map((node) => node.key), ["ws-empty"]);
  }
  const parent = delegatedSessions("status", "ws-remote").find((p) => p.projectKey === "repo-1")!.roots[0];
  assert.ok(!parent.children.some((child) => child.key === "remote-child"));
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
    activeWs, makeNode("permission"),
  ].map((node) => ({ node }));
  const grouped = sectionSessionRootsByStatus(rows, status);
  assert.deepEqual(grouped.map(([label, group]) => [label, group.map(({ node }) => node.key)]), [
    ["needsInput", ["ws-waiting", "permission"]], ["review", ["read-me", "failed"]],
    ["running", ["working"]], ["done", ["ws-empty", "done", "parent"]],
  ]);
  assert.deepEqual(sortSessionRootsByPriority(rows, status), grouped.flatMap(([, group]) => group));
  const parent = grouped[3][1][2];
  assert.equal(parent, rows[4]);
  assert.equal(parent.node.children[0].key, "permission");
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

test("projects rerank across hosts by their most urgent descendant, with stable ties", () => {
  const agent = (key: string, children: readonly TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children });
  const pinnedBranch = agent("parent", [agent("child")]);
  const projects = [
    { projectKey: "a:empty", roots: [] },
    { projectKey: "a:running", roots: [agent("runner")] },
    { projectKey: "a:failed", roots: [agent("failed")] },
    { projectKey: "b:review", roots: [agent("review")] },
    { projectKey: "b:parent", roots: [pinnedBranch] },
  ];
  const status = new Map<string, AgentStatusEntry>([
    ["runner", { bucket: "running", activeTurn: true }],
    ["failed", { bucket: "failed", activeTurn: false }],
    ["review", { bucket: "attention", activeTurn: false }],
    ["child", { bucket: "running", activeTurn: true, pendingPermission: true }],
  ]);
  // Pinning the urgent branch can remove it from the project body, but not from its priority.
  const visibleProjects = projects.map((project) => project.projectKey === "b:parent" ? { ...project, roots: [] } : project);
  const ordered = () => orderProjectBlocks(visibleProjects, projectSessionPriorities(projects, status)).map((p) => p.projectKey);
  assert.deepEqual(ordered(), ["b:parent", "a:failed", "b:review", "a:running", "a:empty"]);
  status.set("child", { bucket: "done", activeTurn: false });
  assert.deepEqual(ordered(), ["a:failed", "b:review", "a:running", "a:empty", "b:parent"]);
  assert.deepEqual(projects[4].roots, [pinnedBranch]);
});

test("pickHostNewWorkspaceProject prefers active non-chat project, falls back to first non-chat, then chat", () => {
  const projects = [{ key: "chat" }, { key: "alpha" }, { key: "beta" }];
  const isChat = (key: string) => key === "chat";

  assert.equal(pickHostNewWorkspaceProject(projects, "beta", isChat)?.key, "beta");
  assert.equal(pickHostNewWorkspaceProject(projects, "chat", isChat)?.key, "alpha");
  assert.equal(pickHostNewWorkspaceProject(projects, "other-host-proj", isChat)?.key, "alpha");
  assert.equal(pickHostNewWorkspaceProject([{ key: "chat" }], null, isChat)?.key, "chat");
  assert.equal(pickHostNewWorkspaceProject([], null, isChat), null);
});
