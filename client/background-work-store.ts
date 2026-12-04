import { useSyncExternalStore } from "react";
import type { BackgroundWorkItem } from "../shared/running-items";

export interface RememberedBackgroundWork {
  readonly item: BackgroundWorkItem;
  readonly live: boolean;
  readonly finishedAt: number | null;
}

export interface SelectedAgentBackgroundWork {
  readonly itemId: string;
  readonly snapshot: BackgroundWorkItem;
  readonly seq: number;
}

const MAX_AGENTS = 128;
const MAX_ITEMS_PER_AGENT = 20;

export function agentBackgroundKey(hostId: string, agentId: string): string {
  return JSON.stringify([hostId, agentId]);
}

function tabLookupKey(hostId: string, tabId: string): string {
  return `${hostId}\u0000${tabId}`;
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function sameItemMetadata(a: BackgroundWorkItem, b: BackgroundWorkItem): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.description === b.description &&
    a.command === b.command &&
    a.startedAt === b.startedAt &&
    a.canStop === b.canStop &&
    a.stopToken === b.stopToken
  );
}

export interface BackgroundWorkStore {
  subscribe(listener: () => void): () => void;
  selectItem(hostId: string, agentId: string, item: BackgroundWorkItem, tabId?: string | null): number;
  bindTabItem(hostId: string, tabId: string, agentId: string, itemId: string): void;
  getSelectedForAgent(hostId: string, agentId: string): SelectedAgentBackgroundWork | undefined;
  resolveFocusedItemId(hostId: string, agentId: string, tabId?: string | null): string | null;
  rememberLiveItems(hostId: string, agentId: string, liveItems: readonly BackgroundWorkItem[], now?: number): void;
  seedSnapshot(hostId: string, agentId: string, snapshot: BackgroundWorkItem): void;
  dismissFinishedItem(hostId: string, agentId: string, itemId: string): void;
  getHistory(hostId: string, agentId: string): readonly RememberedBackgroundWork[];
}

const EMPTY_HISTORY: readonly RememberedBackgroundWork[] = [];

export function createBackgroundWorkStore(): BackgroundWorkStore {
  const listeners = new Set<() => void>();
  const selectedByAgent = new Map<string, SelectedAgentBackgroundWork>();
  const selectedByTab = new Map<string, string>();
  const historyByAgent = new Map<string, Map<string, RememberedBackgroundWork>>();
  const snapshotCache = new Map<string, readonly RememberedBackgroundWork[]>();
  let nextSeq = 1;

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const rebuildAgentSnapshot = (key: string, items: Map<string, RememberedBackgroundWork>) => {
    const list = [...items.values()].sort((a, b) => a.item.startedAt.localeCompare(b.item.startedAt));
    snapshotCache.set(key, list);
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    selectItem(hostId, agentId, item, tabId) {
      const key = agentBackgroundKey(hostId, agentId);
      const seq = nextSeq++;
      setBounded(selectedByAgent, key, { itemId: item.id, snapshot: item, seq }, MAX_AGENTS);
      if (tabId) {
        setBounded(selectedByTab, tabLookupKey(hostId, tabId), item.id, MAX_AGENTS * 2);
      }
      let items = historyByAgent.get(key);
      if (!items) {
        items = new Map();
        setBounded(historyByAgent, key, items, MAX_AGENTS);
      }
      const existing = items.get(item.id);
      if (!existing || !sameItemMetadata(existing.item, item)) {
        setBounded(
          items,
          item.id,
          { item, live: existing?.live ?? true, finishedAt: existing?.finishedAt ?? null },
          MAX_ITEMS_PER_AGENT,
        );
        rebuildAgentSnapshot(key, items);
      }
      notify();
      return seq;
    },

    bindTabItem(hostId, tabId, agentId, itemId) {
      if (!tabId || !itemId) return;
      const tKey = tabLookupKey(hostId, tabId);
      const prevTab = selectedByTab.get(tKey);
      const aKey = agentBackgroundKey(hostId, agentId);
      const prevAgent = selectedByAgent.get(aKey);
      let changed = false;
      if (prevTab !== itemId) {
        setBounded(selectedByTab, tKey, itemId, MAX_AGENTS * 2);
        changed = true;
      }
      if (prevAgent && prevAgent.itemId !== itemId) {
        const remembered = historyByAgent.get(aKey)?.get(itemId)?.item;
        if (remembered) {
          setBounded(selectedByAgent, aKey, { itemId, snapshot: remembered, seq: prevAgent.seq }, MAX_AGENTS);
          changed = true;
        }
      }
      if (changed) notify();
    },

    getSelectedForAgent(hostId, agentId) {
      return selectedByAgent.get(agentBackgroundKey(hostId, agentId));
    },

    resolveFocusedItemId(hostId, agentId, tabId) {
      if (tabId) {
        const byTab = selectedByTab.get(tabLookupKey(hostId, tabId));
        if (byTab) return byTab;
      }
      return selectedByAgent.get(agentBackgroundKey(hostId, agentId))?.itemId ?? null;
    },

    rememberLiveItems(hostId, agentId, liveItems, now = Date.now()) {
      const key = agentBackgroundKey(hostId, agentId);
      let items = historyByAgent.get(key);
      if (!items && liveItems.length === 0) return;
      if (!items) {
        items = new Map();
        setBounded(historyByAgent, key, items, MAX_AGENTS);
      }
      const liveIds = new Set(liveItems.map((item) => item.id));
      let changed = false;

      for (const item of liveItems) {
        const prev = items.get(item.id);
        if (!prev || !prev.live || prev.finishedAt !== null || !sameItemMetadata(prev.item, item)) {
          setBounded(items, item.id, { item, live: true, finishedAt: null }, MAX_ITEMS_PER_AGENT);
          changed = true;
        }
      }
      for (const [id, entry] of items) {
        if (!liveIds.has(id) && entry.live) {
          items.set(id, { ...entry, live: false, finishedAt: entry.finishedAt ?? now });
          changed = true;
        }
      }
      if (changed) {
        rebuildAgentSnapshot(key, items);
        notify();
      }
    },

    seedSnapshot(hostId, agentId, snapshot) {
      const key = agentBackgroundKey(hostId, agentId);
      let items = historyByAgent.get(key);
      if (!items) {
        items = new Map();
        setBounded(historyByAgent, key, items, MAX_AGENTS);
      }
      if (items.has(snapshot.id)) return;
      // Strip transient stop capabilities when restoring a persisted snapshot until live inventory confirms it.
      const cleanSnapshot: BackgroundWorkItem = {
        id: snapshot.id,
        kind: snapshot.kind,
        description: snapshot.description,
        startedAt: snapshot.startedAt,
        ...(snapshot.command ? { command: snapshot.command } : {}),
      };
      setBounded(items, snapshot.id, { item: cleanSnapshot, live: false, finishedAt: null }, MAX_ITEMS_PER_AGENT);
      rebuildAgentSnapshot(key, items);
      notify();
    },

    dismissFinishedItem(hostId, agentId, itemId) {
      const key = agentBackgroundKey(hostId, agentId);
      const items = historyByAgent.get(key);
      const target = items?.get(itemId);
      if (!items || !target || target.live) return;
      items.delete(itemId);
      if (items.size === 0) {
        historyByAgent.delete(key);
        snapshotCache.delete(key);
      } else {
        rebuildAgentSnapshot(key, items);
      }
      if (selectedByAgent.get(key)?.itemId === itemId) {
        selectedByAgent.delete(key);
      }
      const tabPrefix = `${hostId}\u0000`;
      for (const [tKey, boundId] of selectedByTab) {
        if (tKey.startsWith(tabPrefix) && boundId === itemId) {
          selectedByTab.delete(tKey);
        }
      }
      notify();
    },

    getHistory(hostId, agentId) {
      return snapshotCache.get(agentBackgroundKey(hostId, agentId)) ?? EMPTY_HISTORY;
    },
  };
}

export const backgroundWorkStore = createBackgroundWorkStore();

export function useAgentBackgroundHistory(hostId: string, agentId: string): readonly RememberedBackgroundWork[] {
  return useSyncExternalStore(
    backgroundWorkStore.subscribe,
    () => backgroundWorkStore.getHistory(hostId, agentId),
    () => backgroundWorkStore.getHistory(hostId, agentId),
  );
}

export function useSelectedAgentBackgroundWork(hostId: string, agentId: string): SelectedAgentBackgroundWork | undefined {
  return useSyncExternalStore(
    backgroundWorkStore.subscribe,
    () => backgroundWorkStore.getSelectedForAgent(hostId, agentId),
    () => backgroundWorkStore.getSelectedForAgent(hostId, agentId),
  );
}

export interface PersistedBackgroundWorkTabState {
  readonly itemId: string;
  readonly snapshot?: BackgroundWorkItem;
}

export function parsePersistedBackgroundWorkTabState(raw: unknown): PersistedBackgroundWorkTabState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.itemId !== "string" || !obj.itemId.trim()) return null;
  const snap = obj.snapshot;
  if (!snap || typeof snap !== "object") return { itemId: obj.itemId };
  const s = snap as Record<string, unknown>;
  if (typeof s.id !== "string" || !s.id || typeof s.kind !== "string" || typeof s.startedAt !== "string") {
    return { itemId: obj.itemId };
  }
  return {
    itemId: obj.itemId,
    snapshot: {
      id: s.id,
      kind: s.kind,
      description: typeof s.description === "string" ? s.description : null,
      startedAt: s.startedAt,
      ...(typeof s.command === "string" && s.command ? { command: s.command } : {}),
    },
  };
}
