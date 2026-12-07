import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import ts from "typescript";
import { orderHostSessionRoots, sectionSessionRootsByStatus } from "../shared/host-sessions.ts";
import { computeDescendantSummaries, type AgentStatusEntry } from "../shared/sidebar-perf.ts";
import { buildTree } from "../shared/tree.ts";

// Node cannot parse React Native's Flow sources. Compile the actual module and stub its UI-only imports.
const source = readFileSync(join(process.cwd(), "client/marks.tsx"), "utf8");
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const exports: typeof import("../client/marks.tsx") = {} as never;
runInNewContext(js, { exports, require: () => ({}), Object });
const { agentBucket, isAgentTurnActive } = exports;
const workspace = { kind: "workspace", hostId: "host", id: "workspace", key: '["host","workspace"]' } as const;
const parentAgent = { kind: "agent", hostId: "host", id: "parent", key: '["host","parent"]' } as const;
const agentWorkspaces = new Map([[parentAgent.key, workspace.key]]);

test("permission waiting has priority over an active turn's running mark", () => {
  const permission = { status: "running", requiresAttention: true, attentionReason: "permission", parentAgent: null, workspace } as const;
  const bucket = agentBucket(permission, false, agentWorkspaces);
  assert.equal(bucket, "needs_input");
  assert.equal([permission].filter((agent) => agentBucket(agent, false, agentWorkspaces) === "running").length, 0);
  assert.equal(isAgentTurnActive(permission.status), true); // active turn remains ineligible for archive
  assert.equal(agentBucket({ ...permission, status: "error" }, false, agentWorkspaces), "failed");
  assert.equal(agentBucket({ ...permission, requiresAttention: false }, false, agentWorkspaces), "running");
  const subagent = { ...permission, requiresAttention: false };
  assert.equal(agentBucket(subagent, true, agentWorkspaces), "needs_input");
  assert.equal(agentBucket(subagent, false, agentWorkspaces), "running");
  assert.equal(isAgentTurnActive("initializing"), true);
  assert.equal(isAgentTurnActive("idle"), false);
});

test("a finished same-workspace sub-agent is quiet; its failures and questions still show", () => {
  const finished = { status: "idle", requiresAttention: true, attentionReason: "finished", workspace, parentAgent } as const;
  assert.equal(agentBucket({ ...finished, parentAgent: null }, false, agentWorkspaces), "attention");
  assert.equal(agentBucket(finished, false, agentWorkspaces), "done");
  assert.equal(agentBucket({ ...finished, attentionReason: "error" }, false, agentWorkspaces), "failed");
  assert.equal(agentBucket({ ...finished, attentionReason: "permission" }, false, agentWorkspaces), "needs_input");
  assert.equal(agentBucket({ ...finished, status: "running" }, false, agentWorkspaces), "running");
});

test("an unread delegated workspace stays visible after its runtime closes", () => {
  const workspace = { kind: "workspace", hostId: "devbox", id: "copp", key: '["devbox","copp"]' } as const;
  const parentAgent = { kind: "agent", hostId: "devbox", id: "parent", key: '["devbox","parent"]' } as const;
  const agent = { status: "closed", requiresAttention: true, attentionReason: "finished", workspace, parentAgent } as const;
  const workspaces = new Map([[parentAgent.key, '["devbox","parent-workspace"]']]);
  const bucket = agentBucket(agent, false, workspaces);
  assert.equal(bucket, "attention");
  const [block] = buildTree({ workspaces: [workspace.key], agents: ["copp-agent"], workspaceProject: new Map([[workspace.key, "copp-project"]]),
    workspaceParentAgent: new Map(), agentWorkspace: new Map([["copp-agent", workspace.key]]), agentParent: new Map([["copp-agent", parentAgent.key]]) });
  const rows = block.roots.map(node => ({ node }));
  const status = new Map<string, AgentStatusEntry>([["copp-agent", { bucket, activeTurn: false }]]);
  assert.equal(sectionSessionRootsByStatus(rows, status, computeDescendantSummaries([block], status))[0][0], "review");
  assert.equal(agentBucket({ ...agent, requiresAttention: false, attentionReason: null }, false, workspaces), "done");
});

test("finished agents stay unread when their parent is archived or on another host", () => {
  const finished = { status: "idle", requiresAttention: true, attentionReason: "finished", workspace, parentAgent } as const;
  assert.equal(agentBucket(finished, false, new Map()), "attention");
  const remoteParent = { ...parentAgent, hostId: "remote", key: '["remote","parent"]' };
  const remoteWorkspaces = new Map([[remoteParent.key, '["remote","workspace"]']]);
  assert.equal(agentBucket({ ...finished, parentAgent: remoteParent }, false, remoteWorkspaces), "attention");
  assert.equal(agentBucket({ ...finished, parentAgent: null }, false, agentWorkspaces), "attention");
});

test("workspace moves update completion visibility without changing the unread flag", () => {
  const finished = { status: "idle", requiresAttention: true, attentionReason: "finished", workspace, parentAgent } as const;
  assert.equal(agentBucket(finished, false, agentWorkspaces), "done");
  assert.equal(agentBucket(finished, false, new Map([[parentAgent.key, "other-workspace"]])), "attention");
  assert.equal(agentBucket(finished, false, agentWorkspaces), "done");
});

test("a finished unread root stays in Running until the last subtask stops, but input and errors take priority", () => {
  const [block] = buildTree({ workspaces: ["ws"], agents: ["root"], workspaceProject: new Map([["ws", "proj"]]),
    workspaceParentAgent: new Map(), agentWorkspace: new Map([["root", "ws"]]), agentParent: new Map() });
  const rows = block.roots.map(node => ({ node }));
  const own = agentBucket({ status: "idle", requiresAttention: true, attentionReason: "finished", parentAgent: null, workspace }, false, agentWorkspaces);
  const status = new Map<string, AgentStatusEntry>([["root", { bucket: own, activeTurn: false }]]);
  const group = (active: number) => sectionSessionRootsByStatus(rows, status,
    computeDescendantSummaries([block], status, new Map([["root", active]])))[0][0];
  assert.equal(group(2), "running");
  assert.equal(group(0), "review");
  status.set("root", { bucket: own, activeTurn: false, pendingPermission: true });
  assert.equal(group(2), "needsInput");
  status.set("root", { bucket: "failed", activeTurn: false });
  assert.equal(group(2), "review");
});

test("Status keeps sibling chats in different sections when only one is working", () => {
  const [block] = buildTree({
    workspaces: ["workspace"],
    agents: ["first-chat", "working-chat"],
    workspaceProject: new Map([["workspace", "project"]]),
    workspaceParentAgent: new Map(),
    agentWorkspace: new Map([["first-chat", "workspace"], ["working-chat", "workspace"]]),
    agentParent: new Map(),
  });
  const [workspace, chat] = block.roots;
  const status = new Map<string, AgentStatusEntry>([
    ["first-chat", { bucket: "done", activeTurn: false }],
    ["working-chat", { bucket: "running", activeTurn: true }],
  ]);
  const rows = [{ node: workspace }, { node: chat }];
  const summaries = () => computeDescendantSummaries([block], status);

  assert.deepEqual(sectionSessionRootsByStatus(rows, status, summaries()), [["running", [rows[1]]], ["done", [rows[0]]]]);
  assert.deepEqual(orderHostSessionRoots(rows, {
    summaries: summaries(), status, sortMode: "manual", nodeMeta: new Map(), levelPinOrder: new Map(),
  }), [rows[1], rows[0]]);

  status.set("working-chat", { bucket: "done", activeTurn: false });
  assert.deepEqual(sectionSessionRootsByStatus(rows, status, summaries()), [["done", rows]]);
});
