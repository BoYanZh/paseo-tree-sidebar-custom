import { test } from "node:test";
import assert from "node:assert/strict";
import { moveKnownHost, orderedHostIds } from "../shared/project-order.ts";
import { sidebarSettingsSchema } from "../shared/sidebar-settings.ts";

test("host order defaults empty and persists saved IDs", () => {
  assert.deepEqual(sidebarSettingsSchema.parse({}).hostOrder, []);
  assert.deepEqual(sidebarSettingsSchema.parse({ hostOrder: ["remote", "local"] }).hostOrder, ["remote", "local"]);
});

test("known hosts follow their saved order and new hosts follow in input order", () => {
  assert.deepEqual(orderedHostIds(["local", "new", "remote"], ["remote", "disconnected", "local"]), ["remote", "local", "new"]);
  assert.deepEqual(orderedHostIds(["b", "a"], []), ["b", "a"]);
  assert.deepEqual(orderedHostIds(["a", "a", "b"], ["b"]), ["b", "a"]);
});

test("moving a known host preserves disconnected saved hosts", () => {
  assert.deepEqual(moveKnownHost(["a", "b", "c"], ["a", "offline", "b", "c"], "b", -1), ["b", "a", "c", "offline"]);
  assert.deepEqual(moveKnownHost(["a", "b", "c"], [], "b", 1), ["a", "c", "b"]);
});

test("moving past either end leaves shown order intact and retains offline IDs", () => {
  assert.deepEqual(moveKnownHost(["a", "b"], ["a", "offline", "b"], "a", -1), ["a", "b", "offline"]);
  assert.deepEqual(moveKnownHost(["a", "b"], ["a", "offline", "b"], "b", 1), ["a", "b", "offline"]);
});
