import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_PINNED_AT, LEGACY_AGENT_PINNED_AT, agentPinnedAt } from "../shared/agent-rpc.ts";

test("a pin under the Atrium metadata key still counts, and the new key wins", () => {
  const legacy = { [LEGACY_AGENT_PINNED_AT]: "2026-11-01T00:00:00.000Z" };
  assert.equal(agentPinnedAt(legacy), "2026-11-01T00:00:00.000Z");
  const moved = { [AGENT_PINNED_AT]: "2026-11-02T00:00:00.000Z", [LEGACY_AGENT_PINNED_AT]: "2026-11-01T00:00:00.000Z" };
  assert.equal(agentPinnedAt(moved), "2026-11-02T00:00:00.000Z");
  assert.equal(AGENT_PINNED_AT, "tree-sidebar.pinnedAt");
});
