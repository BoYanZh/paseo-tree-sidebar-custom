import { useCallback, useMemo } from "react";
import { useAgents, useWorkspaces } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import type { SidebarSortMode } from "../../shared/sidebar-settings";
import { parseTimestampMs, type NodeMeta } from "../../shared/sidebar-logic";
import { quantizeActivityMs } from "../../shared/sidebar-perf";

const SEP = "\u001f";
const NEVER = () => false;
const EMPTY_NODE_META: ReadonlyMap<string, NodeMeta> = new Map();

export function useSidebarIndex({
  inTree,
  visibleAgent,
  sortMode,
}: {
  inTree: (w: PluginWorkspaceSnapshot) => boolean;
  visibleAgent: (a: PluginAgentSnapshot) => boolean;
  sortMode: SidebarSortMode;
}): ReadonlyMap<string, NodeMeta> {
  const needTimestamps = sortMode !== "manual";
  const needActivity = sortMode === "last_activity";

  const workspaceWhere = useCallback(
    (w: PluginWorkspaceSnapshot) => (needTimestamps ? inTree(w) : false),
    [needTimestamps, inTree],
  );
  const agentWhere = useCallback(
    (a: PluginAgentSnapshot) => (needTimestamps ? visibleAgent(a) : false),
    [needTimestamps, visibleAgent],
  );

  // Manual mode never subscribes to timestamps (where returns false -> constant []).
  const workspaceGroups = useWorkspaces({
    where: needTimestamps ? workspaceWhere : NEVER,
    groupBy: (w) => [w.lastPromptAt ?? "", w.createdAt ?? ""].join(SEP),
  });

  // In `last_prompt` mode, omit `lastActivityAt` entirely so streaming turns never trigger sidebar
  // re-renders. In `last_activity` mode, quantize `lastActivityAt` to coarse 15s buckets so rapid
  // token/tool ticks within the same window keep group keys identical.
  const agentGroups = useAgents({
    where: needTimestamps ? agentWhere : NEVER,
    groupBy: needActivity
      ? (a) => [String(quantizeActivityMs(parseTimestampMs(a.lastActivityAt))), a.createdAt, a.workspace.key].join(SEP)
      : (a) => a.createdAt,
  });

  return useMemo(() => {
    if (!needTimestamps) return EMPTY_NODE_META;

    const nodeMeta = new Map<string, NodeMeta>();
    // Track per-workspace max agent activity so workspace rows stay accurate when sorted by last_activity.
    const wsActivity = new Map<string, number>();

    for (const group of agentGroups) {
      if (needActivity) {
        const [bucketMsStr = "0", createdAt = "", workspaceKey = ""] = String(group.key).split(SEP);
        const lastActivityMs = Number(bucketMsStr) || 0;
        const createdMs = parseTimestampMs(createdAt);

        for (const ref of group.items) {
          nodeMeta.set(ref.key, {
            lastPromptMs: 0,
            lastActivityMs,
            createdMs,
          });
          if (workspaceKey) {
            const prev = wsActivity.get(workspaceKey) ?? 0;
            if (lastActivityMs > prev) wsActivity.set(workspaceKey, lastActivityMs);
          }
        }
      } else {
        const createdMs = parseTimestampMs(String(group.key));
        for (const ref of group.items) {
          nodeMeta.set(ref.key, {
            lastPromptMs: 0,
            lastActivityMs: 0,
            createdMs,
          });
        }
      }
    }

    for (const group of workspaceGroups) {
      const [lastPromptAt = "", createdAt = ""] = String(group.key).split(SEP);
      const lastPromptMs = parseTimestampMs(lastPromptAt);
      const createdMs = parseTimestampMs(createdAt);

      for (const ref of group.items) {
        const agentActivityMs = needActivity ? (wsActivity.get(ref.key) ?? 0) : 0;
        nodeMeta.set(ref.key, {
          lastPromptMs,
          lastActivityMs: Math.max(agentActivityMs, lastPromptMs, createdMs),
          createdMs,
        });
      }
    }

    return nodeMeta;
  }, [needTimestamps, needActivity, workspaceGroups, agentGroups]);
}
