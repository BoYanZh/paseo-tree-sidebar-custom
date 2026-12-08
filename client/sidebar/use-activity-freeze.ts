import { useEffect, useMemo, useRef } from "react";
import { useAgents } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { chatActivityAt } from "../../shared/sidebar-logic";
import {
  reconcileActivityFreezes,
  type ActivityFreezeMap,
  type ObservedAgentActivity,
} from "../../shared/activity-freeze";

const SEP = "\u001f";

/**
 * Watches settled agents for getpaseo/paseo#11648 (`requiresAttention: true -> false` on an
 * unloaded chat advancing `lastActivityAt` without running a turn) and keeps their pre-clear
 * timestamp until real activity occurs. Running/streaming agents share a single group key so
 * streaming causes zero extra renders.
 */
export function useActivityFreeze(
  visibleAgent: (a: PluginAgentSnapshot) => boolean,
  savedFreezes: ActivityFreezeMap | undefined,
  saveFreezes: (next: ActivityFreezeMap) => void,
): ActivityFreezeMap {
  const agentGroups = useAgents({
    where: visibleAgent,
    groupBy: (a) =>
      a.status === "idle" || a.status === "closed"
        ? [a.status, a.requiresAttention ? "1" : "0", chatActivityAt(a) ?? ""].join(SEP)
        : a.status,
  });

  const currentObserved = useMemo(() => {
    const map = new Map<string, ObservedAgentActivity>();
    for (const group of agentGroups) {
      const key = String(group.key);
      const parts = key.split(SEP);
      const status = parts[0] ?? "";
      const requiresAttention = parts[1] === "1";
      const activityAt = parts[2] ? parts[2] : null;
      const entry: ObservedAgentActivity = { status, requiresAttention, activityAt };
      for (const ref of group.items) {
        map.set(ref.key, entry);
      }
    }
    return map;
  }, [agentGroups]);

  const prevObservedRef = useRef<ReadonlyMap<string, ObservedAgentActivity>>(new Map());
  const localFreezesRef = useRef<ActivityFreezeMap>(savedFreezes ?? {});

  const { freezes, changed } = useMemo(() => {
    const base = savedFreezes && Object.keys(savedFreezes).length > 0 ? savedFreezes : localFreezesRef.current;
    return reconcileActivityFreezes(prevObservedRef.current, currentObserved, base);
  }, [currentObserved, savedFreezes]);

  useEffect(() => {
    prevObservedRef.current = currentObserved;
    localFreezesRef.current = freezes;
    if (changed) {
      saveFreezes(freezes);
    }
  }, [currentObserved, freezes, changed, saveFreezes]);

  return freezes;
}
