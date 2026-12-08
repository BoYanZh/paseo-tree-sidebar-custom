// Defer sidebar position updates for the active session's project until the user switches
// to a different project or exits the session. Visual row status/badges stay live; only
// sorting inputs are held.

import type { NodeMeta } from "./sidebar-logic";
import type { AgentStatusEntry } from "./sidebar-perf";
import type { ProjectTree, TreeNode } from "./tree";

export interface ActiveSessionTarget {
  readonly agentKey: string | null;
  readonly workspaceKey: string | null;
  readonly projectKey: string | null;
}

export interface LiveSessionSortInputs {
  readonly nodeMeta: ReadonlyMap<string, NodeMeta>;
  readonly agentStatus: ReadonlyMap<string, AgentStatusEntry>;
  readonly providerCounts: ReadonlyMap<string, number>;
}

export interface ActiveSessionFreeze {
  readonly target: ActiveSessionTarget;
  readonly nodeMeta: ReadonlyMap<string, NodeMeta>;
  readonly agentStatus: ReadonlyMap<string, AgentStatusEntry>;
  readonly providerCounts: ReadonlyMap<string, number>;
}

export const EMPTY_LIVE_SESSION_SORT_INPUTS: LiveSessionSortInputs = {
  nodeMeta: new Map(),
  agentStatus: new Map(),
  providerCounts: new Map(),
};

function findProjectKeyInTree(
  tree: readonly ProjectTree[],
  agentKey: string | null,
  workspaceKey: string | null,
): string | null {
  let workspaceMatch: string | null = null;

  const visit = (nodes: readonly TreeNode[], projectKey: string): boolean => {
    for (const node of nodes) {
      if (agentKey !== null) {
        const nodeAgent = node.kind === "agent" ? node.key : node.agentKey;
        if (nodeAgent === agentKey) return true;
      }
      if (workspaceMatch === null && workspaceKey !== null && node.kind === "workspace" && node.key === workspaceKey) {
        workspaceMatch = projectKey;
      }
      if (node.children.length > 0 && visit(node.children, projectKey)) return true;
    }
    return false;
  };

  for (const block of tree) {
    if (visit(block.roots, block.projectKey)) return block.projectKey;
    if (block.idle && visit(block.idle, block.projectKey)) return block.projectKey;
  }
  return workspaceMatch;
}

export function resolveActiveSessionTarget(params: {
  activeAgentKey: string | null;
  activeWorkspaceKey: string | null;
  focusedSubagentParentKey: string | null;
  rowAgentByWorkspace: ReadonlyMap<string, string>;
  agentWorkspace: ReadonlyMap<string, string>;
  workspaceProject?: ReadonlyMap<string, string>;
  tree?: readonly ProjectTree[];
}): ActiveSessionTarget | null {
  const directAgent = params.activeAgentKey ?? params.focusedSubagentParentKey;
  const agentKey =
    directAgent ??
    (params.activeWorkspaceKey ? (params.rowAgentByWorkspace.get(params.activeWorkspaceKey) ?? null) : null);
  const workspaceKey = (agentKey ? params.agentWorkspace.get(agentKey) : undefined) ?? params.activeWorkspaceKey ?? null;
  if (!agentKey && !workspaceKey) return null;

  const projectKey =
    (params.tree ? findProjectKeyInTree(params.tree, agentKey, workspaceKey) : null) ??
    (workspaceKey ? (params.workspaceProject?.get(workspaceKey) ?? null) : null);
  return { agentKey, workspaceKey, projectKey };
}

export function sameActiveSessionTarget(
  a: ActiveSessionTarget | null,
  b: ActiveSessionTarget | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.agentKey === b.agentKey && a.workspaceKey === b.workspaceKey && a.projectKey === b.projectKey;
}

function sameFreezeScope(prev: ActiveSessionTarget, next: ActiveSessionTarget): boolean {
  if (prev.projectKey !== null && next.projectKey !== null) {
    return prev.projectKey === next.projectKey;
  }
  if (prev.projectKey === null) {
    return prev.agentKey === next.agentKey && prev.workspaceKey === next.workspaceKey;
  }
  return false;
}

function sameNodeMeta(a: NodeMeta | undefined, b: NodeMeta | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.lastPromptMs === b.lastPromptMs && a.lastActivityMs === b.lastActivityMs && a.createdMs === b.createdMs;
}

function sameAgentStatus(a: AgentStatusEntry | undefined, b: AgentStatusEntry | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.bucket === b.bucket &&
    a.activeTurn === b.activeTurn &&
    Boolean(a.pendingPermission) === Boolean(b.pendingPermission)
  );
}

function collectScopeKeys(
  target: ActiveSessionTarget,
  tree?: readonly ProjectTree[],
  agentWorkspace?: ReadonlyMap<string, string>,
): { agentKeys: Set<string>; workspaceKeys: Set<string> } {
  const agentKeys = new Set<string>();
  const workspaceKeys = new Set<string>();

  if (target.agentKey !== null) agentKeys.add(target.agentKey);
  if (target.workspaceKey !== null) workspaceKeys.add(target.workspaceKey);

  if (target.projectKey !== null && tree) {
    const visit = (nodes: readonly TreeNode[]): void => {
      for (const node of nodes) {
        if (node.kind === "workspace") {
          workspaceKeys.add(node.key);
          if (node.agentKey !== null) agentKeys.add(node.agentKey);
        } else {
          agentKeys.add(node.key);
          const ws = agentWorkspace?.get(node.key);
          if (ws) workspaceKeys.add(ws);
        }
        if (node.children.length > 0) visit(node.children);
      }
    };
    for (const block of tree) {
      if (block.projectKey !== target.projectKey) continue;
      visit(block.roots);
      if (block.idle) visit(block.idle);
    }
  }

  return { agentKeys, workspaceKeys };
}

function snapshotScope(
  target: ActiveSessionTarget,
  prevLive: LiveSessionSortInputs,
  live: LiveSessionSortInputs,
  tree?: readonly ProjectTree[],
  agentWorkspace?: ReadonlyMap<string, string>,
): ActiveSessionFreeze {
  const { agentKeys, workspaceKeys } = collectScopeKeys(target, tree, agentWorkspace);
  const nodeMeta = new Map<string, NodeMeta>();
  const agentStatus = new Map<string, AgentStatusEntry>();
  const providerCounts = new Map<string, number>();

  for (const key of agentKeys) {
    const meta = prevLive.nodeMeta.get(key) ?? live.nodeMeta.get(key);
    if (meta) nodeMeta.set(key, meta);
    const status = prevLive.agentStatus.get(key) ?? live.agentStatus.get(key);
    if (status) agentStatus.set(key, status);
    providerCounts.set(key, prevLive.providerCounts.get(key) ?? live.providerCounts.get(key) ?? 0);
  }
  for (const key of workspaceKeys) {
    if (nodeMeta.has(key)) continue;
    const meta = prevLive.nodeMeta.get(key) ?? live.nodeMeta.get(key);
    if (meta) nodeMeta.set(key, meta);
  }

  return { target, nodeMeta, agentStatus, providerCounts };
}

/**
 * Keeps the active project's pre-entry sorting snapshot while the user stays in any chat
 * of that project. Switching to a chat in a different project (or exiting) immediately
 * releases the previous project and snapshots the newly entered project from `prevLive`
 * (falling back to `live`).
 */
export function reconcileActiveSessionFreeze(
  prevFreeze: ActiveSessionFreeze | null,
  prevLive: LiveSessionSortInputs,
  activeTarget: ActiveSessionTarget | null,
  live: LiveSessionSortInputs,
  tree?: readonly ProjectTree[],
  agentWorkspace?: ReadonlyMap<string, string>,
): ActiveSessionFreeze | null {
  if (!activeTarget) return null;

  if (!prevFreeze || !sameFreezeScope(prevFreeze.target, activeTarget)) {
    return snapshotScope(activeTarget, prevLive, live, tree, agentWorkspace);
  }

  const { agentKeys, workspaceKeys } = collectScopeKeys(activeTarget, tree, agentWorkspace);
  const metaKeys = new Set<string>([...agentKeys, ...workspaceKeys]);

  let nodeMetaChanged = false;
  const nextNodeMeta = new Map<string, NodeMeta>();
  for (const key of metaKeys) {
    const existing = prevFreeze.nodeMeta.get(key);
    if (existing !== undefined) {
      nextNodeMeta.set(key, existing);
    } else {
      const incoming = prevLive.nodeMeta.get(key) ?? live.nodeMeta.get(key);
      if (incoming !== undefined) {
        nextNodeMeta.set(key, incoming);
        nodeMetaChanged = true;
      }
    }
  }
  if (nextNodeMeta.size !== prevFreeze.nodeMeta.size) nodeMetaChanged = true;

  let agentStatusChanged = false;
  const nextAgentStatus = new Map<string, AgentStatusEntry>();
  for (const key of agentKeys) {
    const existing = prevFreeze.agentStatus.get(key);
    if (existing !== undefined) {
      nextAgentStatus.set(key, existing);
    } else {
      const incoming = prevLive.agentStatus.get(key) ?? live.agentStatus.get(key);
      if (incoming !== undefined) {
        nextAgentStatus.set(key, incoming);
        agentStatusChanged = true;
      }
    }
  }
  if (nextAgentStatus.size !== prevFreeze.agentStatus.size) agentStatusChanged = true;

  let providerCountsChanged = false;
  const nextProviderCounts = new Map<string, number>();
  for (const key of agentKeys) {
    const existing = prevFreeze.providerCounts.get(key);
    if (existing !== undefined) {
      nextProviderCounts.set(key, existing);
    } else {
      nextProviderCounts.set(key, prevLive.providerCounts.get(key) ?? live.providerCounts.get(key) ?? 0);
      providerCountsChanged = true;
    }
  }
  if (nextProviderCounts.size !== prevFreeze.providerCounts.size) providerCountsChanged = true;

  const targetChanged = !sameActiveSessionTarget(prevFreeze.target, activeTarget);
  if (!targetChanged && !nodeMetaChanged && !agentStatusChanged && !providerCountsChanged) {
    return prevFreeze;
  }

  return {
    target: targetChanged ? activeTarget : prevFreeze.target,
    nodeMeta: nodeMetaChanged ? nextNodeMeta : prevFreeze.nodeMeta,
    agentStatus: agentStatusChanged ? nextAgentStatus : prevFreeze.agentStatus,
    providerCounts: providerCountsChanged ? nextProviderCounts : prevFreeze.providerCounts,
  };
}

/**
 * Overlays the frozen sorting inputs for the active project onto the live maps.
 * Reuses the original map references whenever no entry diverges from the live state.
 */
export function applyActiveSessionFreeze(
  live: LiveSessionSortInputs,
  freeze: ActiveSessionFreeze | null,
): LiveSessionSortInputs {
  if (!freeze) return live;

  let nodeMeta = live.nodeMeta;
  let nextNodeMeta: Map<string, NodeMeta> | null = null;
  for (const [key, frozen] of freeze.nodeMeta) {
    if (!sameNodeMeta(live.nodeMeta.get(key), frozen)) {
      if (!nextNodeMeta) nextNodeMeta = new Map(live.nodeMeta);
      nextNodeMeta.set(key, frozen);
    }
  }
  if (nextNodeMeta) nodeMeta = nextNodeMeta;

  let agentStatus = live.agentStatus;
  let nextAgentStatus: Map<string, AgentStatusEntry> | null = null;
  for (const [key, frozen] of freeze.agentStatus) {
    if (!sameAgentStatus(live.agentStatus.get(key), frozen)) {
      if (!nextAgentStatus) nextAgentStatus = new Map(live.agentStatus);
      nextAgentStatus.set(key, frozen);
    }
  }
  if (nextAgentStatus) agentStatus = nextAgentStatus;

  let providerCounts = live.providerCounts;
  let nextProviderCounts: Map<string, number> | null = null;
  for (const [key, frozen] of freeze.providerCounts) {
    if ((live.providerCounts.get(key) ?? 0) !== frozen) {
      if (!nextProviderCounts) nextProviderCounts = new Map(live.providerCounts);
      if (frozen > 0) nextProviderCounts.set(key, frozen);
      else nextProviderCounts.delete(key);
    }
  }
  if (nextProviderCounts) providerCounts = nextProviderCounts;

  if (nodeMeta === live.nodeMeta && agentStatus === live.agentStatus && providerCounts === live.providerCounts) {
    return live;
  }
  return { nodeMeta, agentStatus, providerCounts };
}
