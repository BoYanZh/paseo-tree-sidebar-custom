import assert from "node:assert/strict";
import { test } from "node:test";
import { activityAge, needsWorkspaceDetails, sameWorkspaceDetails, workspaceDetails, DEFAULT_ROW_DISPLAY } from "../shared/row-display.ts";

const activityAt = "2026-12-05T00:00:00Z";

test("daemon details cover change requests, checks and actual running services", () => {
  const source = {
    activityAt,
    githubRuntime: { pullRequest: {
      url: "https://gitlab.example.org/org/repo/-/merge_requests/42",
      state: "open", isMerged: false, isDraft: true,
      checks: [{ status: "pending" }, { status: "failure" }], checksStatus: "pending",
    } },
    scripts: [
      { scriptName: "build", type: "script", lifecycle: "running", health: null },
      { scriptName: "database", type: "service", lifecycle: "running", health: "healthy" },
      { scriptName: "web", type: "service", lifecycle: "running", health: "unhealthy" },
      { scriptName: "stopped", type: "service", lifecycle: "stopped", health: "unhealthy" },
    ],
  };
  assert.deepEqual(workspaceDetails(source), {
    activityAt,
    changeRequest: { number: 42, url: source.githubRuntime.pullRequest.url, state: "draft" },
    checks: "failed",
    service: { name: "web", unhealthy: true },
  });
  assert.ok(sameWorkspaceDetails(workspaceDetails(source), workspaceDetails(source)));
  assert.ok(!sameWorkspaceDetails(workspaceDetails(source), workspaceDetails({ ...source, scripts: [] })));
});

test("older or empty workspace descriptors leave absent facts blank", () => {
  assert.deepEqual(workspaceDetails({ activityAt: null }), { activityAt: null, changeRequest: null, checks: null, service: null });
  const badLink = { number: 42, url: "file:///tmp/pull/42", state: "closed", isMerged: false, checksStatus: "success" };
  const detail = workspaceDetails({ activityAt: null, githubRuntime: { pullRequest: badLink } });
  assert.equal(detail.changeRequest, null);
  assert.equal(detail.checks, "passed");
  assert.equal(needsWorkspaceDetails(DEFAULT_ROW_DISPLAY), true);
  assert.equal(needsWorkspaceDetails({ ...DEFAULT_ROW_DISPLAY, changeRequest: false, services: false, checks: "hidden", trailing: "diff" }), false);
});

test("activity ages use whole units and reject malformed timestamps", () => {
  const base = Date.parse(activityAt);
  assert.deepEqual(activityAge(activityAt, base + 5 * 60_000), { value: -5, unit: "minute" });
  assert.deepEqual(activityAge(activityAt, base + 125 * 60_000), { value: -2, unit: "hour" });
  assert.deepEqual(activityAge(activityAt, base + 2 * 86_400_000), { value: -2, unit: "day" });
  assert.equal(activityAge("not a date", base), null);
});
