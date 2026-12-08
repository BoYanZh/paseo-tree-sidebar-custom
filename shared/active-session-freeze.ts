// Defer sidebar position updates for the currently active session until the user leaves it
// or switches to another session. Visual row status/badges stay live; only sorting inputs are held.

import type { NodeMeta } from "./sidebar-logic";
import type { AgentStatusEntry } from "./sidebar-perf";

export interface ActiveSessionTarget {
  readonly agentKey: string | null;
  readonly workspaceKey: string | null;
}

export interface LiveSessionSortInputs {
  readonly nodeMeta: ReadonlyMap<string, NodeMeta>;
  readonly agentStatus: ReadonlyMap<string, AgentStatusEntry>;
  readonly providerCounts: ReadonlyMap<string, number>;
}

export interface ActiveSessionFreeze {
  readonly target: ActiveSessionTarget;
  readonly agentMeta?: NodeMeta;
  readonly workspaceMeta?: NodeMeta;
  readonly agentStatus?: AgentStatusEntry;
  readonly providerCount?: number;
}

export const EMPTY_LIVE_SESSION_SORT_INPUTS: LiveSessionSortInputs = {
  nodeMeta: new Map(),
  agentStatus: new Map(),
  providerCounts: new Map(),
};

export function resolveActiveSessionTarget(params: {
  activeAgentKey: string | null;
  activeWorkspaceKey: string | null;
  focusedSubagentParentKey: string | null;
  rowAgentByWorkspace: ReadonlyMap<string, string>;
  agentWorkspace: ReadonlyMap<string, string>;
}): ActiveSessionTarget | null {
  const directAgent = params.activeAgentKey ?? params.focusedSubagentParentKey;
  const agentKey =
    directAgent ??
    (params.activeWorkspaceKey ? (params.rowAgentByWorkspace.get(params.activeWorkspaceKey) ?? null) : null);
  const workspaceKey = (agentKey ? params.agentWorkspace.get(agentKey) : undefined) ?? params.activeWorkspaceKey ?? null;
  if (!agentKey && !workspaceKey) return null;
  return { agentKey, workspaceKey };
}

export function sameActiveSessionTarget(
  a: ActiveSessionTarget | null,
  b: ActiveSessionTarget | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.agentKey === b.agentKey && a.workspaceKey === b.workspaceKey;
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

/**
 * Keeps the active session's pre-entry sorting snapshot while the user stays in that session.
 * When switching to another session (or exiting), the previous session is immediately released
 * and the newly entered session is snapshotted from `prevLive` (falling back to `live`).
 */
export function reconcileActiveSessionFreeze(
  prevFreeze: ActiveSessionFreeze | null,
  prevLive: LiveSessionSortInputs,
  activeTarget: ActiveSessionTarget | null,
  live: LiveSessionSortInputs,
): ActiveSessionFreeze | null {
  if (!activeTarget) return null;

  const { agentKey, workspaceKey } = activeTarget;
  if (prevFreeze && sameActiveSessionTarget(prevFreeze.target, activeTarget)) {
    // Backfill fields that were not yet loaded when the session first became active.
    const nextAgentMeta = prevFreeze.agentMeta ?? (agentKey ? live.nodeMeta.get(agentKey) : undefined);
    const nextWorkspaceMeta = prevFreeze.workspaceMeta ?? (workspaceKey ? live.nodeMeta.get(workspaceKey) : undefined);
    const nextAgentStatus = prevFreeze.agentStatus ?? (agentKey ? live.agentStatus.get(agentKey) : undefined);
    const nextProviderCount =
      prevFreeze.providerCount ?? (agentKey ? (live.providerCounts.get(agentKey) ?? 0) : undefined);
    if (
      nextAgentMeta === prevFreeze.agentMeta &&
      nextWorkspaceMeta === prevFreeze.workspaceMeta &&
      nextAgentStatus === prevFreeze.agentStatus &&
      nextProviderCount === prevFreeze.providerCount
    ) {
      return prevFreeze;
    }
    return {
      target: prevFreeze.target,
      agentMeta: nextAgentMeta,
      workspaceMeta: nextWorkspaceMeta,
      agentStatus: nextAgentStatus,
      providerCount: nextProviderCount,
    };
  }

  return {
    target: activeTarget,
    agentMeta: agentKey ? (prevLive.nodeMeta.get(agentKey) ?? live.nodeMeta.get(agentKey)) : undefined,
    workspaceMeta: workspaceKey ? (prevLive.nodeMeta.get(workspaceKey) ?? live.nodeMeta.get(workspaceKey)) : undefined,
    agentStatus: agentKey ? (prevLive.agentStatus.get(agentKey) ?? live.agentStatus.get(agentKey)) : undefined,
    providerCount: agentKey ? (prevLive.providerCounts.get(agentKey) ?? live.providerCounts.get(agentKey) ?? 0) : undefined,
  };
}

/**
 * Overlays the frozen sorting inputs for the active session onto the live maps.
 * Reuses the original map references whenever no entry diverges from the live state.
 */
export function applyActiveSessionFreeze(
  live: LiveSessionSortInputs,
  freeze: ActiveSessionFreeze | null,
): LiveSessionSortInputs {
  if (!freeze) return live;
  const { agentKey, workspaceKey } = freeze.target;

  const agentMetaDiffers =
    agentKey !== null && freeze.agentMeta !== undefined && !sameNodeMeta(live.nodeMeta.get(agentKey), freeze.agentMeta);
  const workspaceMetaDiffers =
    workspaceKey !== null &&
    freeze.workspaceMeta !== undefined &&
    !sameNodeMeta(live.nodeMeta.get(workspaceKey), freeze.workspaceMeta);

  let nodeMeta = live.nodeMeta;
  if (agentMetaDiffers || workspaceMetaDiffers) {
    const next = new Map(live.nodeMeta);
    if (agentMetaDiffers && agentKey && freeze.agentMeta) next.set(agentKey, freeze.agentMeta);
    if (workspaceMetaDiffers && workspaceKey && freeze.workspaceMeta) next.set(workspaceKey, freeze.workspaceMeta);
    nodeMeta = next;
  }

  let agentStatus = live.agentStatus;
  if (
    agentKey !== null &&
    freeze.agentStatus !== undefined &&
    !sameAgentStatus(live.agentStatus.get(agentKey), freeze.agentStatus)
  ) {
    const next = new Map(live.agentStatus);
    next.set(agentKey, freeze.agentStatus);
    agentStatus = next;
  }

  let providerCounts = live.providerCounts;
  if (
    agentKey !== null &&
    freeze.providerCount !== undefined &&
    (live.providerCounts.get(agentKey) ?? 0) !== freeze.providerCount
  ) {
    const next = new Map(live.providerCounts);
    if (freeze.providerCount > 0) next.set(agentKey, freeze.providerCount);
    else next.delete(agentKey);
    providerCounts = next;
  }

  if (nodeMeta === live.nodeMeta && agentStatus === live.agentStatus && providerCounts === live.providerCounts) {
    return live;
  }
  return { nodeMeta, agentStatus, providerCounts };
}
