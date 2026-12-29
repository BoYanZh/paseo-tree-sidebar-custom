import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getPaseoClient, useHosts, useRpc, type AgentRef } from "@getpaseo/plugin/client";
import type { AgentStatusEntry } from "../shared/sidebar-perf";
import { listProviderSubagents } from "../shared/agent-rpc";
import {
  applySubagentUpdate,
  clearFailed,
  dismissSubagent,
  seedSubagents,
  type BackgroundWorkItem,
  type ProviderSubagent,
  type ProviderSubagentUpdate,
  type SubagentIndex,
} from "../shared/running-items";
import { backgroundWorkStore } from "./background-work-store";

const EMPTY: SubagentIndex = new Map();
const NO_WORK: readonly BackgroundWorkItem[] = [];

export interface ProviderSubagents {
  /** Host id → sub-agent index, as of the last render. */
  readonly byHost: ReadonlyMap<string, SubagentIndex>;
  /** Increments when an event stream establishes or reconnects so own-host lists can resync. */
  readonly epochs: ReadonlyMap<string, number>;
  /** The latest sub-agents of one agent; unchanged agents keep the same map. */
  forAgent(ref: AgentRef): ReadonlyMap<string, ProviderSubagent> | undefined;
  /** Called after any agent's sub-agents change, for rows that read `forAgent` (see `useAgentSubagents`). */
  subscribe(listener: () => void): () => void;
  /** Forgets a parent's failed sub-agents; called when the user opens the parent. */
  acknowledge(ref: AgentRef): void;
  /** Dismisses one failed sub-agent from its parent's list. */
  dismiss(ref: AgentRef, subagentId: string): void;
  load(hostId: string, fetch: () => Promise<ProviderLists>, includeFailedFor: ReadonlySet<string>): Promise<void>;
}

type ProviderLists = Readonly<Record<string, readonly ProviderSubagent[]>>;
interface PendingList {
  hostId: string;
  changed: Map<string, Set<string>>;
}

/**
 * Provider sub-agents per host, from `agent.provider_subagents.update` events. The plugin
 * seeds its own host via RPC and remote hosts via the optional Paseo 0.23 list API.
 * Each stream lives independently of row mounts and of other hosts connecting or disconnecting.
 */
export function useProviderSubagents(ownHost: string | null): ProviderSubagents {
  const hosts = useHosts();
  const onlineHosts = JSON.stringify(hosts.filter((host) => host.status === "online").map((host) => host.serverId).sort());
  const [byHost, setByHost] = useState<ReadonlyMap<string, SubagentIndex>>(new Map());
  const [epochs, setEpochs] = useState<ReadonlyMap<string, number>>(new Map());
  const streams = useRef(new Map<string, AbortController>());
  const pending = useRef(new Set<PendingList>());
  const ownHostRef = useRef(ownHost);
  ownHostRef.current = ownHost;
  // The object handed to rows stays the same across updates, so an update re-renders only the rows
  // whose agent's sub-agents changed (they subscribe), not every row through the sidebar context.
  const latest = useRef(byHost);
  latest.current = byHost;
  const listeners = useRef(new Set<() => void>());
  useEffect(() => {
    for (const listener of [...listeners.current]) listener();
  }, [byHost]);

  useEffect(() => () => {
    for (const lifetime of streams.current.values()) lifetime.abort();
    streams.current.clear();
    pending.current.clear();
  }, []);
  useEffect(() => {
    const online = new Set(JSON.parse(onlineHosts) as string[]);
    const invalidateLists = (hostId: string) => {
      for (const request of pending.current) if (request.hostId === hostId) pending.current.delete(request);
    };
    const forget = (hostId: string) => setByHost(current => {
      if (!current.has(hostId)) return current;
      const next = new Map(current);
      next.delete(hostId);
      return next;
    });
    for (const [hostId, lifetime] of streams.current) {
      if (online.has(hostId)) continue;
      lifetime.abort();
      streams.current.delete(hostId);
      invalidateLists(hostId);
      forget(hostId);
      setEpochs(current => { const next = new Map(current); next.delete(hostId); return next; });
    }
    for (const hostId of online) {
      if (streams.current.has(hostId)) continue;
      const lifetime = new AbortController();
      streams.current.set(hostId, lifetime);
      const subscription = getPaseoClient(hostId).observeEvents(["agent.provider_subagents.update"], { signal: lifetime.signal });
      subscription.subscribe({
        snapshot() {
          if (lifetime.signal.aborted) return;
          invalidateLists(hostId);
          // An event-only host may have missed a stop while disconnected. Don't rank stale work.
          if (hostId !== ownHostRef.current) forget(hostId);
          setEpochs(current => new Map(current).set(hostId, (current.get(hostId) ?? 0) + 1));
        },
        update(message) {
          if (lifetime.signal.aborted || message.type !== "agent.provider_subagents.update") return;
          const update = message.payload as ProviderSubagentUpdate;
          if (update.kind === "timeline") return;
          const parent = update.kind === "remove" ? update.parentAgentId : update.subagent.parentAgentId;
          const id = update.kind === "remove" ? update.subagentId : update.subagent.id;
          for (const request of pending.current) {
            if (request.hostId !== hostId) continue;
            const changed = request.changed.get(parent) ?? new Set<string>();
            changed.add(id);
            request.changed.set(parent, changed);
          }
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
  }, [onlineHosts]);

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
  const load = useCallback(async (hostId: string, fetch: () => Promise<ProviderLists>, includeFailedFor: ReadonlySet<string>) => {
    // Keep only IDs touched during this request. A terminal event may leave no record in the
    // index; a timestamp comparison alone would let a late list resurrect that task.
    const request: PendingList = { hostId, changed: new Map() };
    pending.current.add(request);
    try {
      const lists = await fetch();
      if (!pending.current.has(request)) return;
      setByHost(current => {
        const before = current.get(hostId) ?? EMPTY;
        let next = before;
        for (const [parent, list] of Object.entries(lists)) {
          next = seedSubagents(next, parent, list, {
            includeFailed: includeFailedFor.has(parent), changedDuringList: request.changed.get(parent),
          });
        }
        return next === before ? current : new Map(current).set(hostId, next);
      });
    } finally {
      pending.current.delete(request);
    }
  }, []);

  return useMemo(
    () => ({
      get byHost() {
        return latest.current;
      },
      epochs,
      forAgent,
      subscribe,
      acknowledge,
      dismiss,
      load,
    }),
    [epochs, forAgent, subscribe, acknowledge, dismiss, load],
  );
}

/** Discover even idle/collapsed parents, once per host connection. Only the detail rows are optional. */
export function useSyncProviderLists(
  ownHost: string | null, subagents: ProviderSubagents, refs: ReadonlyMap<string, AgentRef>,
  status: ReadonlyMap<string, AgentStatusEntry>,
): void {
  const invoke = useRpc(listProviderSubagents);
  const sessions = useRef(new Map<string, { epoch: number; local: boolean; ids: Set<string> }>());
  const latestStatus = useRef(status);
  latestStatus.current = status;
  useEffect(() => () => sessions.current.clear(), []);
  useEffect(() => {
    const active = sessions.current;
    for (const host of active.keys()) if (!subagents.epochs.has(host)) active.delete(host);
    const newParents = new Map<string, AgentRef[]>();
    for (const ref of refs.values()) {
      const epoch = subagents.epochs.get(ref.hostId);
      if (epoch === undefined) continue; // subscribe before listing, so a transition cannot slip between them
      const local = ref.hostId === ownHost;
      let session = active.get(ref.hostId);
      if (!session || session.epoch !== epoch || session.local !== local) {
        session = { epoch, local, ids: new Set() };
        active.set(ref.hostId, session);
      }
      if (session.ids.has(ref.id)) continue;
      session.ids.add(ref.id);
      const parents = newParents.get(ref.hostId) ?? [];
      parents.push(ref);
      newParents.set(ref.hostId, parents);
    }
    for (const [host, parents] of newParents) {
      const session = active.get(host)!;
      void (async () => {
        // The RPC fans out per parent. Bound concurrency, but don't silently truncate large hosts.
        for (let i = 0; i < parents.length && active.get(host) === session; i += 32) {
          const batch = parents.slice(i, i + 32);
          const failed = new Set(batch.filter(ref => {
            const entry = latestStatus.current.get(ref.key);
            return entry && (entry.activeTurn || entry.bucket !== "done");
          }).map(ref => ref.id));
          try {
            await subagents.load(host, async () => {
              let lists: ProviderLists;
              if (session.local) {
                const res = await invoke({ hostId: host, parentAgentIds: batch.map(ref => ref.id) });
                if (!res.done) throw new Error("Provider list unavailable");
                lists = res.subagents;
              } else {
                const entries = await Promise.all(batch.map(async ref => {
                  const lister = subagentLister(ref);
                  if (!lister) return null;
                  const { subagents } = await lister.list();
                  return Array.isArray(subagents) ? [ref.id, subagents] as const : null;
                }));
                lists = Object.fromEntries(entries.filter(e => e !== null));
              }
              return active.get(host) === session ? lists : {};
            }, failed);
          } catch {
            // Allow a later discovery pass to retry. Live events still work without list support.
            for (const ref of batch) session.ids.delete(ref.id);
          }
        }
      })();
    }
  }, [ownHost, subagents, refs, invoke]);
}

/** One agent's sub-agents, re-rendering the caller only when they change. */
export function useAgentSubagents(subagents: ProviderSubagents, ref: AgentRef | null): ReadonlyMap<string, ProviderSubagent> | undefined {
  const get = () => (ref ? subagents.forAgent(ref) : undefined);
  return useSyncExternalStore(subagents.subscribe, get, get);
}

interface SubagentLister {
  list(): Promise<{ readonly subagents: readonly ProviderSubagent[] }>;
}

/** Older Paseo clients only expose live updates for remote hosts. */
function subagentLister(ref: AgentRef): SubagentLister | null {
  const handle = getPaseoClient(ref.hostId).agents.ref(ref.id) as unknown as { providerSubagents?: Partial<SubagentLister> };
  const api = handle.providerSubagents;
  return api && typeof api.list === "function" ? (api as SubagentLister) : null;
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
