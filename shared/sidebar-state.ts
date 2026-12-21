import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { normalizeActivityFreezes, type ActivityFreezeMap } from "./activity-freeze";

export const MAX_SAVED_NODE_OVERRIDES = 500;

const ActivityFreezeSchema = z.object({
  frozenAt: z.string(),
  serverAt: z.string(),
});

export const SidebarCollapseStateSchema = z.object({
  /** Stable host + root keys of pinned project blocks, in the user's chosen order. */
  projectPins: z.array(z.string()).default([]),
  /** Stable project order keys (host + root) that the user explicitly collapsed. */
  collapsedProjects: z.array(z.string()).default([]),
  /** Tree node keys (workspace/agent ref keys) explicitly opened by the user. */
  expandedNodes: z.array(z.string()).default([]),
  /** Tree node keys explicitly collapsed by the user. */
  collapsedNodes: z.array(z.string()).default([]),
  /** Tree node keys pinned within their own level (first among their siblings), oldest pin first. */
  levelPins: z.array(z.string()).default([]),
  /** Agent ref keys pinned to the pinned section, oldest pin first. */
  topPins: z.array(z.string()).default([]),
  /** Set once the server moved pins saved in agent metadata (before 0.8.2) into `topPins`. */
  agentPinsMigrated: z.boolean().default(false),
  /** Pre-clear activity timestamps kept across reloads while Paseo #11648 stamps updatedAt on read. */
  activityFreezes: z.record(z.string(), ActivityFreezeSchema).optional(),
});

export type SidebarCollapseState = z.infer<typeof SidebarCollapseStateSchema>;

export const EMPTY_COLLAPSE_STATE: SidebarCollapseState = {
  projectPins: [],
  collapsedProjects: [],
  expandedNodes: [],
  collapsedNodes: [],
  levelPins: [],
  topPins: [],
  agentPinsMigrated: false,
};

export const getSidebarState = defineRpc({
  name: "sidebar.state.get",
  input: z.object({}),
  output: SidebarCollapseStateSchema,
});

export const setSidebarState = defineRpc({
  name: "sidebar.state.set",
  input: SidebarCollapseStateSchema,
  output: SidebarCollapseStateSchema,
});

export const SidebarStatePatchSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("setProjectCollapsed"), projectStableKey: z.string(), collapsed: z.boolean() }),
  z.object({ op: z.literal("setProjectPin"), projectStableKey: z.string(), pinned: z.boolean() }),
  z.object({ op: z.literal("reorderProjectPins"), visibleOrder: z.array(z.string()) }),
  z.object({
    op: z.literal("setNodeOpen"),
    nodeKey: z.string(),
    open: z.boolean(),
    defaultCollapseSubagents: z.boolean(),
  }),
  z.object({
    op: z.literal("setNodesOpen"),
    nodeKeys: z.array(z.string()),
    open: z.boolean(),
    defaultCollapseSubagents: z.boolean(),
  }),
  z.object({ op: z.literal("setGroupOpen"), key: z.string(), open: z.boolean() }),
  z.object({ op: z.literal("setLevelPin"), nodeKey: z.string(), pinned: z.boolean() }),
  z.object({ op: z.literal("setTopPins"), agentKeys: z.array(z.string()), pinned: z.boolean() }),
  z.object({ op: z.literal("reorderTopPins"), visibleDisplayOrder: z.array(z.string()) }),
  z.object({ op: z.literal("setActivityFreezes"), activityFreezes: z.record(z.string(), ActivityFreezeSchema) }),
]);

export type SidebarStatePatch = z.infer<typeof SidebarStatePatchSchema>;

export const patchSidebarState = defineRpc({
  name: "sidebar.state.patch",
  input: SidebarStatePatchSchema,
  output: SidebarCollapseStateSchema,
});

export function hasSidebarStructure(state: SidebarCollapseState): boolean {
  return (
    (state.projectPins?.length ?? 0) > 0 ||
    state.collapsedProjects.length > 0 ||
    state.expandedNodes.length > 0 ||
    state.collapsedNodes.length > 0 ||
    (state.levelPins?.length ?? 0) > 0 ||
    (state.topPins?.length ?? 0) > 0
  );
}

function dedupeCap(items: readonly string[], cap: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const key = items[i];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= cap) break;
  }
  return out.reverse();
}

export function normalizeCollapseState(state: SidebarCollapseState): SidebarCollapseState {
  const expanded = new Set(state.expandedNodes);
  // A key cannot be both expanded and collapsed; collapsed list is filtered against expanded.
  const collapsedNodes = state.collapsedNodes.filter((k) => !expanded.has(k));
  const activityFreezes = normalizeActivityFreezes(state.activityFreezes);
  const normalized: SidebarCollapseState = {
    projectPins: dedupeCap(state.projectPins ?? [], MAX_SAVED_NODE_OVERRIDES),
    collapsedProjects: dedupeCap(state.collapsedProjects, MAX_SAVED_NODE_OVERRIDES),
    expandedNodes: dedupeCap(state.expandedNodes, MAX_SAVED_NODE_OVERRIDES),
    collapsedNodes: dedupeCap(collapsedNodes, MAX_SAVED_NODE_OVERRIDES),
    levelPins: dedupeCap(state.levelPins ?? [], MAX_SAVED_NODE_OVERRIDES),
    topPins: dedupeCap(state.topPins ?? [], MAX_SAVED_NODE_OVERRIDES),
    agentPinsMigrated: state.agentPinsMigrated ?? false,
  };
  if (Object.keys(activityFreezes).length > 0) {
    normalized.activityFreezes = activityFreezes;
  }
  return normalized;
}

export function setActivityFreezes(state: SidebarCollapseState, activityFreezes: ActivityFreezeMap): SidebarCollapseState {
  return normalizeCollapseState({ ...state, activityFreezes });
}

export function setProjectPin(
  state: SidebarCollapseState,
  projectStableKey: string,
  pinned: boolean,
): SidebarCollapseState {
  const pins = state.projectPins ?? [];
  const projectPins = pinned
    ? [...pins.filter((k) => k !== projectStableKey), projectStableKey]
    : pins.filter((k) => k !== projectStableKey);
  return normalizeCollapseState({ ...state, projectPins });
}

/** Pins a complete project after existing pins, or restores its automatic ranking. */
export function toggleProjectPin(state: SidebarCollapseState, projectStableKey: string): SidebarCollapseState {
  const pinned = (state.projectPins ?? []).includes(projectStableKey);
  return setProjectPin(state, projectStableKey, !pinned);
}

/** Reorders visible project pins while keeping unloaded or filtered pins in their saved slots. */
export function reorderProjectPins(
  state: SidebarCollapseState,
  visibleOrder: readonly string[],
): SidebarCollapseState {
  const pins = state.projectPins ?? [];
  const peers = [...new Set(visibleOrder)].filter((key) => pins.includes(key));
  if (peers.length <= 1) return state;
  const slots = new Set(peers);
  let i = 0;
  const projectPins = pins.map((key) => (slots.has(key) ? peers[i++] : key));
  return normalizeCollapseState({ ...state, projectPins });
}

export function setLevelPin(
  state: SidebarCollapseState,
  nodeKey: string,
  pinned: boolean,
): SidebarCollapseState {
  const pins = state.levelPins ?? [];
  const levelPins = pinned ? [...pins.filter((k) => k !== nodeKey), nodeKey] : pins.filter((k) => k !== nodeKey);
  return normalizeCollapseState({ ...state, levelPins });
}

/** Pins a row within its level, or unpins it; a new pin goes after the existing ones. */
export function toggleLevelPin(state: SidebarCollapseState, nodeKey: string): SidebarCollapseState {
  const pinned = (state.levelPins ?? []).includes(nodeKey);
  return setLevelPin(state, nodeKey, !pinned);
}

/** Pins agents to the pinned section (as the newest pins), or unpins them. */
export function setTopPins(state: SidebarCollapseState, agentKeys: readonly string[], pinned: boolean): SidebarCollapseState {
  const drop = new Set(agentKeys);
  const kept = (state.topPins ?? []).filter((k) => !drop.has(k));
  return normalizeCollapseState({ ...state, topPins: pinned ? [...kept, ...agentKeys] : kept });
}

/**
 * Reorders visible top-pinned agents (given in display order: newest/topmost first) while keeping
 * unloaded or filtered pins in their saved slots.
 */
export function reorderTopPins(state: SidebarCollapseState, visibleDisplayOrder: readonly string[]): SidebarCollapseState {
  const pins = state.topPins ?? [];
  const inStorageOrder = [...new Set(visibleDisplayOrder)].filter((key) => pins.includes(key)).reverse();
  if (inStorageOrder.length <= 1) return state;
  const slots = new Set(inStorageOrder);
  let i = 0;
  const topPins = pins.map((key) => (slots.has(key) ? inStorageOrder[i++] : key));
  return normalizeCollapseState({ ...state, topPins });
}

/**
 * Adds pins found in agent metadata, older than any pin saved here, oldest first, and marks the
 * move done. A later write from a client that has not seen the move cannot undo the mark.
 */
export function mergeMigratedPins(state: SidebarCollapseState, migrated: readonly string[]): SidebarCollapseState {
  return normalizeCollapseState({ ...state, topPins: [...migrated, ...(state.topPins ?? [])], agentPinsMigrated: true });
}

export function isProjectExplicitlyOpen(projectStableKey: string, state: SidebarCollapseState): boolean {
  return !state.collapsedProjects.includes(projectStableKey);
}

export function isNodeExplicitlyOpen(
  nodeKey: string,
  hasChildren: boolean,
  state: SidebarCollapseState,
  defaultCollapseSubagents: boolean,
): boolean {
  if (!hasChildren) return true;
  if (state.expandedNodes.includes(nodeKey)) return true;
  if (state.collapsedNodes.includes(nodeKey)) return false;
  return !defaultCollapseSubagents;
}

/** A group closed by default, such as a project's idle workspaces: open only while listed. */
export function isGroupOpen(key: string, state: SidebarCollapseState): boolean {
  return state.expandedNodes.includes(key);
}

export function setGroupOpen(state: SidebarCollapseState, key: string, open: boolean): SidebarCollapseState {
  const filtered = state.expandedNodes.filter((k) => k !== key);
  const expandedNodes = open ? [...filtered, key] : filtered;
  return normalizeCollapseState({ ...state, expandedNodes });
}

export function toggleGroupOpen(state: SidebarCollapseState, key: string): SidebarCollapseState {
  return setGroupOpen(state, key, !isGroupOpen(key, state));
}

export function setProjectCollapsed(
  state: SidebarCollapseState,
  projectStableKey: string,
  collapsed: boolean,
): SidebarCollapseState {
  const filtered = state.collapsedProjects.filter((k) => k !== projectStableKey);
  const collapsedProjects = collapsed ? [...filtered, projectStableKey] : filtered;
  return normalizeCollapseState({ ...state, collapsedProjects });
}

export function toggleProjectCollapsed(
  state: SidebarCollapseState,
  projectStableKey: string,
): SidebarCollapseState {
  const isCollapsed = state.collapsedProjects.includes(projectStableKey);
  return setProjectCollapsed(state, projectStableKey, !isCollapsed);
}

export function setNodeOpenState(
  state: SidebarCollapseState,
  nodeKey: string,
  open: boolean,
  defaultCollapseSubagents: boolean,
): SidebarCollapseState {
  const expandedNodes = state.expandedNodes.filter((k) => k !== nodeKey);
  const collapsedNodes = state.collapsedNodes.filter((k) => k !== nodeKey);
  const defaultOpen = !defaultCollapseSubagents;
  if (open !== defaultOpen) {
    if (open) expandedNodes.push(nodeKey);
    else collapsedNodes.push(nodeKey);
  }
  return normalizeCollapseState({ ...state, expandedNodes, collapsedNodes });
}

export function setNodesOpenState(
  state: SidebarCollapseState,
  nodeKeys: readonly string[],
  open: boolean,
  defaultCollapseSubagents: boolean,
): SidebarCollapseState {
  if (nodeKeys.length === 0) return state;
  const targets = new Set(nodeKeys);
  const expandedNodes = state.expandedNodes.filter((k) => !targets.has(k));
  const collapsedNodes = state.collapsedNodes.filter((k) => !targets.has(k));
  const defaultOpen = !defaultCollapseSubagents;
  if (open !== defaultOpen) {
    if (open) expandedNodes.push(...targets);
    else collapsedNodes.push(...targets);
  }
  return normalizeCollapseState({ ...state, expandedNodes, collapsedNodes });
}

export function toggleNodeOpenState(
  state: SidebarCollapseState,
  nodeKey: string,
  hasChildren: boolean,
  defaultCollapseSubagents: boolean,
): SidebarCollapseState {
  const currentlyOpen = isNodeExplicitlyOpen(nodeKey, hasChildren, state, defaultCollapseSubagents);
  return setNodeOpenState(state, nodeKey, !currentlyOpen, defaultCollapseSubagents);
}

export function applySidebarStatePatch(state: SidebarCollapseState, patch: SidebarStatePatch): SidebarCollapseState {
  switch (patch.op) {
    case "setProjectCollapsed":
      return setProjectCollapsed(state, patch.projectStableKey, patch.collapsed);
    case "setProjectPin":
      return setProjectPin(state, patch.projectStableKey, patch.pinned);
    case "reorderProjectPins":
      return reorderProjectPins(state, patch.visibleOrder);
    case "setNodeOpen":
      return setNodeOpenState(state, patch.nodeKey, patch.open, patch.defaultCollapseSubagents);
    case "setNodesOpen":
      return setNodesOpenState(state, patch.nodeKeys, patch.open, patch.defaultCollapseSubagents);
    case "setGroupOpen":
      return setGroupOpen(state, patch.key, patch.open);
    case "setLevelPin":
      return setLevelPin(state, patch.nodeKey, patch.pinned);
    case "setTopPins":
      return setTopPins(state, patch.agentKeys, patch.pinned);
    case "reorderTopPins":
      return reorderTopPins(state, patch.visibleDisplayOrder);
    case "setActivityFreezes":
      return setActivityFreezes(state, patch.activityFreezes);
  }
}
