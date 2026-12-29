import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_SIDEBAR_SETTINGS,
  DENSITY_PRESETS,
  computeGeometry,
  isHostSectionExpanded,
  patchSidebarSetting,
  sidebarSettingsSchema,
  toggleHostSection,
} from "../shared/sidebar-settings.ts";
import {
  EMPTY_COLLAPSE_STATE,
  isNodeExplicitlyOpen,
  isProjectExplicitlyOpen,
  normalizeCollapseState,
  toggleNodeOpenState,
  toggleProjectCollapsed,
} from "../shared/sidebar-state.ts";
import {
  computeActivePath,
  countAllDescendants,
  projectSessionRows,
  sortTreeNodesByMode,
  visibleChildrenForNode,
  visibleRootsForProject,
  type NodeMeta,
} from "../shared/sidebar-logic.ts";
import type { ProjectTree, TreeNode } from "../shared/tree.ts";
import { createSidebarStateStore } from "../server/sidebar-state.ts";
import { palette, selectionColors, withAlpha } from "../client/look.ts";

test("host sections remember independent folds by host ID", () => {
  const initial = sidebarSettingsSchema.parse({ grouping: "host" });
  const expanded = (settings: typeof initial, hostId: string) => isHostSectionExpanded(settings.grouping, settings.collapsedHostIds, hostId);
  assert.equal(expanded(initial, "first"), true);
  const firstClosed = patchSidebarSetting(initial, "collapsedHostIds", toggleHostSection(initial, "first"));
  const bothClosed = patchSidebarSetting(firstClosed, "collapsedHostIds", toggleHostSection(firstClosed, "second"));
  const reloaded = sidebarSettingsSchema.parse(JSON.parse(JSON.stringify(bothClosed)));
  assert.equal(reloaded.grouping, "host");
  assert.equal(expanded(reloaded, "first"), false);
  assert.equal(expanded(reloaded, "second"), false);
  const firstReopened = patchSidebarSetting(reloaded, "collapsedHostIds", toggleHostSection(reloaded, "first"));
  assert.equal(expanded(firstReopened, "first"), true);
  assert.equal(expanded(firstReopened, "second"), false);
  for (const grouping of ["status", "project"] as const) {
    const switched = patchSidebarSetting(firstReopened, "grouping", grouping);
    assert.equal(expanded(switched, "second"), true);
    assert.equal(expanded(patchSidebarSetting(switched, "grouping", "host"), "second"), false);
  }
});

test("sidebar settings: spacing comes from the density preset, and geometry clamps depth", () => {
  const defaults = sidebarSettingsSchema.parse({});
  assert.equal(defaults.densityPreset, "compact");
  assert.equal(defaults.rowLayout, "two-line");
  assert.equal(patchSidebarSetting(defaults, "rowLayout", "single").rowLayout, "single");
  assert.equal(patchSidebarSetting(defaults, "rowLayout", "two-line").rowLayout, "two-line");
  assert.throws(() => sidebarSettingsSchema.parse({ rowLayout: "three-line" }));
  assert.equal(defaults.selectionStyle, "accent-bar");
  assert.equal(defaults.grouping, "status");
  assert.equal(sidebarSettingsSchema.parse({ grouping: "project" }).showEmptyProjects, false);
  assert.equal(patchSidebarSetting(defaults, "showEmptyProjects", true).showEmptyProjects, true);
  assert.throws(() => sidebarSettingsSchema.parse({ grouping: "workspace" }));
  // Legacy keys no longer used by the view are ignored safely on parse.
  const parsedLegacy = sidebarSettingsSchema.parse({ showSearchBar: true, showHostHeaders: true });
  assert.equal(parsedLegacy.grouping, "status");
  assert.equal("showHostHeaders" in parsedLegacy, false);
  assert.equal("showSearchBar" in parsedLegacy, false);
  // Saved before 0.10.0: "custom" with its own spacing values reads as compact, the values dropped.
  const custom = sidebarSettingsSchema.parse({ densityPreset: "custom", indentStep: 18, rowMinHeight: 40 });
  assert.equal(custom.densityPreset, "compact");
  assert.equal("indentStep" in custom, false);

  const standard = patchSidebarSetting(defaults, "densityPreset", "standard");
  assert.equal(computeGeometry(standard).indentStep, DENSITY_PRESETS.standard.indentStep);
  assert.equal(computeGeometry(standard).rowMinHeight, DENSITY_PRESETS.standard.rowMinHeight);

  const g = computeGeometry(defaults);
  assert.equal(g.indentStep, 16);
  assert.equal(g.maxIndentDepth, 4);
  assert.equal(g.slotX(0), 24);
  assert.equal(g.slotX(1), 40);
  assert.equal(g.slotX(4), 88);
  // Depths beyond maxIndentDepth clamp to maxIndentDepth.
  assert.equal(g.slotX(6), g.slotX(4));
  assert.equal(g.connectorX(7), g.connectorX(4));
});

test("collapse state: project/node defaults, toggling, and file persistence", async () => {
  let state = EMPTY_COLLAPSE_STATE;
  assert.equal(isProjectExplicitlyOpen("p1", state), true);
  state = toggleProjectCollapsed(state, "p1");
  assert.equal(isProjectExplicitlyOpen("p1", state), false);
  state = toggleProjectCollapsed(state, "p1");
  assert.equal(isProjectExplicitlyOpen("p1", state), true);

  // With defaultCollapseSubagents=true, parent nodes start collapsed unless expanded.
  assert.equal(isNodeExplicitlyOpen("n1", true, state, true), false);
  state = toggleNodeOpenState(state, "n1", true, true);
  assert.equal(isNodeExplicitlyOpen("n1", true, state, true), true);
  assert.deepEqual(state.expandedNodes, ["n1"]);
  // Toggling back returns to default without leaving redundant entries.
  state = toggleNodeOpenState(state, "n1", true, true);
  assert.equal(isNodeExplicitlyOpen("n1", true, state, true), false);
  assert.deepEqual(state.expandedNodes, []);
  assert.deepEqual(state.collapsedNodes, []);

  // Normalize removes conflicting overlap (expanded wins).
  const normalized = normalizeCollapseState({
    ...EMPTY_COLLAPSE_STATE,
    collapsedProjects: ["p1", "p1"],
    expandedNodes: ["a", "a"],
    collapsedNodes: ["a", "b"],
  });
  assert.deepEqual(normalized.collapsedProjects, ["p1"]);
  assert.deepEqual(normalized.expandedNodes, ["a"]);
  assert.deepEqual(normalized.collapsedNodes, ["b"]);

  const dir = await mkdtemp(join(tmpdir(), "tree-sidebar-state-"));
  try {
    const store = createSidebarStateStore(join(dir, "sidebar-state.json"));
    assert.deepEqual(await store.read(), EMPTY_COLLAPSE_STATE);
    const saved = { projectPins: [JSON.stringify(["h", "/pinned"])], collapsedProjects: ["h:/repo"], expandedNodes: ["w1"], collapsedNodes: ["w2"], levelPins: ["a1"], topPins: ["a2"], agentPinsMigrated: true };
    await store.write(saved);
    assert.deepEqual(await store.read(), saved);
    // A client that loaded the state before the pin move cannot clear its mark.
    await store.write({ ...saved, agentPinsMigrated: false });
    assert.equal((await store.read()).agentPinsMigrated, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const sampleTree: ProjectTree[] = [
  {
    projectKey: "proj:a",
    roots: [
      {
        kind: "workspace",
        key: "ws:1",
        agentKey: "ag:1",
        children: [
          {
            kind: "agent",
            key: "ag:1a",
            ownsWorkspace: false,
            children: [
              { kind: "agent", key: "ag:1a1", ownsWorkspace: false, children: [] },
            ],
          },
          { kind: "agent", key: "ag:1b", ownsWorkspace: false, children: [] },
        ],
      },
      { kind: "workspace", key: "ws:2", agentKey: "ag:2", children: [] },
    ],
  },
  {
    projectKey: "proj:b",
    roots: [
      { kind: "workspace", key: "ws:3", agentKey: "ag:3", children: [] },
    ],
  },
];

test("active path preservation reveals only active branch through collapsed project and parent", () => {
  const active = computeActivePath(sampleTree, "ws:1", "ag:1a1");
  assert.equal(active.activeNodeKey, "ag:1a1");
  assert.equal(active.ancestorProjects.has("proj:a"), true);
  assert.equal(active.ancestorProjects.has("proj:b"), false);
  assert.equal(active.ancestorNodes.has("ws:1"), true);
  assert.equal(active.ancestorNodes.has("ag:1a"), true);
  assert.equal(active.ancestorNodes.has("ag:1b"), false);

  // Collapsed project keeps ONLY ws:1, hiding sibling ws:2.
  const roots = visibleRootsForProject(sampleTree[0], false, active, true);
  assert.deepEqual(roots.map((r) => r.key), ["ws:1"]);

  // Collapsed ws:1 keeps ONLY ag:1a, hiding sibling ag:1b.
  const children = visibleChildrenForNode(sampleTree[0].roots[0], false, active, true);
  assert.deepEqual(children.map((c) => c.key), ["ag:1a"]);

  // Turning off keepActiveVisible hides everything when collapsed.
  assert.deepEqual(visibleRootsForProject(sampleTree[0], false, active, false), []);
  assert.equal(countAllDescendants(sampleTree[0].roots[0]), 3);
});

test("Project grouping keeps the active branch and puts older/empty roots in Inactive", () => {
  const activePath = computeActivePath(sampleTree, "ws:1", "ag:1a1");
  const idle: TreeNode = { kind: "workspace", key: "ws:idle", agentKey: null, children: [] };
  const project = { ...sampleTree[0], idle: [idle] };
  const options = { open: true, chat: false, activePath, keepActiveVisible: true, isOlderRoot: () => true, isLevelPinned: () => false };
  const open = projectSessionRows(project, options);
  assert.deepEqual(open.roots, [project.roots[0]]);
  assert.deepEqual(open.inactive, [project.roots[1], idle]);
  assert.equal(open.roots[0].children, project.roots[0].children);
  assert.deepEqual(projectSessionRows(project, { ...options, open: false }), { roots: [project.roots[0]], inactive: [] });
  assert.deepEqual(projectSessionRows(project, { ...options, chat: true }).inactive, [project.roots[1]]);
  for (const agent of [null, "ag:pending"]) {
    const pending: typeof options = { ...options, activePath: computeActivePath([project], idle.key, agent) };
    assert.deepEqual(projectSessionRows(project, pending), { roots: [idle], inactive: project.roots });
    assert.deepEqual(projectSessionRows(project, { ...pending, open: false }), { roots: [idle], inactive: [] });
    assert.deepEqual(projectSessionRows(project, { ...pending, chat: true }).roots, []);
  }
});

test("last_prompt vs last_activity vs manual sorting", () => {
  const meta = new Map<string, NodeMeta>([
    ["ws:1", { lastPromptMs: 100, lastActivityMs: 500, createdMs: 50 }],
    ["ag:1a", { lastPromptMs: 0, lastActivityMs: 600, createdMs: 60 }],
    ["ag:1a1", { lastPromptMs: 0, lastActivityMs: 650, createdMs: 70 }],
    ["ag:1b", { lastPromptMs: 0, lastActivityMs: 200, createdMs: 80 }],
    ["ws:2", { lastPromptMs: 300, lastActivityMs: 350, createdMs: 90 }],
    ["ws:3", { lastPromptMs: 200, lastActivityMs: 250, createdMs: 95 }],
  ]);

  // last_prompt orders ws:2 (300) ahead of ws:1 (100), ignoring agent background activity (650).
  const byPrompt = sortTreeNodesByMode(sampleTree[0].roots, "last_prompt", meta);
  assert.deepEqual(byPrompt.map((n: TreeNode) => n.key), ["ws:2", "ws:1"]);

  // last_activity bubbles child activity (650) so ws:1 comes ahead of ws:2 (350).
  const byActivity = sortTreeNodesByMode(sampleTree[0].roots, "last_activity", meta);
  assert.deepEqual(byActivity.map((n: TreeNode) => n.key), ["ws:1", "ws:2"]);

  // manual preserves input order untouched.
  const manual = sortTreeNodesByMode(sampleTree[0].roots, "manual", meta);
  assert.deepEqual(manual.map((n: TreeNode) => n.key), ["ws:1", "ws:2"]);
});

test("palette accent tinting and selection styles", () => {
  assert.equal(withAlpha("#3b82f6", 0.2), "rgba(59, 130, 246, 0.2)");
  const light = palette({
    surface0: "#ffffff",
    surface1: "#f3f4f6",
    surface2: "#e5e7eb",
    border: "#d1d5db",
    foreground: "#111827",
    foregroundMuted: "#6b7280",
    accent: "#2563eb",
    accentForeground: "#ffffff",
    statusSuccess: "#16a34a",
    statusWarning: "#d97706",
    statusDanger: "#dc2626",
  });
  const bar = selectionColors(light, "accent-bar");
  assert.equal(bar.barColor, "#2563eb");
  assert.match(bar.backgroundColor, /^rgba\(37, 99, 235, /);

  const fill = selectionColors(light, "accent-fill");
  assert.equal(fill.barColor, null);
  assert.match(fill.borderColor, /^rgba\(37, 99, 235, /);

  const neutral = selectionColors(light, "neutral");
  assert.equal(neutral.backgroundColor, "#e5e7eb");
  assert.equal(neutral.barColor, "#111827");
});

test("chat hover defaults to archive and drops retired buttons without changing other choices", () => {
  assert.deepEqual(DEFAULT_SIDEBAR_SETTINGS.hoverActions, ["archive"]);
  assert.deepEqual(sidebarSettingsSchema.parse({ hoverActions: ["level-pin", "copy-ref", "rename", "archive"] }).hoverActions, ["copy-ref", "archive"]);
  assert.deepEqual(sidebarSettingsSchema.parse({ hoverActions: ["level-pin", "panes", "rename"] }).hoverActions, []);
  assert.deepEqual(sidebarSettingsSchema.parse({ hoverActions: ["delete"] }).hoverActions, []);
  assert.equal(sidebarSettingsSchema.safeParse({ hoverActions: "level-pin" }).success, false);
});

test("level pins toggle and keep pin order", async () => {
  const { toggleLevelPin } = await import("../shared/sidebar-state.ts");
  let state = EMPTY_COLLAPSE_STATE;
  state = toggleLevelPin(state, "a");
  state = toggleLevelPin(state, "b");
  assert.deepEqual(state.levelPins, ["a", "b"]);
  state = toggleLevelPin(state, "a");
  assert.deepEqual(state.levelPins, ["b"]);
});
