import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { getPaseoClient, type PluginHostSummary, type WorkspaceRef } from "@getpaseo/plugin/client";
import { sameWorkspaceDetails, workspaceDetails, type WorkspaceDetails } from "../../shared/row-display";
import { EMPTY_KEYED_STORE, type KeyedStore } from "../keyed-store";

type Entry = Awaited<ReturnType<ReturnType<typeof getPaseoClient>["workspaces"]["list"]>>["entries"][number];
type DetailsStore = KeyedStore<WorkspaceDetails>;
const DetailsContext = createContext<ReadonlyMap<string, DetailsStore>>(new Map());

/** A host-scoped store: status updates leave all unrelated rows' snapshots unchanged. */
function createStore() {
  let values = new Map<string, WorkspaceDetails>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const store: DetailsStore = {
    get: (id) => values.get(id),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return {
    store,
    replace(entries: readonly Entry[]) {
      const previous = values;
      values = new Map(entries.map((entry) => {
        const next = workspaceDetails(entry);
        const old = previous.get(entry.id);
        return [entry.id, old && sameWorkspaceDetails(old, next) ? old : next];
      }));
      notify();
    },
    upsert(entry: Entry) {
      const next = workspaceDetails(entry);
      const old = values.get(entry.id);
      if (old && sameWorkspaceDetails(old, next)) return;
      values.set(entry.id, next);
      notify();
    },
    remove(id: string) {
      if (values.delete(id)) notify();
    },
  };
}

type HostStore = ReturnType<typeof createStore>;

/** One directory observation per online host, never one request per row. */
function HostDetails({ hostId, target }: { hostId: string; target: HostStore }) {
  useEffect(() => {
    let stopped = false;
    let dispose: (() => void) | undefined;
    let generation = 0;
    async function start() {
      const { workspaces } = getPaseoClient(hostId);
      // Workspace IDs make a stable cursor order; activity or status changes must not move a
      // workspace across a page boundary. `name` falls back to ID as the server's tie-breaker.
      const query = { sort: [{ key: "name", direction: "asc" }] } as const;
      const options = { sort: [...query.sort], page: { limit: 200 } };
      const result = await workspaces.list({ ...options, subscribe: {} });
      const subscription = result.subscription;
      const release = () => { void subscription.release().catch(() => {}); };
      if (stopped) { release(); return; }
      dispose = release;
      let touched = new Set<string>();
      const unsubscribe = subscription.subscribe({
        snapshot({ entries, pageInfo }) {
          const begun = ++generation;
          touched = new Set();
          target.replace(entries);
          if (!pageInfo.nextCursor) return;
          // Never overwrite a live upsert/removal with a page requested before that update.
          void (async () => {
            let cursor: string | null = pageInfo.nextCursor;
            while (cursor && !stopped && begun === generation) {
              const page = await workspaces.list({ ...options, page: { ...options.page, cursor } });
              if (stopped || begun !== generation) return;
              for (const entry of page.entries) if (!touched.has(entry.id)) target.upsert(entry);
              if (page.pageInfo.nextCursor === cursor) return;
              cursor = page.pageInfo.nextCursor;
            }
          })().catch(() => {});
        },
        update(message) {
          if (message.type !== "workspace_update") return;
          const update = message.payload;
          if (update.kind === "upsert") {
            touched.add(update.workspace.id);
            target.upsert(update.workspace);
          } else {
            touched.add(update.id);
            target.remove(update.id);
          }
        },
      });
      dispose = () => { unsubscribe(); release(); };
    }
    void start().catch(() => {}); // Older or disconnected hosts can still show the other row fields.
    return () => {
      stopped = true;
      dispose?.();
    };
  }, [hostId, target]);
  return null;
}

export function WorkspaceDetailsProvider({ hosts, enabled, children }: {
  hosts: readonly PluginHostSummary[];
  enabled: boolean;
  children: ReactNode;
}) {
  const [stores] = useState(() => new Map<string, HostStore>());
  const active = useMemo(() => {
    const result = new Map<string, DetailsStore>();
    for (const host of hosts) {
      if (!enabled || host.status !== "online") continue;
      let entry = stores.get(host.serverId);
      if (!entry) { entry = createStore(); stores.set(host.serverId, entry); }
      result.set(host.serverId, entry.store);
    }
    return result;
  }, [enabled, hosts, stores]);
  return (
    <DetailsContext.Provider value={active}>
      {[...active.keys()].map((id) => <HostDetails key={id} hostId={id} target={stores.get(id)!} />)}
      {children}
    </DetailsContext.Provider>
  );
}

export function useWorkspaceDetails(reference: WorkspaceRef | null): WorkspaceDetails | undefined {
  const hosts = useContext(DetailsContext);
  const store = (reference && hosts.get(reference.hostId)) || EMPTY_KEYED_STORE;
  const read = () => reference ? store.get(reference.id) : undefined;
  return useSyncExternalStore(store.subscribe, read, read);
}
