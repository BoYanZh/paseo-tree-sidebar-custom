import assert from "node:assert/strict";
import { test } from "node:test";
import { nextUnread } from "../shared/next-unread.ts";



test("questions first, then failures, then finished turns, oldest first within each", () => {
  const agents = [
    { id: "done-new", requiresAttention: true, attentionReason: "finished" as const, lastActivityAt: "2026-12-02T03:00:00Z" },
    { id: "done-old", requiresAttention: true, attentionReason: "finished" as const, lastActivityAt: "2026-12-01T03:00:00Z" },
    { id: "failed", requiresAttention: true, attentionReason: "error" as const, lastActivityAt: "2026-12-02T01:00:00Z" },
  ];
  assert.equal(nextUnread(agents)?.id, "failed");
  assert.equal(nextUnread(agents, "failed")?.id, "done-old");
  const ask = { id: "ask", requiresAttention: true, attentionReason: "permission" as const, subAgent: true, lastActivityAt: "2026-12-02T05:00:00Z" };
  assert.equal(nextUnread([...agents, ask])?.id, "ask");
});

test("skips finished sub-agents, archived and read agents", () => {
  assert.equal(nextUnread([
    { id: "child", requiresAttention: true, attentionReason: "finished", subAgent: true },
    { id: "gone", requiresAttention: true, attentionReason: "finished", archivedAt: "2026-12-01T00:00:00Z" },
    { id: "read", requiresAttention: false, attentionReason: null },
  ]), null);
});
