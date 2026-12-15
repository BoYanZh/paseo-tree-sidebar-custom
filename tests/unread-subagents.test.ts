import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ProjectTree } from "../shared/tree.ts";
import { PROJECT_INDICATOR_SEP, computeDescendantSummaries, computeProjectSummaries, type AgentStatusEntry } from "../shared/sidebar-perf.ts";

const done: AgentStatusEntry = { bucket: "done", activeTurn: false };
const unread: AgentStatusEntry = { bucket: "attention", activeTurn: false };

const blocks: ProjectTree[] = [
  {
    projectKey: "hub",
    roots: [
      {
        kind: "workspace",
        key: "ws-hub",
        agentKey: "parent",
        children: [{ kind: "agent", key: "child", ownsWorkspace: true, children: [] }],
      },
    ],
  },
  { projectKey: "chip", roots: [{ kind: "workspace", key: "ws-chip", agentKey: "chip-root", children: [] }] },
];

describe("computeProjectSummaries", () => {
  test("preserves workspace attention when the unread chat is omitted, including pointer-only projects", () => {
    const pointer = { key: "pointer:ws-hub", rootProject: "hub", rootKey: "ws-hub", rootAgent: "parent", agents: ["child"] };
    const projects: ProjectTree[] = [blocks[0]!, { projectKey: "chip", roots: [], pointers: [pointer] }];
    const status = new Map([["parent", done], ["child", done]]);
    const indicators = ["hub", "chip"].map(key => ({ key: `${key}${PROJECT_INDICATOR_SEP}attention`, items: ["ws"] }));
    const summary = computeProjectSummaries(projects, computeDescendantSummaries(projects, status), status, undefined, indicators);
    for (const key of ["hub", "chip"]) {
      assert.equal(summary.get(key)?.attentionCount, 1);
      assert.equal(summary.get(key)?.urgentBelow, "attention");
    }
    assert.equal(summary.get("hub")?.totalCount, 2);
    assert.equal(summary.get("chip")?.totalCount, 1);
  });

  test("workspace status counts are lower bounds, not additional copies of visible agents", () => {
    for (const bucket of ["attention", "failed", "running", "needs_input"] as const) {
      const status = new Map<string, AgentStatusEntry>([["parent", { bucket, activeTurn: bucket === "running" }], ["child", done]]);
      const indicators = [{ key: `hub${PROJECT_INDICATOR_SEP}${bucket}`, items: ["ws-hub"] }];
      const summary = computeProjectSummaries(blocks, computeDescendantSummaries(blocks, status), status, undefined, indicators).get("hub")!;
      const field = { attention: "attentionCount", failed: "failedCount", running: "runningCount", needs_input: "needsCount" } as const;
      assert.equal(summary[field[bucket]], 1);
      assert.equal(summary.totalCount, 2);
      status.set("parent", done);
      const fallback = computeProjectSummaries(blocks, computeDescendantSummaries(blocks, status), status, undefined, indicators).get("hub")!;
      assert.equal(fallback[field[bucket]], 1, "workspace state survives when the visible agent does not carry it");
    }
  });

  test("same-workspace sub-agents do not make a read workspace unread", () => {
    const status = new Map([["parent", done], ["child", done], ["chip-root", done]]);
    const summary = computeProjectSummaries(blocks, computeDescendantSummaries(blocks, status), status);
    assert.equal(summary.get("hub")?.attentionCount, 0);
    assert.equal(summary.get("hub")?.totalCount, 2);
  });

  test("counts the linked chats and their provider work even when the project has no root rows", () => {
    const pointer = { key: "pointer:ws-hub", rootProject: "hub", rootKey: "ws-hub", rootAgent: "parent", agents: ["child"] };
    const projects = [blocks[0]!, { projectKey: "chip", roots: [], pointers: [pointer] }];
    const status = new Map([["parent", done], ["child", unread]]);
    const counts = new Map([["child", 2]]);
    const summary = computeProjectSummaries(projects, computeDescendantSummaries(projects, status, counts), status, counts);
    assert.equal(summary.get("chip")?.attentionCount, 1);
    assert.equal(summary.get("chip")?.providerRunningCount, 2);
    assert.equal(summary.get("chip")?.totalCount, 1);
  });

  test("keeps attention for an unread top-level row and for unread rows below it", () => {
    const own = new Map([["parent", unread], ["child", done], ["chip-root", done]]);
    assert.equal(computeProjectSummaries(blocks, computeDescendantSummaries(blocks, own), own).get("hub")?.attentionCount, 1);
    const below = new Map([["parent", done], ["child", unread], ["chip-root", done]]);
    assert.equal(computeProjectSummaries(blocks, computeDescendantSummaries(blocks, below), below).get("hub")?.attentionCount, 1);
  });

  test("counts idle rows and keeps each status in the project capsule", () => {
    const projects: ProjectTree[] = [{ ...blocks[0]!, idle: [{ kind: "workspace", key: "empty", agentKey: null, children: [] }] }];
    const status = new Map<string, AgentStatusEntry>([
      ["parent", { bucket: "needs_input", activeTurn: false, pendingPermission: true }],
      ["child", { bucket: "running", activeTurn: true }],
    ]);
    const summary = computeProjectSummaries(projects, computeDescendantSummaries(projects, status), status).get("hub");
    assert.equal(summary?.needsCount, 1);
    assert.equal(summary?.runningCount, 1);
    assert.equal(summary?.totalCount, 3);
  });
});
