// The git worktree and branch of session folders, asked of the plugin's own daemon. Shared by the
// Tree Sidebar tree and the badge it adds to Paseo's own sidebar rows (worktree-badge-item.tsx).
//
// Paseo's workspace snapshot already has the branch and whether a workspace is a worktree. It has
// no linked worktree path, no default branch and no detached HEAD, and nothing at all per agent
// folder, so the badge still needs this lookup; the branch-only fallback uses the snapshot.
import { useCallback, useEffect, useMemo, useRef } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAgents, useRpc, useWorkspaces } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { MAX_WORKTREE_CWDS, projectWorktrees, worktreeKey, type WorktreeInfo } from "../shared/project-rpc";
import { sameGitWorktree, shareUnchanged } from "../shared/sidebar-perf";
import { OWN_HOST_KEY, useOwnHost } from "./own-host";

type GitWorktree = Extract<WorktreeInfo, { kind: "git" }>;

const visibleWorkspace = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;
const visibleAgent = (a: PluginAgentSnapshot) => !a.background;
const NEVER = () => false;

const WORKTREE_REFRESH_MS = 60_000;
export const EVENT_WORKTREE_THROTTLE_MS = 1_500;
const NO_WORKTREES: ReadonlyMap<string, GitWorktree> = new Map();

/**
 * Merges a targeted subset of freshly queried `cwds` into an existing worktree map, preserving the
 * previous map (and any unchanged entry references) when nothing on disk changed.
 */
export function mergeWorktreeUpdates(
  previous: ReadonlyMap<string, GitWorktree>,
  hostId: string,
  queriedCwds: readonly string[],
  updates: Readonly<Record<string, WorktreeInfo>>,
): ReadonlyMap<string, GitWorktree> {
  const next = new Map(previous);
  for (const cwd of queriedCwds) {
    const key = worktreeKey(hostId, cwd);
    const info = updates[cwd];
    if (info && info.kind === "git") next.set(key, info);
    else if (info) next.delete(key);
  }
  return shareUnchanged(previous, next, sameGitWorktree);
}

/**
 * Picks which `watchCwds` are due for an event-driven refresh given `knownCwds` and per-cwd
 * timestamps, recording `now` for each chosen path.
 */
export function dueWatchCwds(
  watchCwds: readonly string[],
  knownCwds: ReadonlySet<string>,
  lastRefreshedAt: Map<string, number>,
  now: number,
  throttleMs = EVENT_WORKTREE_THROTTLE_MS,
): string[] {
  const due: string[] = [];
  const seen = new Set<string>();
  for (const cwd of watchCwds) {
    if (!cwd || seen.has(cwd) || !knownCwds.has(cwd)) continue;
    seen.add(cwd);
    const prev = lastRefreshedAt.get(cwd) ?? -Infinity;
    if (now - prev < throttleMs) continue;
    lastRefreshedAt.set(cwd, now);
    due.push(cwd);
  }
  return due;
}

/**
 * The git worktree and branch of every session folder, asked of the server in batches. A session
 * can switch branches while it works, so the answer is refreshed periodically and immediately
 * (throttled) when the active session switches or an agent turn completes.
 *
 * Only the plugin's own daemon can look into a folder, so only its host's sessions are asked
 * about, and the map is keyed by `worktreeKey(hostId, cwd)`: the same path on another host is a
 * different folder. Other hosts' rows keep Paseo's own branch line.
 */
export function useWorktrees(
  options: {
    agents?: boolean;
    enabled?: boolean;
    cwds?: readonly string[];
    watchCwds?: readonly string[];
    turnCompleteCount?: number;
  } = {},
): ReadonlyMap<string, GitWorktree> {
  const withAgents = options.agents ?? true;
  const enabled = options.enabled ?? true;
  const externalCwds = options.cwds;
  const watchCwds = options.watchCwds;
  const turnCompleteCount = options.turnCompleteCount ?? 0;
  const fetchWorktrees = useRpc(projectWorktrees);
  const queryClient = useQueryClient();
  const ownHost = useOwnHost();
  const onOwnHost = useCallback((s: { hostId: string }) => ownHost !== null && s.hostId === ownHost, [ownHost]);
  const needOwnQueries = enabled && externalCwds === undefined;
  const agentWhere = useCallback(
    (a: PluginAgentSnapshot) => needOwnQueries && withAgents && visibleAgent(a) && onOwnHost(a),
    [needOwnQueries, withAgents, onOwnHost],
  );
  const workspaceWhere = useCallback(
    (w: PluginWorkspaceSnapshot) => needOwnQueries && visibleWorkspace(w) && onOwnHost(w),
    [needOwnQueries, onOwnHost],
  );
  // Agents grouped by the folder they work in: one entry per distinct cwd.
  const byCwd = useAgents({ where: needOwnQueries && withAgents ? agentWhere : NEVER, groupBy: (a) => a.cwd });
  // Sorted and distinct, so the key only changes when the set of folders does, not their order.
  // A workspace's own folder is asked about too: a workspace with one agent is drawn as one row.
  const byDirectory = useWorkspaces({ where: needOwnQueries ? workspaceWhere : NEVER, groupBy: (w) => w.directory });
  const cwds = useMemo(() => {
    if (!enabled) return [];
    if (externalCwds !== undefined) return externalCwds;
    return [...new Set([...byCwd, ...byDirectory].map((g) => g.key).filter((c) => c.length > 0))].sort();
  }, [enabled, externalCwds, byCwd, byDirectory]);
  const cwdsSet = useMemo(() => new Set(cwds), [cwds]);
  const cwdsKey = cwds.join("\n");
  const queryKey = useMemo(() => ["tree-sidebar-custom", "worktrees", ownHost, cwdsKey] as const, [ownHost, cwdsKey]);
  const last = useRef<{ host: string | null; map: ReadonlyMap<string, GitWorktree> }>({ host: null, map: NO_WORKTREES });
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const found = new Map<string, GitWorktree>();
      if (ownHost === null) return found;
      for (let i = 0; i < cwds.length; i += MAX_WORKTREE_CWDS) {
        const { hostId, worktrees } = await fetchWorktrees({ cwds: cwds.slice(i, i + MAX_WORKTREE_CWDS) });
        // Another daemon answers now (the sidebar was moved to another host, or ownHost was only
        // a guess): its folders are not ownHost's. Learn its name; the next round asks its own sessions.
        if (hostId !== null && hostId !== ownHost) {
          queryClient.setQueryData(OWN_HOST_KEY, hostId);
          return new Map<string, GitWorktree>();
        }
        for (const [cwd, info] of Object.entries(worktrees)) {
          if (info.kind === "git") found.set(worktreeKey(ownHost, cwd), info);
        }
      }
      const prev = last.current.host === ownHost ? last.current.map : NO_WORKTREES;
      return shareUnchanged(prev, found, sameGitWorktree);
    },
    enabled: enabled && ownHost !== null && cwds.length > 0,
    staleTime: WORKTREE_REFRESH_MS,
    refetchInterval: WORKTREE_REFRESH_MS,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: 1,
  });

  const lastRefreshedAt = useRef(new Map<string, number>());
  const watchKey = watchCwds?.join("\n") ?? "";
  const queryLoaded = query.data !== undefined && !query.isPlaceholderData;
  useEffect(() => {
    if (!enabled || ownHost === null || !queryLoaded || !watchCwds || watchCwds.length === 0) return;
    const due = dueWatchCwds(watchCwds, cwdsSet, lastRefreshedAt.current, Date.now());
    if (due.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (let i = 0; i < due.length; i += MAX_WORKTREE_CWDS) {
        const batch = due.slice(i, i + MAX_WORKTREE_CWDS);
        try {
          const { hostId, worktrees } = await fetchWorktrees({ cwds: batch, fresh: true });
          if (cancelled) return;
          if (hostId !== null && hostId !== ownHost) {
            queryClient.setQueryData(OWN_HOST_KEY, hostId);
            return;
          }
          queryClient.setQueryData<ReadonlyMap<string, GitWorktree>>(queryKey, (prev) =>
            mergeWorktreeUpdates(prev ?? last.current.map, ownHost, batch, worktrees),
          );
        } catch {
          // Keep the last known badges on transient RPC failure.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, ownHost, queryLoaded, watchKey, turnCompleteCount, cwdsSet, fetchWorktrees, queryClient, queryKey, watchCwds]);

  // A failed refresh (or a server without project.worktrees) keeps the last answer, or none: the
  // rows lose their badge at worst and the sidebar is unaffected. An answer is only kept for the
  // host it was asked of: when the host becomes unknown or changes, the badges go rather than freeze.
  if (last.current.host !== ownHost) last.current = { host: ownHost, map: NO_WORKTREES };
  if (ownHost !== null && query.data && query.isPlaceholderData === false) {
    last.current = { host: ownHost, map: shareUnchanged(last.current.map, query.data, sameGitWorktree) };
  }
  return last.current.map;
}
