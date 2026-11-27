import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_PINNED_AT, agentPinnedAt, renameAgent } from "../shared/agent-rpc.ts";

test("an agent counts as pinned only with a non-empty pin time in its metadata", () => {
  assert.equal(agentPinnedAt({ [AGENT_PINNED_AT]: "2026-11-27T10:00:00.000Z" }), "2026-11-27T10:00:00.000Z");
  assert.equal(agentPinnedAt({ [AGENT_PINNED_AT]: "" }), null);
  assert.equal(agentPinnedAt({ [AGENT_PINNED_AT]: 1 }), null);
  assert.equal(agentPinnedAt({}), null);
  assert.equal(agentPinnedAt(null), null);
});

test("agent rename input rejects empty and whitespace-only names", () => {
  const ok = { agentId: "a1", hostId: "srv_1", name: "  E 宏 P3  " };
  assert.equal(renameAgent.input.parse(ok).name, "E 宏 P3");
  assert.equal(renameAgent.input.safeParse({ ...ok, name: "   " }).success, false);
  assert.equal(renameAgent.input.safeParse({ ...ok, hostId: "has space" }).success, false);
});
