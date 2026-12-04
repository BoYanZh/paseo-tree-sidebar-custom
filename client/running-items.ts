import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getPaseoClient, useHosts, useRpc, type AgentRef } from "@getpaseo/plugin/client";
import { listProviderSubagents } from "../shared/agent-rpc";
import {
  applySubagentUpdate,
  clearFailed,
  dismissSubagent,
  seedSubagents,
  type BackgroundWorkItem,
  type ProviderSubagent,
  type ProviderSubagentUpdate,
  type SeedSubagentOptions,
  type SubagentIndex,
} from "../shared/running-items";
import { backgroundWorkStore } from "./background-work-store";

const EMPTY: SubagentIndex = new Map();
const NO_WORK: readonly BackgroundWorkItem[] = [];

export interface ProviderSubagents {
  /** Host id → sub-agent index, as of the last render. */
  readonly byHost: ReadonlyMap<string, SubagentIndex>;
  /** Increments when an event stream establishes or reconnects so own-host lists can resync. */
  readonly syncEpoch: number;
  /** The latest sub-agents of one agent; unchanged agents keep the same map. */
  forAgent(ref: AgentRef): ReadonlyMap<string, ProviderSubagent> | undefined;
  /** Called after any agent's sub-agents change, for rows that read `forAgent` (see `useAgentSubagents`). */
  subscribe(listener: () => void): () => void;
  /** Forgets a parent's failed sub-agents; called when the user opens the parent. */
  acknowledge(ref: AgentRef): void;
  /** Dismisses one failed sub-agent from its parent's list. */
  dismiss(ref: AgentRef, subagentId: string): void;
  seed(ref: AgentRef, list: readonly ProviderSubagent[], options?: SeedSubagentOptions): void;
  seedHostBatch(
    hostId: string,
    lists: Readonly<Record<string, readonly ProviderSubagent[]>>,
    options: { readonly includeFailedFor: ReadonlySet<string>; readonly requestedAt: string },
  ): void;
}

/**
 * Provider sub-agents per host, from `agent.provider_subagents.update` events. `getPaseoClient`
 * does not expose the list request to plugins yet, so on this plugin's own host `useSyncOwnHostSubagents`
 * seeds running/failed sub-agents via the shared local daemon connection on establish and reconnect;
 * `useSeedSubagents` also probes the client handle in case a future Paseo adds it for all hosts.
 */
export function useProviderSubagents(enabled: boolean): ProviderSubagents {
  const hosts = useHosts();
  const onlineHosts = JSON.stringify(hosts.filter((host) => host.status === "online").map((host) => host.serverId).sort());
  const [byHost, setByHost] = useState<ReadonlyMap<string, SubagentIndex>>(new Map());
  const [syncEpoch, setSyncEpoch] = useState(0);
  // The object handed to rows stays the same across updates, so an update re-renders only the rows
  // whose agent's sub-agents changed (they subscribe), not every row through the sidebar context.
  const latest = useRef(byHost);
  latest.current = byHost;
  const listeners = useRef(new Set<() => void>());
  useEffect(() => {
    for (const listener of [...listeners.current]) listener();
  }, [byHost]);

  useEffect(() => {
    setByHost(new Map());
    if (!enabled) return;
    const lifetime = new AbortController();
    for (const hostId of JSON.parse(onlineHosts) as string[]) {
      const subscription = getPaseoClient(hostId).observeEvents(["agent.provider_subagents.update"], { signal: lifetime.signal });
      subscription.subscribe({
        snapshot() {
          if (!lifetime.signal.aborted) setSyncEpoch((n) => n + 1);
        },
        update(message) {
          if (lifetime.signal.aborted || message.type !== "agent.provider_subagents.update") return;
          const update = message.payload as ProviderSubagentUpdate;
          if (update.kind === "timeline") return;
          setByHost((current) => {
            const index = current.get(hostId) ?? EMPTY;
            const next = applySubagentUpdate(index, update);
            if (next === index) return current;
            const result = new Map(current);
            result.set(hostId, next);
            return result;
          });
        },
        error() {},
      });
      lifetime.signal.addEventListener("abort", () => void subscription.release().catch(() => {}), { once: true });
    }
    return () => lifetime.abort();
  }, [onlineHosts, enabled]);

  const change = useCallback(
    (ref: AgentRef, fn: (index: SubagentIndex) => SubagentIndex) =>
      setByHost((current) => {
        const index = current.get(ref.hostId) ?? EMPTY;
        const next = fn(index);
        if (next === index) return current;
        const result = new Map(current);
        result.set(ref.hostId, next);
        return result;
      }),
    [],
  );

  const forAgent = useCallback((ref: AgentRef) => latest.current.get(ref.hostId)?.get(ref.id), []);
  const subscribe = useCallback((listener: () => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);
  const acknowledge = useCallback(
    (ref: AgentRef) => change(ref, (index) => clearFailed(index, ref.id)),
    [change],
  );
  const dismiss = useCallback(
    (ref: AgentRef, subagentId: string) => change(ref, (index) => dismissSubagent(index, ref.id, subagentId)),
    [change],
  );
  const seed = useCallback(
    (ref: AgentRef, list: readonly ProviderSubagent[], options?: SeedSubagentOptions) =>
      change(ref, (index) => seedSubagents(index, ref.id, list, options)),
    [change],
  );
  const seedHostBatch = useCallback(
    (
      hostId: string,
      lists: Readonly<Record<string, readonly ProviderSubagent[]>>,
      options: { readonly includeFailedFor: ReadonlySet<string>; readonly requestedAt: string },
    ) => {
      setByHost((current) => {
        let index = current.get(hostId) ?? EMPTY;
        for (const [parentAgentId, list] of Object.entries(lists)) {
          index = seedSubagents(index, parentAgentId, list, {
            includeFailed: options.includeFailedFor.has(parentAgentId),
            requestedAt: options.requestedAt,
          });
        }
        if (index === (current.get(hostId) ?? EMPTY)) return current;
        const result = new Map(current);
        if (index.size === 0) result.delete(hostId);
        else result.set(hostId, index);
        return result;
      });
    },
    [],
  );

  return useMemo(
    () => ({
      get byHost() {
        return latest.current;
      },
      syncEpoch,
      forAgent,
      subscribe,
      acknowledge,
      dismiss,
      seed,
      seedHostBatch,
    }),
    [syncEpoch, forAgent, subscribe, acknowledge, dismiss, seed, seedHostBatch],
  );
}

/**
 * Seeds and resyncs provider sub-agents on this plugin's own host when the event subscription
 * establishes or reconnects, or when a running/unread parent session first appears.
 */
export function useSyncOwnHostSubagents(input: {
  readonly enabled: boolean;
  readonly ownHost: string | null;
  readonly subagents: ProviderSubagents;
  readonly candidateParentIds: readonly string[];
  readonly includeFailedIds: ReadonlySet<string>;
}): void {
  const { enabled, ownHost, subagents, candidateParentIds, includeFailedIds } = input;
  const invoke = useRpc(listProviderSubagents);
  const seededRef = useRef<{ hostId: string | null; epoch: number; ids: Set<string> }>({
    hostId: null,
    epoch: 0,
    ids: new Set(),
  });
  const candidateKey = candidateParentIds.join("\u0000");

  useEffect(() => {
    if (!enabled || !ownHost || subagents.syncEpoch === 0) return;
    if (seededRef.current.hostId !== ownHost || seededRef.current.epoch !== subagents.syncEpoch) {
      seededRef.current = { hostId: ownHost, epoch: subagents.syncEpoch, ids: new Set() };
    }
    const existingTracked = [...(subagents.byHost.get(ownHost)?.keys() ?? [])];
    const toFetch = [...new Set([...candidateParentIds, ...existingTracked])].filter(
      (id) => !seededRef.current.ids.has(id),
    );
    if (toFetch.length === 0) return;
    for (const id of toFetch) seededRef.current.ids.add(id);
    const requestedAt = new Date().toISOString();
    const includeFailedSnapshot = new Set(includeFailedIds);
    let alive = true;
    invoke({ hostId: ownHost, parentAgentIds: toFetch.slice(0, 200) })
      .then((res) => {
        if (!alive || !res.done) return;
        subagents.seedHostBatch(ownHost, res.subagents, {
          includeFailedFor: includeFailedSnapshot,
          requestedAt,
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled, ownHost, subagents.syncEpoch, candidateKey, invoke, subagents, candidateParentIds, includeFailedIds]);
}

/** One agent's sub-agents, re-rendering the caller only when they change. */
export function useAgentSubagents(subagents: ProviderSubagents, ref: AgentRef | null): ReadonlyMap<string, ProviderSubagent> | undefined {
  const get = () => (ref ? subagents.forAgent(ref) : undefined);
  return useSyncExternalStore(subagents.subscribe, get, get);
}

interface SubagentLister {
  list(): Promise<readonly ProviderSubagent[]>;
}

/** The list call a future Paseo may add to the agent handle; absent in 0.17. */
function subagentLister(ref: AgentRef): SubagentLister | null {
  const handle = getPaseoClient(ref.hostId).agents.ref(ref.id) as unknown as { providerSubagents?: Partial<SubagentLister> };
  const api = handle.providerSubagents;
  return api && typeof api.list === "function" ? (api as SubagentLister) : null;
}

/** Seeds a row's sub-agents once when the host can list them. */
export function useSeedSubagents(ref: AgentRef | null, subagents: ProviderSubagents, enabled: boolean): void {
  const key = enabled && ref ? ref.key : null;
  useEffect(() => {
    if (!key || !ref) return;
    let lister: SubagentLister | null = null;
    try {
      lister = subagentLister(ref);
    } catch {
      return;
    }
    if (!lister) return;
    let alive = true;
    lister.list().then((list) => { if (alive) subagents.seed(ref, list); }).catch(() => {});
    return () => { alive = false; };
    // `subagents` changes on every update; seeding once per row is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/** The agent's live background work, plus whether the initial list has arrived. */
export function useBackgroundWorkWithStatus(
  ref: AgentRef | null,
  count: number,
  enabled: boolean,
): { readonly items: readonly BackgroundWorkItem[]; readonly ready: boolean } {
  const [state, setState] = useState<{ items: readonly BackgroundWorkItem[]; ready: boolean }>({
    items: NO_WORK,
    ready: count <= 0,
  });
  const live = enabled && ref !== null && count > 0;
  const hostId = ref?.hostId ?? null;
  const agentId = ref?.id ?? null;
  useEffect(() => {
    if (!live || !hostId || !agentId) {
      if (enabled && hostId && agentId && count <= 0) {
        backgroundWorkStore.rememberLiveItems(hostId, agentId, NO_WORK);
      }
      setState((prev) => (prev.items === NO_WORK && prev.ready ? prev : { items: NO_WORK, ready: true }));
      return;
    }
    setState((prev) => (prev.ready ? { items: prev.items, ready: false } : prev));
    let alive = true;
    const unsubscribe = getPaseoClient(hostId).agents.ref(agentId).backgroundWork.subscribe(
      (next) => {
        if (!alive) return;
        backgroundWorkStore.rememberLiveItems(hostId, agentId, next);
        setState({ items: next, ready: true });
      },
      {
        onError: () => {
          if (alive) setState({ items: NO_WORK, ready: true });
        },
      },
    );
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [live, enabled, count, hostId, agentId]);
  return live ? state : { items: NO_WORK, ready: true };
}

/** The agent's live background work, subscribed only while its snapshot counts some. */
export function useBackgroundWork(ref: AgentRef | null, count: number, enabled: boolean): readonly BackgroundWorkItem[] {
  return useBackgroundWorkWithStatus(ref, count, enabled).items;
}

export async function stopBackgroundWork(ref: AgentRef, item: BackgroundWorkItem): Promise<void> {
  await getPaseoClient(ref.hostId).agents.ref(ref.id).backgroundWork.stop(item);
}
