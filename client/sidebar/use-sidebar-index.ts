import { useCallback, useMemo } from "react";
import { useAgents, useWorkspaces } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import type { SidebarSortMode } from "../../shared/sidebar-settings";
import { effectiveChatActivityAt, emptyWorkspaceActivityAt, parseTimestampMs, type ActivityFreezeMap, type NodeMeta } from "../../shared/sidebar-logic";
import { quantizeActivityMs } from "../../shared/sidebar-perf";

const SEP = "\u001f";
const NEVER = () => false;
const EMPTY_NODE_META: ReadonlyMap<string, NodeMeta> = new Map();

export function useSidebarIndex({
  inTree,
  visibleAgent,
  sortMode,
  exactChatActivity,
  activityFreezes,
}: {
  inTree: (w: PluginWorkspaceSnapshot) => boolean;
  visibleAgent: (a: PluginAgentSnapshot) => boolean;
  sortMode: SidebarSortMode;
  exactChatActivity: boolean;
  activityFreezes?: ActivityFreezeMap;
}): ReadonlyMap<string, NodeMeta> {
  const needTimestamps = exactChatActivity || sortMode !== "manual";
  const needActivity = exactChatActivity || sortMode === "last_activity";

  const workspaceWhere = useCallback(
    (w: PluginWorkspaceSnapshot) => (needTimestamps ? inTree(w) : false),
    [needTimestamps, inTree],
  );
  const agentWhere = useCallback(
    (a: PluginAgentSnapshot) => (needTimestamps ? visibleAgent(a) : false),
    [needTimestamps, visibleAgent],
  );

  const workspaceGroups = useWorkspaces({
    where: needTimestamps ? workspaceWhere : NEVER,
    groupBy: (w) => [w.lastPromptAt ?? "", w.createdAt ?? "", exactChatActivity ? emptyWorkspaceActivityAt(w) ?? "" : ""].join(SEP),
  });

  // Status and Project compare the same exact chat timestamps used by the row labels.
  // Host's optional activity sort still buckets time to avoid churn during streaming.
  const agentGroups = useAgents({
    where: needTimestamps ? agentWhere : NEVER,
    groupBy: needActivity
      ? (a) => {
          const ms = parseTimestampMs(effectiveChatActivityAt(a.ref.key, a, activityFreezes));
          return [String(exactChatActivity ? ms : quantizeActivityMs(ms)), a.createdAt, a.workspace.key].join(SEP);
        }
      : (a) => a.createdAt,
  });

  return useMemo(() => {
    if (!needTimestamps) return EMPTY_NODE_META;

    const nodeMeta = new Map<string, NodeMeta>();
    // Only Host's activity mode uses the aggregate time for occupied workspaces.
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
          if (!exactChatActivity && workspaceKey) {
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
      const [lastPromptAt = "", createdAt = "", emptyActivityAt = ""] = String(group.key).split(SEP);
      const lastPromptMs = parseTimestampMs(lastPromptAt);
      const createdMs = parseTimestampMs(createdAt);

      for (const ref of group.items) {
        const lastActivityMs = exactChatActivity ? parseTimestampMs(emptyActivityAt) : Math.max(wsActivity.get(ref.key) ?? 0, lastPromptMs, createdMs);
        nodeMeta.set(ref.key, { lastPromptMs, lastActivityMs, createdMs });
      }
    }

    return nodeMeta;
  }, [needTimestamps, needActivity, exactChatActivity, workspaceGroups, agentGroups]);
}
