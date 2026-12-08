import { useEffect, useMemo, useRef } from "react";
import type { NodeMeta } from "../../shared/sidebar-logic";
import {
  computeDescendantSummaries,
  type AgentStatusEntry,
  type NodeDescendantSummary,
} from "../../shared/sidebar-perf";
import type { ProjectTree } from "../../shared/tree";
import {
  EMPTY_LIVE_SESSION_SORT_INPUTS,
  applyActiveSessionFreeze,
  reconcileActiveSessionFreeze,
  type ActiveSessionFreeze,
  type ActiveSessionTarget,
  type LiveSessionSortInputs,
} from "../../shared/active-session-freeze";

/**
 * Holds the active project's sorting inputs at their pre-entry snapshot while the user
 * stays in any chat of that project, releasing once they switch to another project or
 * exit the session, while leaving visual row status live.
 */
export function useActiveSessionPositionFreeze({
  activeTarget,
  tree,
  agentWorkspace,
  nodeMeta,
  agentStatus,
  providerCounts,
  descendantSummary,
}: {
  activeTarget: ActiveSessionTarget | null;
  tree: readonly ProjectTree[];
  agentWorkspace: ReadonlyMap<string, string>;
  nodeMeta: ReadonlyMap<string, NodeMeta>;
  agentStatus: ReadonlyMap<string, AgentStatusEntry>;
  providerCounts: ReadonlyMap<string, number>;
  descendantSummary: ReadonlyMap<string, NodeDescendantSummary>;
}): {
  readonly sortNodeMeta: ReadonlyMap<string, NodeMeta>;
  readonly sortAgentStatus: ReadonlyMap<string, AgentStatusEntry>;
  readonly sortDescendantSummary: ReadonlyMap<string, NodeDescendantSummary>;
} {
  const prevFreezeRef = useRef<ActiveSessionFreeze | null>(null);
  const prevLiveRef = useRef<LiveSessionSortInputs>(EMPTY_LIVE_SESSION_SORT_INPUTS);

  const live = useMemo<LiveSessionSortInputs>(
    () => ({ nodeMeta, agentStatus, providerCounts }),
    [nodeMeta, agentStatus, providerCounts],
  );

  const freeze = useMemo(
    () =>
      reconcileActiveSessionFreeze(
        prevFreezeRef.current,
        prevLiveRef.current,
        activeTarget,
        live,
        tree,
        agentWorkspace,
      ),
    [activeTarget, live, tree, agentWorkspace],
  );

  useEffect(() => {
    prevFreezeRef.current = freeze;
    prevLiveRef.current = live;
  }, [freeze, live]);

  const applied = useMemo(() => applyActiveSessionFreeze(live, freeze), [live, freeze]);

  const sortDescendantSummary = useMemo(() => {
    if (applied.agentStatus === agentStatus && applied.providerCounts === providerCounts) {
      return descendantSummary;
    }
    return computeDescendantSummaries(tree, applied.agentStatus, applied.providerCounts);
  }, [applied.agentStatus, applied.providerCounts, agentStatus, providerCounts, descendantSummary, tree]);

  return {
    sortNodeMeta: applied.nodeMeta,
    sortAgentStatus: applied.agentStatus,
    sortDescendantSummary,
  };
}
