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

test("permission waiting has priority over an active turn's running mark", () => {
  const permission = { status: "running", requiresAttention: true, attentionReason: "permission", parentAgent: null } as const;
  const bucket = agentBucket(permission);
  assert.equal(bucket, "needs_input");
  assert.equal([permission].filter((agent) => agentBucket(agent) === "running").length, 0);
  assert.equal(isAgentTurnActive(permission.status), true); // active turn remains ineligible for archive
  assert.equal(agentBucket({ ...permission, status: "error" }), "failed");
  assert.equal(agentBucket({ ...permission, requiresAttention: false }), "running");
  const subagent = { ...permission, requiresAttention: false };
  assert.equal(agentBucket(subagent, true), "needs_input");
  assert.equal(agentBucket(subagent, false), "running");
  assert.equal(isAgentTurnActive("initializing"), true);
  assert.equal(isAgentTurnActive("idle"), false);
});

test("a finished sub-agent is not unread; its failures and questions still show", () => {
  const finished = { status: "idle", requiresAttention: true, attentionReason: "finished" } as const;
  assert.equal(agentBucket({ ...finished, parentAgent: null }), "attention");
  assert.equal(agentBucket({ ...finished, parentAgent: "agent:parent" }), "done");
  assert.equal(agentBucket({ ...finished, attentionReason: "error", parentAgent: "agent:parent" }), "failed");
  assert.equal(agentBucket({ ...finished, attentionReason: "permission", parentAgent: "agent:parent" }), "needs_input");
  assert.equal(agentBucket({ ...finished, status: "running", parentAgent: "agent:parent" }), "running");
});

test("a finished unread root stays in Running until the last subtask stops, but input and errors take priority", () => {
  const [block] = buildTree({ workspaces: ["ws"], agents: ["root"], workspaceProject: new Map([["ws", "proj"]]),
    workspaceParentAgent: new Map(), agentWorkspace: new Map([["root", "ws"]]), agentParent: new Map() });
  const rows = block.roots.map(node => ({ node }));
  const own = agentBucket({ status: "idle", requiresAttention: true, attentionReason: "finished", parentAgent: null });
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
