import test from "node:test";
import assert from "node:assert/strict";
import {
  effectiveChatActivityAt,
  reconcileActivityFreezes,
  type ObservedAgentActivity,
} from "../shared/activity-freeze.ts";
import { EMPTY_COLLAPSE_STATE, SidebarCollapseStateSchema, setActivityFreezes } from "../shared/sidebar-state.ts";
import { parseTimestampMs, sortSessionTreeByActivity, type NodeMeta } from "../shared/sidebar-logic.ts";
import type { TreeNode } from "../shared/tree.ts";

const obs = (entries: Record<string, ObservedAgentActivity>) => new Map(Object.entries(entries));

test("freezes lastActivityAt when an unloaded settled chat clears requiresAttention", () => {
  const oldAt = "2026-12-05T10:00:00.000Z";
  const bumpedAt = "2026-12-07T16:00:00.000Z";
  const prev = obs({
    old: { status: "closed", requiresAttention: true, activityAt: oldAt },
  });
  const next = obs({
    old: { status: "closed", requiresAttention: false, activityAt: bumpedAt },
  });

  const { freezes, changed } = reconcileActivityFreezes(prev, next, {});
  assert.equal(changed, true);
  assert.deepEqual(freezes.old, { frozenAt: oldAt, serverAt: bumpedAt });
  assert.equal(
    effectiveChatActivityAt("old", { lastActivityAt: bumpedAt, createdAt: oldAt }, freezes),
    oldAt,
  );
});

test("keeps sortSessionTreeByActivity stable when an older unread chat is opened", () => {
  const oldAt = "2026-12-05T10:00:00.000Z";
  const newerAt = "2026-12-06T12:00:00.000Z";
  const bumpedAt = "2026-12-07T16:00:00.000Z";

  const { freezes } = reconcileActivityFreezes(
    obs({ old: { status: "idle", requiresAttention: true, activityAt: oldAt } }),
    obs({ old: { status: "idle", requiresAttention: false, activityAt: bumpedAt } }),
    {},
  );

  const meta = new Map<string, NodeMeta>([
    ["old", { lastPromptMs: 0, createdMs: parseTimestampMs(oldAt), lastActivityMs: parseTimestampMs(effectiveChatActivityAt("old", { lastActivityAt: bumpedAt, createdAt: oldAt }, freezes)) }],
    ["newer", { lastPromptMs: 0, createdMs: parseTimestampMs(newerAt), lastActivityMs: parseTimestampMs(effectiveChatActivityAt("newer", { lastActivityAt: newerAt, createdAt: newerAt }, freezes)) }],
  ]);
  const rows: TreeNode[] = [
    { key: "old", kind: "agent", ownsWorkspace: false, children: [] },
    { key: "newer", kind: "agent", ownsWorkspace: false, children: [] },
  ];
  assert.deepEqual(sortSessionTreeByActivity(rows, meta).map((n) => n.key), ["newer", "old"]);
});

test("tracks a follow-up resume timestamp within 15s (getpaseo/paseo#11648 two-step)", () => {
  const oldAt = "2026-12-05T10:00:00.000Z";
  const clearAt = "2026-12-07T16:00:00.000Z";
  const resumeAt = "2026-12-07T16:00:04.000Z";

  const step1 = reconcileActivityFreezes(
    obs({ a: { status: "closed", requiresAttention: true, activityAt: oldAt } }),
    obs({ a: { status: "closed", requiresAttention: false, activityAt: clearAt } }),
    {},
  );
  const step2 = reconcileActivityFreezes(
    obs({ a: { status: "closed", requiresAttention: false, activityAt: clearAt } }),
    obs({ a: { status: "idle", requiresAttention: false, activityAt: resumeAt } }),
    step1.freezes,
  );

  assert.equal(step2.changed, true);
  assert.deepEqual(step2.freezes.a, { frozenAt: oldAt, serverAt: resumeAt });
  assert.equal(effectiveChatActivityAt("a", { lastActivityAt: resumeAt, createdAt: oldAt }, step2.freezes), oldAt);
});

test("unfreezes as soon as the chat runs, errors, finishes a new turn, or advances later", () => {
  const oldAt = "2026-12-05T10:00:00.000Z";
  const clearAt = "2026-12-07T16:00:00.000Z";
  const laterAt = "2026-12-07T16:05:00.000Z";
  const saved = { a: { frozenAt: oldAt, serverAt: clearAt } };
  const prev = obs({ a: { status: "idle", requiresAttention: false, activityAt: clearAt } });

  const running = reconcileActivityFreezes(prev, obs({ a: { status: "running", requiresAttention: false, activityAt: clearAt } }), saved);
  assert.equal(running.freezes.a, undefined);

  const errored = reconcileActivityFreezes(prev, obs({ a: { status: "error", requiresAttention: true, activityAt: clearAt } }), saved);
  assert.equal(errored.freezes.a, undefined);

  const finishedAgain = reconcileActivityFreezes(prev, obs({ a: { status: "idle", requiresAttention: true, activityAt: clearAt } }), saved);
  assert.equal(finishedAgain.freezes.a, undefined);

  const later = reconcileActivityFreezes(prev, obs({ a: { status: "idle", requiresAttention: false, activityAt: laterAt } }), saved);
  assert.equal(later.freezes.a, undefined);
  assert.equal(effectiveChatActivityAt("a", { lastActivityAt: laterAt, createdAt: oldAt }, saved), laterAt);
});

test("does not freeze normal updates when requiresAttention was already false", () => {
  const prev = obs({ a: { status: "idle", requiresAttention: false, activityAt: "2026-12-05T10:00:00.000Z" } });
  const next = obs({ a: { status: "idle", requiresAttention: false, activityAt: "2026-12-07T16:00:00.000Z" } });
  const { freezes, changed } = reconcileActivityFreezes(prev, next, {});
  assert.equal(changed, false);
  assert.equal(freezes.a, undefined);
});

test("SidebarCollapseState persists activityFreezes and omits the field when empty", () => {
  const withFreeze = setActivityFreezes(EMPTY_COLLAPSE_STATE, {
    a: { frozenAt: "2026-12-05T10:00:00.000Z", serverAt: "2026-12-07T16:00:00.000Z" },
  });
  const parsed = SidebarCollapseStateSchema.parse(withFreeze);
  assert.deepEqual(parsed.activityFreezes, {
    a: { frozenAt: "2026-12-05T10:00:00.000Z", serverAt: "2026-12-07T16:00:00.000Z" },
  });
  const cleared = setActivityFreezes(withFreeze, {});
  assert.deepEqual(cleared, EMPTY_COLLAPSE_STATE);
});
