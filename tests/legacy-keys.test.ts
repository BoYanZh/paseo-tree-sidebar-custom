import { test } from "node:test";
import assert from "node:assert/strict";
import { readMoving } from "../client/legacy-storage.ts";
import { AGENT_PINNED_AT, LEGACY_AGENT_PINNED_AT, agentPinnedAt, legacyOnlyPin } from "../shared/agent-rpc.ts";

function storage(entries: Record<string, string>) {
  const data = new Map(Object.entries(entries));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

test("a value saved only under the Atrium key is read, moved to the new key, and the old key removed", () => {
  const s = storage({ "atrium.panes.v1": "old" });
  assert.equal(readMoving(s, "tree-sidebar.panes.v1", "atrium.panes.v1"), "old");
  assert.deepEqual([...s.data], [["tree-sidebar.panes.v1", "old"]]);
});

test("the new key wins and the old one is left alone when both exist; nothing saved reads as null", () => {
  const s = storage({ "tree-sidebar.panes.v1": "new", "atrium.panes.v1": "old" });
  assert.equal(readMoving(s, "tree-sidebar.panes.v1", "atrium.panes.v1"), "new");
  assert.equal(s.data.get("atrium.panes.v1"), "old");
  assert.equal(readMoving(storage({}), "k", "legacy"), null);
  assert.equal(readMoving(null, "k", "legacy"), null);
});

test("a pin under the Atrium metadata key still counts, and is reported for moving until the new key has it", () => {
  const legacy = { [LEGACY_AGENT_PINNED_AT]: "2026-11-01T00:00:00.000Z" };
  assert.equal(agentPinnedAt(legacy), "2026-11-01T00:00:00.000Z");
  assert.equal(legacyOnlyPin(legacy), "2026-11-01T00:00:00.000Z");
  const moved = { [AGENT_PINNED_AT]: "2026-11-02T00:00:00.000Z", [LEGACY_AGENT_PINNED_AT]: "2026-11-01T00:00:00.000Z" };
  assert.equal(agentPinnedAt(moved), "2026-11-02T00:00:00.000Z");
  assert.equal(legacyOnlyPin(moved), null);
  assert.equal(AGENT_PINNED_AT, "tree-sidebar.pinnedAt");
});
