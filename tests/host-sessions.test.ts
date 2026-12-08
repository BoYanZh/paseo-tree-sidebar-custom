import assert from "node:assert/strict";
import { test } from "node:test";
import { orderHostSessionRoots, orderProjectBlocks, pickHostNewWorkspaceProject, projectSessionRanks, sectionSessionRootsByStatus, sessionTreeParents, sortSessionRootsByPriority } from "../shared/host-sessions.ts";
import type { SidebarGrouping } from "../shared/sidebar-settings.ts";
import { sortSessionTreeByActivity, type NodeMeta } from "../shared/sidebar-logic.ts";
import { computeDescendantSummaries, type AgentStatusEntry } from "../shared/sidebar-perf.ts";
import { buildTree, type TreeNode } from "../shared/tree.ts";
import { filterBlocksByHost, hostIdFromKey, hostsFromKeys, isAgentKeptByHostFilter, isWorkspaceKeptByHostFilter, resolveHostFilter } from "../shared/host-filter.ts";
import { projectOrderKey } from "../shared/project-order.ts";

function delegatedSessions(grouping: SidebarGrouping, hidden: string | null = null, parentPresent = true, hostFilters: string[] = []) {
  const filter = resolveHostFilter(hostFilters, ["devbox", "mac"]);
  const includesHost = ({ hostId }: { hostId: string }) => filter.size === 0 || filter.has(hostId);
  const agents = new Map<string, { hostId: string }>([
    ...(parentPresent ? [["parent", { hostId: "devbox" }] as const] : []),
    ["local-child", { hostId: "devbox" }],
    ["remote-child", { hostId: "mac" }],
  ]);
  for (const [key, ref] of agents) if (!includesHost(ref)) agents.delete(key);
  const workspaces = new Map<string, { hostId: string }>([
    ["ws-parent", { hostId: "devbox" }],
    ["ws-local", { hostId: "devbox" }],
    ["ws-remote", { hostId: "mac" }],
    ["ws-empty", { hostId: "mac" }],
  ]);
  for (const [key, ref] of workspaces) if (!includesHost(ref)) workspaces.delete(key);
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
    assert.equal(sectionSessionRootsByStatus([{ node: root }], status, computeDescendantSummaries(blocks, status))[0][0], "done");
    const ranks = projectSessionRanks(blocks, status, new Map(), new Map());
    assert.ok(ranks.get("repo-1")!.priority < ranks.get("repo-2")!.priority);
  }
});

test("a failed delegated chat does not promote its working parent's project", () => {
  const blocks = delegatedSessions("project");
  const projects = [
    { projectKey: "done", roots: [{ kind: "agent", key: "done-chat", ownsWorkspace: true, children: [] }] },
    ...blocks,
    { projectKey: "review", roots: [{ kind: "agent", key: "review-chat", ownsWorkspace: true, children: [] }] },
  ] satisfies Parameters<typeof projectSessionRanks>[0];
  const status = new Map<string, AgentStatusEntry>([
    ["parent", { bucket: "running", activeTurn: true }],
    ["remote-child", { bucket: "done", activeTurn: false }],
    ["review-chat", { bucket: "attention", activeTurn: false }],
  ]);
  const ordered = () => orderProjectBlocks(projects, projectSessionRanks(projects, status, new Map(), new Map()))
    .map((project) => project.projectKey);
  const expected = ["review", "repo-1", "done", "repo-2", "repo-3"];
  assert.deepEqual(ordered(), expected);
  status.set("remote-child", { bucket: "failed", activeTurn: false });
  assert.deepEqual(ordered(), expected);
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

test("filtering out a delegating host leaves selected remote chats visible in every grouping", () => {
  for (const grouping of ["host", "project", "status"] as const) {
    const blocks = delegatedSessions(grouping, null, true, ["mac"]);
    assert.deepEqual(blocks.map((block) => block.projectKey), ["repo-3"]);
    assert.deepEqual(blocks[0].roots.map((node) => node.key), ["ws-remote"]);
    assert.deepEqual(blocks[0].idle?.map((node) => node.key), ["ws-empty"]);
    assert.equal(blocks[0].roots[0].children.length, 0);
  }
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
  const summaries = computeDescendantSummaries([{ projectKey: "p", roots: rows.map(r => r.node) }], status);
  const grouped = sectionSessionRootsByStatus(rows, status, summaries);
  assert.deepEqual(grouped.map(([label, group]) => [label, group.map(({ node }) => node.key)]), [
    ["needsInput", ["ws-waiting", "permission"]], ["review", ["read-me", "failed"]],
    ["running", ["working"]], ["done", ["ws-empty", "done", "parent"]],
  ]);
  assert.deepEqual(sortSessionRootsByPriority(rows, status, summaries), grouped.flatMap(([, group]) => group));
  const parent = grouped[3][1][2];
  assert.equal(parent, rows[4]);
  assert.equal(parent.node.children[0].key, "permission");
});

test("Status sorts each section by the chat's own timestamp, newest first", () => {
  const chat = (key: string, children: readonly TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children });
  const finished: TreeNode = { kind: "workspace", key: "carrier", agentKey: "older", children: [chat("child")] };
  const rows = [finished, chat("unknown"), chat("runner-old"), chat("review-old"), chat("newer"), chat("runner-new"), chat("review-new")].map((node) => ({ node }));
  const status = new Map<string, AgentStatusEntry>([
    ["runner-old", { bucket: "running", activeTurn: true }],
    ["runner-new", { bucket: "running", activeTurn: true }],
    ["review-old", { bucket: "failed", activeTurn: false }],
    ["review-new", { bucket: "attention", activeTurn: false }],
  ]);
  const meta = new Map<string, NodeMeta>(Object.entries({ older: 200, child: 999, carrier: 999, newer: 201, "runner-old": 301, "runner-new": 302, "review-old": 401, "review-new": 402 })
    .map(([key, lastActivityMs]) => [key, { lastActivityMs, lastPromptMs: 0, createdMs: 0 }]));
  assert.deepEqual(sectionSessionRootsByStatus(rows, status, new Map(), meta).map(([id, group]) => [id, group.map(({ node }) => node.key)]), [
    ["review", ["review-new", "review-old"]],
    ["running", ["runner-new", "runner-old"]],
    ["done", ["newer", "carrier", "unknown"]],
  ]);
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
  const byPrompt = orderHostSessionRoots(rows, { summaries: new Map(), status, sortMode: "last_prompt", nodeMeta, levelPinOrder });
  assert.deepEqual(
    byPrompt.map((r) => r.node.key),
    ["ws-waiting", "ws-running", "ws-pinned-done", "ws-new-done", "ws-old-done"],
  );

  // Manual mode keeps input order within the same priority tier while still enforcing priority.
  const manual = orderHostSessionRoots(rows, { summaries: new Map(), status, sortMode: "manual", nodeMeta, levelPinOrder: new Map() });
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
  const ordered = () => orderProjectBlocks(visibleProjects, projectSessionRanks(projects, status, new Map(), new Map())).map((p) => p.projectKey);
  assert.deepEqual(ordered(), ["b:parent", "a:failed", "b:review", "a:running", "a:empty"]);
  status.set("child", { bucket: "done", activeTurn: false });
  assert.deepEqual(ordered(), ["a:failed", "b:review", "a:running", "a:empty", "b:parent"]);
  assert.deepEqual(projects[4].roots, [pinnedBranch]);
});

test("whole project pins beat urgency across hosts and keep pin order as chats change", () => {
  const mac = { projectKey: "mac:repo", roots: [] };
  const linux = { projectKey: "linux:repo", roots: [] };
  const pending = { projectKey: "linux:other", roots: [] };
  const done = { projectKey: "mac:other", roots: [] };
  const baseline = [done, linux, pending, mac];
  const pins = new Map([[mac.projectKey, 0], [linux.projectKey, 1]]);
  const ranks = new Map([
    [linux.projectKey, { priority: 0, lastPromptMs: 500 }],
    [pending.projectKey, { priority: 0, lastPromptMs: 600 }],
  ]);
  const ordered = () => orderProjectBlocks(baseline, ranks, (key) => pins.get(key));
  assert.deepEqual(ordered(), [mac, linux, pending, done]);
  ranks.set(mac.projectKey, { priority: 2, lastPromptMs: 700 });
  ranks.set(done.projectKey, { priority: 0, lastPromptMs: 800 });
  assert.deepEqual(ordered(), [mac, linux, done, pending]);
  pins.delete(mac.projectKey);
  assert.deepEqual(ordered(), [linux, done, pending, mac]);
});

test("project pins survive recreated refs and do not pin a matching root on another host", () => {
  const savedPins = [projectOrderKey("mac", "/repo"), projectOrderKey("devbox", "/other")];
  const pinOrder = new Map(savedPins.map((key, index) => [key, index]));
  const keysByRef = new Map([
    ["mac:new-id", projectOrderKey("mac", "/repo")],
    ["devbox:other-id", projectOrderKey("devbox", "/other")],
    ["devbox:same-root", projectOrderKey("devbox", "/repo")],
  ]);
  const rootOf = (key: string) => keysByRef.get(key) ?? key;
  const pinIndex = (key: string) => pinOrder.get(rootOf(key));
  const blocks = [...keysByRef.keys()].reverse().map((projectKey) => ({ projectKey }));
  const ranks = new Map([["devbox:same-root", { priority: 0, lastPromptMs: 900 }]]);
  const ordered = () => orderProjectBlocks(blocks, ranks, pinIndex).map(({ projectKey }) => projectKey);
  assert.deepEqual(ordered(), ["mac:new-id", "devbox:other-id", "devbox:same-root"]);
  pinOrder.set(savedPins[0], 1);
  pinOrder.set(savedPins[1], 0);
  assert.deepEqual(ordered(), ["devbox:other-id", "mac:new-id", "devbox:same-root"]);
  assert.deepEqual(orderProjectBlocks(blocks.filter(({ projectKey }) => projectKey !== "devbox:other-id"), ranks, pinIndex).map(({ projectKey }) => projectKey), ["mac:new-id", "devbox:same-root"]);
});

test("equally urgent projects keep their order as both chats stream, and move on the next user input", () => {
  const workspace = (key: string, agentKey: string): TreeNode => ({ kind: "workspace", key, agentKey, children: [] });
  const projects = [
    { projectKey: "a", roots: [workspace("a-ws", "a-chat")] },
    { projectKey: "b", roots: [workspace("b-ws", "b-chat")] },
  ];
  const status = new Map<string, AgentStatusEntry>(["a-chat", "b-chat"].map((key) => [key, { bucket: "running", activeTurn: true }]));
  const ordered = (aActivity: number, bActivity: number, aPrompt = 100) => {
    const meta = new Map<string, NodeMeta>([
      ["a-ws", { lastPromptMs: aPrompt, lastActivityMs: 0, createdMs: 10 }],
      ["b-ws", { lastPromptMs: 101, lastActivityMs: 0, createdMs: 20 }],
      ["a-chat", { lastPromptMs: 0, lastActivityMs: aActivity, createdMs: 10 }],
      ["b-chat", { lastPromptMs: 0, lastActivityMs: bActivity, createdMs: 20 }],
    ]);
    return orderProjectBlocks(projects, projectSessionRanks(projects, status, meta, new Map())).map((p) => p.projectKey);
  };
  for (const [aActivity, bActivity] of [[200, 199], [200, 201], [202, 201]]) {
    assert.deepEqual(ordered(aActivity, bActivity), ["b", "a"]);
  }
  assert.deepEqual(ordered(202, 203, 202), ["a", "b"]);
});

test("Project rank uses the latest input across chat workspaces, including pinned nested chats, with stable ties", () => {
  const agent = (key: string, children: readonly TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children });
  const emptyWorkspace: TreeNode = { kind: "workspace", key: "empty-workspace", agentKey: null, children: [] };
  const projects = [
    { projectKey: "old", roots: [agent("old-chat", [emptyWorkspace])] },
    { projectKey: "recent", roots: [agent("parent", [agent("recent-child")])] },
    { projectKey: "same-time", roots: [agent("same-time-chat")] },
    { projectKey: "urgent", roots: [agent("urgent-chat")] },
  ];
  const status = new Map<string, AgentStatusEntry>([["urgent-chat", { bucket: "needs_input", activeTurn: false }]]);
  const workspacePrompts = { "old-chat": 200, parent: 100, "recent-child": 201, "same-time-chat": 201, "urgent-chat": 99 };
  const agentWorkspace = new Map(Object.keys(workspacePrompts).map((key) => [key, `${key}-ws`]));
  const meta = new Map<string, NodeMeta>(Object.entries(workspacePrompts)
    .map(([key, lastPromptMs]) => [`${key}-ws`, { lastActivityMs: 0, lastPromptMs, createdMs: 0 }]));
  meta.set("empty-workspace", { lastActivityMs: 0, lastPromptMs: 999, createdMs: 0 });
  const visible = projects.map((project) => project.projectKey === "recent" ? { ...project, roots: [] } : project);
  assert.deepEqual(orderProjectBlocks(visible, projectSessionRanks(projects, status, meta, agentWorkspace)).map((p) => p.projectKey), ["urgent", "recent", "same-time", "old"]);
});

test("delegated sub-agent prompting in a shared workspace does not bump an older done project above newer ones", () => {
  const workspace = (key: string, agentKey: string): TreeNode => ({ kind: "workspace", key, agentKey, children: [] });
  const projects = [
    { projectKey: "paseo-ops", roots: [workspace("ops-ws", "ops-old-chat")] },
    { projectKey: "other", roots: [workspace("other-ws", "other-recent-chat")] },
  ];
  const status = new Map<string, AgentStatusEntry>([
    ["ops-old-chat", { bucket: "done", activeTurn: false }],
    ["other-recent-chat", { bucket: "done", activeTurn: false }],
  ]);
  // A cross-host sub-agent ran in ops-ws at t=900, advancing ops-ws.lastPromptMs to 900,
  // while paseo-ops's own root chat finished long ago at t=100.
  const meta = new Map<string, NodeMeta>([
    ["ops-ws", { lastPromptMs: 900, lastActivityMs: 0, createdMs: 10 }],
    ["ops-old-chat", { lastPromptMs: 0, lastActivityMs: 100, createdMs: 10 }],
    ["other-ws", { lastPromptMs: 500, lastActivityMs: 0, createdMs: 20 }],
    ["other-recent-chat", { lastPromptMs: 0, lastActivityMs: 510, createdMs: 20 }],
  ]);
  const ranks = projectSessionRanks(projects, status, meta, new Map());
  assert.equal(ranks.get("paseo-ops")?.lastPromptMs, 100);
  assert.equal(ranks.get("other")?.lastPromptMs, 500);
  assert.deepEqual(orderProjectBlocks(projects, ranks).map((p) => p.projectKey), ["other", "paseo-ops"]);
});

test("Project sorts sibling chats by the time on their own rows, including workspace carriers", () => {
  const agent = (key: string): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children: [] });
  const carrier: TreeNode = { kind: "workspace", key: "shared-workspace", agentKey: "old-chat", children: [agent("old-child"), agent("new-child")] };
  const nodes = [carrier, agent("new-chat"), agent("unknown")];
  const meta = new Map<string, NodeMeta>(Object.entries({ "shared-workspace": 999, "old-chat": 100, "old-child": 110, "new-child": 500, "new-chat": 101 })
    .map(([key, lastActivityMs]) => [key, { lastActivityMs, lastPromptMs: 0, createdMs: 0 }]));
  const sorted = sortSessionTreeByActivity(nodes, meta);
  assert.deepEqual(sorted.map((node) => node.key), ["new-chat", "shared-workspace", "unknown"]);
  assert.deepEqual(sorted[1].children.map((node) => node.key), ["new-child", "old-child"]);
  assert.deepEqual(carrier.children.map((node) => node.key), ["old-child", "new-child"]);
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

test("hostIdFromKey and hostsFromKeys extract host IDs from encoded ref and project keys", () => {
  assert.equal(hostIdFromKey(JSON.stringify(["devbox", "wks_1"])), "devbox");
  assert.equal(hostIdFromKey(JSON.stringify(["devbox", "/repo"])), "devbox");
  assert.equal(hostIdFromKey("plain-key"), null);
  assert.equal(hostIdFromKey(JSON.stringify(["", "wks_1"])), null);
  assert.deepEqual(
    [...hostsFromKeys([JSON.stringify(["devbox", "wks_1"]), JSON.stringify(["mac", "/repo"]), JSON.stringify(["devbox", "wks_2"]), "invalid"])],
    ["devbox", "mac"],
  );
});

test("filterBlocksByHost keeps pinned projects and level-pinned subtrees across filtered-out hosts", () => {
  const key = (host: string, id: string) => JSON.stringify([host, id]);
  const ws = (host: string, id: string, children: readonly TreeNode[] = []): TreeNode => ({
    kind: "workspace", key: key(host, id), agentKey: key(host, `ag-${id}`), children,
  });
  const ag = (host: string, id: string, children: readonly TreeNode[] = []): TreeNode => ({
    kind: "agent", key: key(host, id), ownsWorkspace: false, children,
  });

  const grandchild = ag("devbox", "grandchild");
  const child = ag("devbox", "child", [grandchild]);
  const pinnedRoot = ws("devbox", "pinned-root", [child]);
  const unpinnedSibling = ws("devbox", "unpinned-sibling", [ag("devbox", "unpinned-child")]);
  const nestedPinned = ag("devbox", "nested-pinned", [ag("devbox", "nested-sub")]);
  const unpinnedWrapper = ws("devbox", "unpinned-wrapper", [nestedPinned]);
  const macRoot = ws("mac", "mac-root");

  const blocks = [
    { projectKey: key("mac", "prj-mac"), roots: [macRoot] },
    { projectKey: key("devbox", "prj-pinned"), roots: [ws("devbox", "proj-chat", [ag("devbox", "proj-sub")])] },
    { projectKey: key("devbox", "prj-mixed"), roots: [pinnedRoot, unpinnedSibling, unpinnedWrapper] },
    { projectKey: key("devbox", "prj-unpinned"), roots: [ws("devbox", "other")] },
  ];

  const base = {
    includesHost: (id: string) => id === "mac",
    hostOfProject: hostIdFromKey,
    isProjectPinned: (projectKey: string) => projectKey === key("devbox", "prj-pinned"),
    isLevelPinned: (nodeKey: string) => nodeKey === pinnedRoot.key || nodeKey === nestedPinned.key,
  };

  // In Project grouping: included host + pinned project (full) + level-pinned branches (with full descendants).
  const inProject = filterBlocksByHost(blocks, { ...base, grouping: "project" });
  assert.deepEqual(inProject.map((b) => b.projectKey), [key("mac", "prj-mac"), key("devbox", "prj-pinned"), key("devbox", "prj-mixed")]);
  assert.deepEqual(inProject[1].roots.map((r) => r.key), [key("devbox", "proj-chat")]);
  assert.deepEqual(inProject[1].roots[0].children.map((c) => c.key), [key("devbox", "proj-sub")]);
  assert.deepEqual(inProject[2].roots.map((r) => r.key), [pinnedRoot.key, nestedPinned.key]);
  assert.deepEqual(inProject[2].roots[0].children[0].children.map((c) => c.key), [grandchild.key]);
  assert.deepEqual(inProject[2].roots[1].children.map((c) => c.key), [key("devbox", "nested-sub")]);

  // In Status and Host groupings: projectPins don't apply, but level-pinned subtrees still stay visible.
  for (const grouping of ["status", "host"] as const) {
    const filtered = filterBlocksByHost(blocks, { ...base, grouping });
    assert.deepEqual(filtered.map((b) => b.projectKey), [key("mac", "prj-mac"), key("devbox", "prj-mixed")]);
    assert.deepEqual(filtered[1].roots.map((r) => r.key), [pinnedRoot.key, nestedPinned.key]);
  }
});

test("isAgentKeptByHostFilter and isWorkspaceKeptByHostFilter preserve pinned subtrees and pinned projects", () => {
  const opts = {
    grouping: "project" as const,
    includesHost: (id: string) => id === "mac",
    hostOfAgent: (k: string) => (k.startsWith("mac:") ? "mac" : "devbox"),
    agentWorkspace: new Map([
      ["devbox:super", "devbox:wks-super"],
      ["devbox:sub", "devbox:wks-sub"],
      ["devbox:proj-a", "devbox:wks-proj"],
      ["devbox:plain", "devbox:wks-plain"],
    ]),
    workspaceProject: new Map([
      ["devbox:wks-super", "devbox:prj-okr"],
      ["devbox:wks-sub", "devbox:prj-other"],
      ["devbox:wks-proj", "devbox:prj-pinned"],
      ["devbox:wks-plain", "devbox:prj-plain"],
    ]),
    agentParent: new Map<string, string | null>([
      ["devbox:super", null],
      ["devbox:sub", "devbox:super"],
      ["devbox:proj-a", null],
      ["devbox:plain", null],
    ]),
    isProjectPinned: (p: string) => p === "devbox:prj-pinned",
    isLevelPinned: (k: string) => k === "devbox:wks-super",
  };

  assert.equal(isAgentKeptByHostFilter("devbox:super", opts), true);
  assert.equal(isAgentKeptByHostFilter("devbox:sub", opts), true);
  assert.equal(isAgentKeptByHostFilter("devbox:proj-a", opts), true);
  assert.equal(isAgentKeptByHostFilter("devbox:plain", opts), false);
  assert.equal(isAgentKeptByHostFilter("devbox:proj-a", { ...opts, grouping: "status" }), false);
  assert.equal(isWorkspaceKeptByHostFilter("devbox:wks-empty-child", "devbox", "devbox:super", opts), true);
  assert.equal(isWorkspaceKeptByHostFilter("devbox:wks-plain", "devbox", "devbox:plain", opts), false);
});
