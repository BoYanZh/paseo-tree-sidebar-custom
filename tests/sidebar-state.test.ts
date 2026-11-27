import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_COLLAPSE_STATE, isGroupOpen, toggleGroupOpen } from "../shared/sidebar-state.ts";

test("a closed-by-default group opens and closes, and the choice round-trips", () => {
  const opened = toggleGroupOpen(EMPTY_COLLAPSE_STATE, "idle:p");
  assert.equal(isGroupOpen("idle:p", opened), true);
  assert.equal(isGroupOpen("idle:p", EMPTY_COLLAPSE_STATE), false);
  assert.equal(isGroupOpen("idle:p", toggleGroupOpen(opened, "idle:p")), false);
});
