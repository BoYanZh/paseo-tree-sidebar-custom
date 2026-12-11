import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ctx } from "../client/tree/context.ts";
import * as sidebarLogic from "../shared/sidebar-logic.ts";
import { applyRowSelectionClick, EMPTY_SELECTION, flattenVisibleRowKeys } from "../shared/sidebar-selection.ts";
import { checkoutLanes, type TreeNode } from "../shared/tree.ts";
import { createReact, findAll, loadClient, plain } from "./helpers/client-sandbox.ts";

const agent = (key: string, children: TreeNode[] = []): TreeNode => ({ kind: "agent", key, ownsWorkspace: false, children });
const pinned = agent("pinned", [agent("grandchild")]);
const active = agent("active");
const sibling = agent("sibling");
const parent = agent("parent", [pinned, active, sibling]);
const blocks = [{ projectKey: "project", roots: [parent, agent("next")] }];
const noActive = sidebarLogic.computeActivePath(blocks, null, null);
const activePath = sidebarLogic.computeActivePath(blocks, null, active.key);
const isLevelPinned = (key: string) => key === pinned.key;

test("collapsed parents keep level-pinned children even without active-path preservation", () => {
  for (const path of [noActive, activePath]) {
    assert.deepEqual(sidebarLogic.visibleChildrenForNode(parent, false, path, false, isLevelPinned), [pinned]);
  }
  assert.deepEqual(sidebarLogic.visibleChildrenForNode(parent, false, noActive, true, isLevelPinned), [pinned]);
  assert.deepEqual(sidebarLogic.visibleChildrenForNode(parent, false, noActive, true, () => false), [], "unpinning hides the child again");
});

test("level pins coexist with active children without changing order or duplicating rows", () => {
  assert.deepEqual(sidebarLogic.visibleChildrenForNode(parent, false, activePath, true, isLevelPinned), [pinned, active]);
  const pinnedActive = sidebarLogic.computeActivePath(blocks, null, pinned.key);
  assert.deepEqual(sidebarLogic.visibleChildrenForNode(parent, false, pinnedActive, true, isLevelPinned), [pinned]);
  assert.equal(sidebarLogic.visibleChildrenForNode(parent, true, noActive, false, isLevelPinned), parent.children);
  assert.deepEqual(sidebarLogic.visibleChildrenForNode(pinned, false, noActive, false, isLevelPinned), [], "pinning a row does not force its children open");
});

test("workspace rows use their row key for level pins, and pins do not force projects open", () => {
  const workspace: TreeNode = { kind: "workspace", key: "workspace", agentKey: "workspace-agent", children: [] };
  const root = agent("root", [workspace, sibling]);
  assert.deepEqual(sidebarLogic.visibleChildrenForNode(root, false, noActive, false, (key) => key === workspace.key), [workspace]);
  assert.deepEqual(sidebarLogic.visibleChildrenForNode(parent, false, activePath, true), [active], "other grouping modes can retain the old collapse behavior");
  assert.deepEqual(sidebarLogic.visibleRootsForProject(blocks[0], false, noActive, false), []);
});

test("range selection includes visible level pins and excludes collapsed unpinned children", () => {
  const order = flattenVisibleRowKeys(blocks, () => true, () => false, activePath, true, isLevelPinned);
  assert.deepEqual(order, ["parent", "pinned", "active", "next"]);
  const anchor = applyRowSelectionClick(EMPTY_SELECTION, "parent", order).next;
  assert.deepEqual([...applyRowSelectionClick(anchor, "next", order, { shift: true }).next.selected], order);
  assert.deepEqual(flattenVisibleRowKeys(blocks, () => true, () => false, noActive, false, isLevelPinned), ["parent", "pinned", "next"]);
  assert.deepEqual(flattenVisibleRowKeys(blocks, () => false, () => false, noActive, false, isLevelPinned), []);
});

test("worktree lanes follow the children that remain visible below a collapsed parent", () => {
  const lanes = checkoutLanes(blocks[0].roots, new Set(["parent", "pinned"]), () => "checkout", (node, open) =>
    sidebarLogic.visibleChildrenForNode(node, open, noActive, false, isLevelPinned));
  assert.deepEqual([...lanes.keys()], ["parent", "pinned", "next"]);
  assert.deepEqual(lanes.get("pinned"), { joinAbove: true, joinBelow: true });
});

test("Node rendering keeps level pins only in Project grouping and preserves child nesting", () => {
  const runtime = createReact();
  const { Node } = loadClient<typeof import("../client/tree/node.tsx")>("client/tree/node.tsx", [], {
    react: runtime.react,
    modules: {
      "../../shared/sidebar-logic": sidebarLogic,
      "../keyed-store": { useKeyed: () => null },
      "./context": { TrailContext: { Provider: "Trail" }, DragTargetContext: { Provider: "DragTarget" } },
      "./running": { runningFoldKeys: () => ({ closed: "closed", opened: "opened" }), useRunning: () => [] },
      "../../shared/running-items": { runningOpenByDefault: () => false, capEntries: () => ({ visible: [], hidden: 0 }) },
    },
  });
  const ctx = {
    isNodeOpen: () => false,
    activePath: noActive,
    settings: { grouping: "project", keepActiveVisibleWhenCollapsed: false },
    isLevelPinned,
    agentWorkspace: new Map(),
    agentRefs: new Map(),
    isGroupOpen: () => false,
    g: { slotX: () => 0 },
  } as unknown as Ctx;
  const props = { node: parent, group: "project", depth: 0, place: null, trailContinues: [], trailLast: true, ctx };
  const mounted = runtime.mount(Node, props);
  const children = () => findAll(mounted.tree(), (el) => el.type === Node);
  assert.deepEqual(plain(children().map(({ props }) => [props.node.key, props.group, props.depth, props.trailLast])), [["pinned", "parent", 1, true]]);
  for (const grouping of ["host", "status"] as const) {
    mounted.update({ ...props, ctx: { ...ctx, settings: { ...ctx.settings, grouping } } });
    assert.equal(children().length, 0);
  }
  mounted.update({ ...props, ctx: { ...ctx, isLevelPinned: () => false } });
  assert.equal(children().length, 0);
  mounted.update({ ...props, ctx: { ...ctx, isNodeOpen: () => true } });
  assert.deepEqual(plain(children().map(({ props }) => props.node.key)), ["pinned", "active", "sibling"]);
});
