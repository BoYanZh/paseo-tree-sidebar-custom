import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ProjectTree } from "../shared/tree.ts";
import { computeDescendantSummaries, mergeProjectUrgency, type AgentStatusEntry } from "../shared/sidebar-perf.ts";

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

describe("mergeProjectUrgency", () => {
  test("preserves workspace attention when the unread chat is not in the project's tree", () => {
    const status = new Map([["parent", done], ["child", done], ["chip-root", done]]);
    const merged = mergeProjectUrgency(new Map([["hub", "attention"], ["chip", "attention"]]), blocks, status, computeDescendantSummaries(blocks, status));
    assert.equal(merged.get("hub"), "attention");
    assert.equal(merged.get("chip"), "attention");
  });

  test("same-workspace sub-agents do not make a read workspace unread", () => {
    const status = new Map([["parent", done], ["child", done], ["chip-root", done]]);
    const merged = mergeProjectUrgency(new Map(), blocks, status, computeDescendantSummaries(blocks, status));
    assert.equal(merged.size, 0);
  });

  test("preserves attention on a cross-project pointer with no root rows", () => {
    const merged = mergeProjectUrgency(new Map([["chip", "attention"]]), [{ projectKey: "chip", roots: [] }], new Map(), new Map());
    assert.equal(merged.get("chip"), "attention");
  });

  test("keeps attention for an unread top-level row and for unread rows below it", () => {
    const own = new Map([["parent", unread], ["child", done], ["chip-root", done]]);
    assert.equal(mergeProjectUrgency(new Map(), blocks, own, computeDescendantSummaries(blocks, own)).get("hub"), "attention");
    const below = new Map([["parent", done], ["child", unread], ["chip-root", done]]);
    assert.equal(mergeProjectUrgency(new Map(), blocks, below, computeDescendantSummaries(blocks, below)).get("hub"), "attention");
  });

  test("passes the other workspace states through", () => {
    const status = new Map([["parent", done], ["child", done], ["chip-root", unread]]);
    const merged = mergeProjectUrgency(new Map([["hub", "needs_input"], ["chip", "running"]]), blocks, status, computeDescendantSummaries(blocks, status));
    assert.equal(merged.get("hub"), "needs_input");
    assert.equal(merged.get("chip"), "running");
  });
});
