import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

export const MAX_SAVED_NODE_OVERRIDES = 500;

export const SidebarCollapseStateSchema = z.object({
  /** Stable project order keys (host + root) that the user explicitly collapsed. */
  collapsedProjects: z.array(z.string()).default([]),
  /** Tree node keys (workspace/agent ref keys) explicitly opened by the user. */
  expandedNodes: z.array(z.string()).default([]),
  /** Tree node keys explicitly collapsed by the user. */
  collapsedNodes: z.array(z.string()).default([]),
  /** Tree node keys pinned within their own level (first among their siblings), oldest pin first. */
  levelPins: z.array(z.string()).default([]),
});

export type SidebarCollapseState = z.infer<typeof SidebarCollapseStateSchema>;

export const EMPTY_COLLAPSE_STATE: SidebarCollapseState = {
  collapsedProjects: [],
  expandedNodes: [],
  collapsedNodes: [],
  levelPins: [],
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
  return {
    collapsedProjects: dedupeCap(state.collapsedProjects, MAX_SAVED_NODE_OVERRIDES),
    expandedNodes: dedupeCap(state.expandedNodes, MAX_SAVED_NODE_OVERRIDES),
    collapsedNodes: dedupeCap(collapsedNodes, MAX_SAVED_NODE_OVERRIDES),
    levelPins: dedupeCap(state.levelPins ?? [], MAX_SAVED_NODE_OVERRIDES),
  };
}

/** Pins a row within its level, or unpins it; a new pin goes after the existing ones. */
export function toggleLevelPin(state: SidebarCollapseState, nodeKey: string): SidebarCollapseState {
  const pins = state.levelPins ?? [];
  const levelPins = pins.includes(nodeKey) ? pins.filter((k) => k !== nodeKey) : [...pins, nodeKey];
  return normalizeCollapseState({ ...state, levelPins });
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

export function toggleGroupOpen(state: SidebarCollapseState, key: string): SidebarCollapseState {
  const expandedNodes = isGroupOpen(key, state)
    ? state.expandedNodes.filter((k) => k !== key)
    : [...state.expandedNodes, key];
  return normalizeCollapseState({ ...state, expandedNodes });
}

export function toggleProjectCollapsed(
  state: SidebarCollapseState,
  projectStableKey: string,
): SidebarCollapseState {
  const isCollapsed = state.collapsedProjects.includes(projectStableKey);
  const collapsedProjects = isCollapsed
    ? state.collapsedProjects.filter((k) => k !== projectStableKey)
    : [...state.collapsedProjects, projectStableKey];
  return normalizeCollapseState({ ...state, collapsedProjects });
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

export function toggleNodeOpenState(
  state: SidebarCollapseState,
  nodeKey: string,
  hasChildren: boolean,
  defaultCollapseSubagents: boolean,
): SidebarCollapseState {
  const currentlyOpen = isNodeExplicitlyOpen(nodeKey, hasChildren, state, defaultCollapseSubagents);
  return setNodeOpenState(state, nodeKey, !currentlyOpen, defaultCollapseSubagents);
}
