import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ProjectTree } from "../shared/tree.ts";
import { computeDescendantSummaries, mergeProjectUrgency, type AgentStatusEntry } from "../shared/sidebar-perf.ts";

const done: AgentStatusEntry = { bucket: "done", activeTurn: false };
const unread: AgentStatusEntry = { bucket: "attention", activeTurn: false };

// A sub-agent's finished turn is "done" by the time it reaches the status map (agentBucket), but
// Paseo's workspace indicator still says "attention" for the workspace it ran in.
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
  test("drops workspace attention that only a finished sub-agent raised", () => {
    const status = new Map([["parent", done], ["child", done], ["chip-root", done]]);
    const merged = mergeProjectUrgency(new Map([["hub", "attention"], ["chip", "attention"]]), blocks, status, computeDescendantSummaries(blocks, status));
    assert.equal(merged.get("hub"), undefined);
    assert.equal(merged.get("chip"), undefined);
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
