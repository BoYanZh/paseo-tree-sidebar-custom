import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ProjectTree } from "../shared/tree.ts";
import {
  ACTIVITY_BUCKET_MS,
  computeDescendantSummaries,
  shareUnchanged,
  shownBranches,
  computeProjectIndex,
  computeProjectSummaries,
  quantizeActivityMs,
  sameDescendantSummary,
  type AgentStatusEntry,
} from "../shared/sidebar-perf.ts";

describe("quantizeActivityMs", () => {
  test("buckets timestamps within the same 15s window to the exact same value", () => {
    const base = 1_700_000_010_000; // divisible? let's compute relative to ACTIVITY_BUCKET_MS
    const start = Math.floor(base / ACTIVITY_BUCKET_MS) * ACTIVITY_BUCKET_MS;
    assert.equal(quantizeActivityMs(start), start);
    assert.equal(quantizeActivityMs(start + 1), start);
    assert.equal(quantizeActivityMs(start + ACTIVITY_BUCKET_MS - 1), start);
    assert.equal(quantizeActivityMs(start + ACTIVITY_BUCKET_MS), start + ACTIVITY_BUCKET_MS);
  });

  test("handles zero, negative, and non-finite inputs safely", () => {
    assert.equal(quantizeActivityMs(0), 0);
    assert.equal(quantizeActivityMs(-100), 0);
    assert.equal(quantizeActivityMs(Number.NaN), 0);
    assert.equal(quantizeActivityMs(Number.POSITIVE_INFINITY), 0);
  });
});

describe("computeDescendantSummaries", () => {
  test("counts unseen finished descendants independently of running descendants and not the parent", () => {
    const leaf = { kind: "agent" as const, key: "leaf", ownsWorkspace: false, children: [] };
    const child = { kind: "agent" as const, key: "child", ownsWorkspace: false, children: [leaf] };
    const sibling = { kind: "agent" as const, key: "sibling", ownsWorkspace: false, children: [] };
    const root = { kind: "agent" as const, key: "root", ownsWorkspace: false, children: [child, sibling] };
    const status = new Map<string, AgentStatusEntry>([
      ["root", { bucket: "attention", activeTurn: false }],
      ["child", { bucket: "attention", activeTurn: false }],
      ["leaf", { bucket: "attention", activeTurn: false }],
      ["sibling", { bucket: "running", activeTurn: true }],
    ]);
    const summaries = computeDescendantSummaries([{ projectKey: "p", roots: [root] }], status);
    assert.equal(summaries.get("root")?.attentionCount, 2);
    assert.equal(summaries.get("root")?.runningCount, 1);
    assert.equal(summaries.get("child")?.attentionCount, 1);
    assert.equal(summaries.get("leaf")?.attentionCount, 0);
    status.set("child", { bucket: "done", activeTurn: false });
    status.set("leaf", { bucket: "done", activeTurn: false });
    const viewed = computeDescendantSummaries([{ projectKey: "p", roots: [root] }], status);
    assert.equal(viewed.get("root")?.attentionCount, 0);
    assert.equal(sameDescendantSummary(summaries.get("root")!, viewed.get("root")!), false);
  });

  test("aggregates running count, activeTurn, and most urgent bucket bottom-up without counting self", () => {
    const blocks: ProjectTree[] = [
      {
        projectKey: "p1",
        roots: [
          {
            kind: "workspace",
            key: "ws-1",
            agentKey: "ag-root",
            children: [
              {
                kind: "agent",
                key: "ag-child-1",
                ownsWorkspace: false,
                children: [
                  {
                    kind: "workspace",
                    key: "ws-nested",
                    agentKey: "ag-leaf-perm",
                    children: [],
                  },
                ],
              },
              {
                kind: "agent",
                key: "ag-child-2",
                ownsWorkspace: false,
                children: [],
              },
            ],
          },
        ],
      },
    ];

    const status = new Map<string, AgentStatusEntry>([
      ["ag-root", { bucket: "running", activeTurn: true, pendingPermission: false }],
      ["ag-child-1", { bucket: "running", activeTurn: true, pendingPermission: false }],
      ["ag-leaf-perm", { bucket: "needs_input", activeTurn: false, pendingPermission: true }],
      ["ag-child-2", { bucket: "failed", activeTurn: false, pendingPermission: false }],
    ]);

    const summaries = computeDescendantSummaries(blocks, status);

    // Leaf has no descendants
    assert.deepEqual(summaries.get("ws-nested"), {
      totalCount: 0,
      providerRunningCount: 0,
      runningCount: 0,
      hasActiveDescendants: false,
      hasPendingPermission: false,
      urgentBelow: "done",
      needsCount: 0,
      failedCount: 0,
      attentionCount: 0,
    });

    // ag-child-1 sees ws-nested's agent (needs_input + pendingPermission)
    assert.deepEqual(summaries.get("ag-child-1"), {
      totalCount: 1,
      providerRunningCount: 0,
      runningCount: 0,
      hasActiveDescendants: false,
      hasPendingPermission: true,
      urgentBelow: "needs_input",
      needsCount: 1,
      failedCount: 0,
      attentionCount: 0,
    });

    // ws-1 sees ag-child-1 (running, active), ws-nested/ag-leaf-perm (needs_input, pendingPermission),
    // and ag-child-2 (failed); does NOT double-count its own ag-root!
    assert.deepEqual(summaries.get("ws-1"), {
      totalCount: 3,
      providerRunningCount: 0,
      runningCount: 1,
      hasActiveDescendants: true,
      hasPendingPermission: true,
      urgentBelow: "needs_input",
      needsCount: 1,
      failedCount: 1,
      attentionCount: 0,
    });

    const pendingProjects = computeProjectSummaries(blocks, summaries, status);
    assert.equal(pendingProjects.get("p1")?.hasPendingPermission, true);
  });

  test("distinguishes initializing activeTurn when bucket is needs_input or failed", () => {
    const blocks: ProjectTree[] = [
      {
        projectKey: "p1",
        roots: [
          {
            kind: "workspace",
            key: "ws-1",
            agentKey: null,
            children: [
              { kind: "agent", key: "ag-1", ownsWorkspace: false, children: [] },
            ],
          },
        ],
      },
    ];
    const status = new Map<string, AgentStatusEntry>([
      ["ag-1", { bucket: "needs_input", activeTurn: true, pendingPermission: false }],
    ]);
    const summaries = computeDescendantSummaries(blocks, status);
    assert.deepEqual(summaries.get("ws-1"), {
      totalCount: 1,
      providerRunningCount: 0,
      runningCount: 0,
      hasActiveDescendants: true,
      hasPendingPermission: false,
      urgentBelow: "needs_input",
      needsCount: 1,
      failedCount: 0,
      attentionCount: 0,
    });
    assert.equal(computeProjectSummaries(blocks, summaries, status).get("p1")?.hasPendingPermission, false);
  });

  test("project summary detects pending permission on root agent itself", () => {
    const blocks: ProjectTree[] = [
      {
        projectKey: "p-root-perm",
        roots: [
          { kind: "workspace", key: "ws-root", agentKey: "ag-root", children: [] },
        ],
      },
      {
        projectKey: "p-clean",
        roots: [
          { kind: "workspace", key: "ws-clean", agentKey: "ag-clean", children: [] },
        ],
      },
    ];
    const status = new Map<string, AgentStatusEntry>([
      ["ag-root", { bucket: "needs_input", activeTurn: false, pendingPermission: true }],
      ["ag-clean", { bucket: "done", activeTurn: false, pendingPermission: false }],
    ]);
    const summaries = computeDescendantSummaries(blocks, status);
    const pendingProjects = computeProjectSummaries(blocks, summaries, status);
    assert.equal(pendingProjects.get("p-root-perm")?.hasPendingPermission, true);
    assert.equal(pendingProjects.get("p-clean")?.hasPendingPermission, false);
  });
});

describe("computeProjectSummaries", () => {
  test("counts mixed root and nested statuses, root provider work and duplicate pointers once", () => {
    const projects: ProjectTree[] = [{
      projectKey: "p",
      roots: [{
        kind: "workspace", key: "ws", agentKey: "root", children: [
          { kind: "agent", key: "waiting", ownsWorkspace: false, children: [] },
          { kind: "agent", key: "failed", ownsWorkspace: false, children: [] },
          { kind: "agent", key: "unread", ownsWorkspace: false, children: [] },
        ],
      }, { kind: "workspace", key: "ws-done", agentKey: "done", children: [] }],
      idle: [{ kind: "workspace", key: "empty", agentKey: null, children: [] }],
      pointers: [{ key: "link", rootProject: "other", rootKey: "other-root", rootAgent: null, agents: ["linked", "linked"] }],
    }];
    const status = new Map<string, AgentStatusEntry>([
      ["root", { bucket: "running", activeTurn: true }],
      ["waiting", { bucket: "needs_input", activeTurn: false, pendingPermission: true }],
      ["failed", { bucket: "failed", activeTurn: false }],
      ["unread", { bucket: "attention", activeTurn: false }],
      ["done", { bucket: "done", activeTurn: false }],
      ["linked", { bucket: "running", activeTurn: true }],
    ]);
    const counts = new Map([["root", 2], ["unread", 3], ["linked", 4]]);
    const descendants = computeDescendantSummaries(projects, status, counts);
    assert.deepEqual(computeProjectSummaries(projects, descendants, status, counts).get("p"), {
      totalCount: 7, runningCount: 2, providerRunningCount: 9,
      needsCount: 1, failedCount: 1, attentionCount: 1,
      hasActiveDescendants: true, hasPendingPermission: true, urgentBelow: "needs_input",
    });
    assert.equal(descendants.get("ws")?.providerRunningCount, 5, "provider work is independent of detail-row visibility");
  });
});

describe("computeProjectIndex", () => {
  test("computes per-host section index and last in a single O(P) pass", () => {
    const blocks = [
      { projectKey: "h1:a" },
      { projectKey: "h1:b" },
      { projectKey: "h2:c" },
      { projectKey: "h1:d" },
      { projectKey: "h2:e" },
    ];
    const index = computeProjectIndex(blocks, (key) => key.split(":")[0]!);
    assert.deepEqual(index.get("h1:a"), { index: 0, last: 2 });
    assert.deepEqual(index.get("h1:b"), { index: 1, last: 2 });
    assert.deepEqual(index.get("h1:d"), { index: 2, last: 2 });
    assert.deepEqual(index.get("h2:c"), { index: 0, last: 1 });
    assert.deepEqual(index.get("h2:e"), { index: 1, last: 1 });
  });
});

describe("shareUnchanged", () => {
  const same = (a: { n: number }, b: { n: number }) => a.n === b.n;
  test("returns the previous map when no value changed", () => {
    const prev = new Map([["a", { n: 1 }], ["b", { n: 2 }]]);
    const next = new Map([["a", { n: 1 }], ["b", { n: 2 }]]);
    assert.equal(shareUnchanged(prev, next, same), prev);
  });
  test("keeps unchanged values' objects and takes changed or new ones", () => {
    const a = { n: 1 };
    const prev = new Map([["a", a], ["b", { n: 2 }]]);
    const b = { n: 3 };
    const c = { n: 4 };
    const result = shareUnchanged(prev, new Map([["a", { n: 1 }], ["b", b], ["c", c]]), same);
    assert.notEqual(result, prev);
    assert.equal(result.get("a"), a);
    assert.equal(result.get("b"), b);
    assert.equal(result.get("c"), c);
  });
  test("a removed key counts as a change", () => {
    const prev = new Map([["a", { n: 1 }], ["b", { n: 2 }]]);
    const result = shareUnchanged(prev, new Map([["a", { n: 1 }]]), same);
    assert.notEqual(result, prev);
    assert.deepEqual([...result.keys()], ["a"]);
  });
});

describe("shownBranches", () => {
  test("shows up to two and counts the rest", () => {
    assert.deepEqual(shownBranches(["a"]), { shown: ["a"], more: 0 });
    assert.deepEqual(shownBranches(["a", "b"]), { shown: ["a", "b"], more: 0 });
    assert.deepEqual(shownBranches(["a", "b", "c", "d"]), { shown: ["a", "b"], more: 2 });
  });
});
