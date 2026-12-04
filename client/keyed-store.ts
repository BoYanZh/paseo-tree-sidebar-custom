import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * A map that rows read one key of. The sidebar hands it a new map on every status change; rows
 * subscribe to their own key, so a change re-renders the rows whose value changed instead of every
 * row through the shared context. Pair with `shareUnchanged` so unchanged values keep their object.
 */
export interface KeyedStore<V> {
  get(key: string): V | undefined;
  subscribe(listener: () => void): () => void;
}

const NOOP_UNSUBSCRIBE = () => {};

/** A store that never holds any key, for scopes that suppress a keyed state (such as pinned rows). */
export const EMPTY_KEYED_STORE: KeyedStore<never> = {
  get: () => undefined,
  subscribe: () => NOOP_UNSUBSCRIBE,
};

export function useKeyedStore<V>(map: ReadonlyMap<string, V>): KeyedStore<V> {
  const ref = useRef<{ map: ReadonlyMap<string, V>; listeners: Set<() => void>; store: KeyedStore<V> } | null>(null);
  if (ref.current === null) {
    const state = {
      map,
      listeners: new Set<() => void>(),
      store: null as unknown as KeyedStore<V>,
    };
    state.store = {
      get: (key) => state.map.get(key),
      subscribe: (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
    };
    ref.current = state;
  }
  const state = ref.current;
  // Rows rendered in this pass read the new map; the rest hear about it after commit.
  state.map = map;
  useEffect(() => {
    for (const listener of [...state.listeners]) listener();
  }, [map, state]);
  return state.store;
}

export function useKeyed<V>(store: KeyedStore<V>, key: string): V | undefined {
  const get = () => store.get(key);
  return useSyncExternalStore(store.subscribe, get, get);
}
