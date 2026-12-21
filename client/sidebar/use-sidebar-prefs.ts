import { useCallback, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import {
  DEFAULT_SIDEBAR_SETTINGS,
  patchSidebarSetting,
  sidebarSettings,
  type SidebarSettings,
} from "../../shared/sidebar-settings";
import {
  EMPTY_COLLAPSE_STATE,
  SidebarCollapseStateSchema,
  getSidebarState,
  isNodeExplicitlyOpen,
  isProjectExplicitlyOpen,
  patchSidebarState,
  reorderProjectPins as reorderProjectPinsIn,
  setNodeOpenState,
  setNodesOpenState,
  toggleNodeOpenState,
  toggleProjectCollapsed,
  toggleProjectPin as toggleProjectPinIn,
  type SidebarCollapseState,
  type SidebarStatePatch,
  isGroupOpen as isGroupOpenIn,
  toggleGroupOpen,
  toggleLevelPin as toggleLevelPinIn,
  setTopPins,
  reorderTopPins as reorderTopPinsIn,
  setActivityFreezes as setActivityFreezesIn,
} from "../../shared/sidebar-state";
import type { ActivityFreezeMap } from "../../shared/activity-freeze";
import { extText } from "./ext-strings";
import { markToggle } from "../tree/reveal";

const STATE_KEY = ["tree-sidebar-custom", "sidebarState", 1] as const;

export function useSidebarSettingsValues(): {
  settings: SidebarSettings;
  saving: boolean;
  ready: boolean;
  patch: <K extends keyof SidebarSettings>(key: K, value: SidebarSettings[K]) => Promise<boolean>;
  reset: () => Promise<boolean>;
} {
  const state = useSettings(sidebarSettings);
  const toast = useToast();
  const { t } = useTranslation(extText);

  const settings = state.status === "ready" ? state.values : DEFAULT_SIDEBAR_SETTINGS;
  const revision = state.status === "ready" ? state.revision : null;

  const patch = useCallback(
    async <K extends keyof SidebarSettings>(key: K, value: SidebarSettings[K]): Promise<boolean> => {
      if (revision === null) return false;
      const next = patchSidebarSetting(settings, key, value);
      const ok = await state.save(next, revision);
      if (!ok) toast.error(t("saveFailed"));
      return ok;
    },
    [revision, settings, state, toast, t],
  );

  const reset = useCallback(async (): Promise<boolean> => {
    const ok = await state.reset();
    if (ok) toast.show(t("resetSuccess"), { variant: "success" });
    else toast.error(t("saveFailed"));
    return ok;
  }, [state, toast, t]);

  return {
    settings,
    saving: state.saving,
    ready: state.status === "ready",
    patch,
    reset,
  };
}

export interface SidebarCollapseController {
  readonly ready: boolean;
  readonly state: SidebarCollapseState;
  isProjectOpen(projectStableKey: string): boolean;
  isNodeOpen(nodeKey: string, hasChildren: boolean): boolean;
  toggleProject(projectStableKey: string): void;
  toggleProjectPin(projectStableKey: string): void;
  /** Reorders visible project pins only; filtered or hidden pins keep their saved slots. */
  reorderProjectPins(projectStableKeys: readonly string[]): void;
  toggleNode(nodeKey: string, hasChildren: boolean): void;
  setNodeOpen(nodeKey: string, open: boolean): void;
  setNodesOpen(nodeKeys: readonly string[], open: boolean): void;
  isGroupOpen(key: string): boolean;
  toggleGroup(key: string): void;
  toggleLevelPin(nodeKey: string): void;
  /** Pins agents (by ref key) to the pinned section, or unpins them. */
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
  /** Reorders visible top-pinned chats (in display order); unloaded pins keep their saved slots. */
  reorderTopPins(agentKeys: readonly string[]): void;
  /** Persists pre-clear activity timestamps (workaround for getpaseo/paseo#11648). */
  setActivityFreezes(freezes: ActivityFreezeMap): void;
}

export function useSidebarCollapse(defaultCollapseSubagents: boolean): SidebarCollapseController {
  const get = useRpc(getSidebarState);
  const patchState = useRpc(patchSidebarState);
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation(extText);
  const pendingRef = useRef(0);

  const query = useQuery({
    queryKey: STATE_KEY,
    queryFn: (): Promise<SidebarCollapseState> => get({}),
    staleTime: 30_000,
    retry: 2,
  });

  const ready = query.data !== undefined;
  const current = query.data ?? EMPTY_COLLAPSE_STATE;

  const commit = useCallback(
    (
      makePatch: (prev: SidebarCollapseState) => SidebarStatePatch,
      applyLocal: (prev: SidebarCollapseState) => SidebarCollapseState,
    ) => {
      const previous = queryClient.getQueryData<SidebarCollapseState>(STATE_KEY);
      const base = previous ?? EMPTY_COLLAPSE_STATE;
      const patch = makePatch(base);
      const seq = ++pendingRef.current;
      if (previous !== undefined) {
        queryClient.setQueryData<SidebarCollapseState>(STATE_KEY, applyLocal(previous));
      }
      patchState(patch).then(
        (serverState) => {
          if (seq === pendingRef.current && SidebarCollapseStateSchema.safeParse(serverState).success) {
            queryClient.setQueryData<SidebarCollapseState>(STATE_KEY, serverState);
          }
        },
        () => {
          if (previous !== undefined && seq === pendingRef.current) {
            queryClient.setQueryData(STATE_KEY, previous);
          }
          void queryClient.invalidateQueries?.({ queryKey: STATE_KEY });
          toast.error(t("stateSaveFailed"));
        },
      );
    },
    [queryClient, patchState, toast, t],
  );

  const isProjectOpen = useCallback(
    (projectStableKey: string) => isProjectExplicitlyOpen(projectStableKey, current),
    [current],
  );

  const isNodeOpen = useCallback(
    (nodeKey: string, hasChildren: boolean) =>
      isNodeExplicitlyOpen(nodeKey, hasChildren, current, defaultCollapseSubagents),
    [current, defaultCollapseSubagents],
  );

  const toggleProject = useCallback(
    (projectStableKey: string) => {
      markToggle();
      commit(
        (prev) => ({
          op: "setProjectCollapsed",
          projectStableKey,
          collapsed: isProjectExplicitlyOpen(projectStableKey, prev),
        }),
        (prev) => toggleProjectCollapsed(prev, projectStableKey),
      );
    },
    [commit],
  );

  const toggleNode = useCallback(
    (nodeKey: string, hasChildren: boolean) => {
      markToggle();
      commit(
        (prev) => ({
          op: "setNodeOpen",
          nodeKey,
          open: !isNodeExplicitlyOpen(nodeKey, hasChildren, prev, defaultCollapseSubagents),
          defaultCollapseSubagents,
        }),
        (prev) => toggleNodeOpenState(prev, nodeKey, hasChildren, defaultCollapseSubagents),
      );
    },
    [commit, defaultCollapseSubagents],
  );

  const setNodeOpen = useCallback(
    (nodeKey: string, open: boolean) => {
      markToggle();
      commit(
        () => ({ op: "setNodeOpen", nodeKey, open, defaultCollapseSubagents }),
        (prev) => setNodeOpenState(prev, nodeKey, open, defaultCollapseSubagents),
      );
    },
    [commit, defaultCollapseSubagents],
  );

  const setNodesOpen = useCallback(
    (nodeKeys: readonly string[], open: boolean) => {
      if (nodeKeys.length === 0) return;
      markToggle();
      commit(
        () => ({ op: "setNodesOpen", nodeKeys: [...nodeKeys], open, defaultCollapseSubagents }),
        (prev) => setNodesOpenState(prev, nodeKeys, open, defaultCollapseSubagents),
      );
    },
    [commit, defaultCollapseSubagents],
  );

  const isGroupOpen = useCallback((key: string) => isGroupOpenIn(key, current), [current]);
  const toggleGroup = useCallback((key: string) => {
    markToggle();
    commit(
      (prev) => ({ op: "setGroupOpen", key, open: !isGroupOpenIn(key, prev) }),
      (prev) => toggleGroupOpen(prev, key),
    );
  }, [commit]);
  const toggleProjectPin = useCallback(
    (projectStableKey: string) =>
      commit(
        (prev) => ({
          op: "setProjectPin",
          projectStableKey,
          pinned: !(prev.projectPins ?? []).includes(projectStableKey),
        }),
        (prev) => toggleProjectPinIn(prev, projectStableKey),
      ),
    [commit],
  );
  const reorderProjectPins = useCallback(
    (keys: readonly string[]) => {
      if (queryClient.getQueryData<SidebarCollapseState>(STATE_KEY) === undefined) return;
      commit(
        () => ({ op: "reorderProjectPins", visibleOrder: [...keys] }),
        (prev) => reorderProjectPinsIn(prev, keys),
      );
    },
    [commit, queryClient],
  );
  const toggleLevelPin = useCallback(
    (nodeKey: string) =>
      commit(
        (prev) => ({
          op: "setLevelPin",
          nodeKey,
          pinned: !(prev.levelPins ?? []).includes(nodeKey),
        }),
        (prev) => toggleLevelPinIn(prev, nodeKey),
      ),
    [commit],
  );
  const setTopPinned = useCallback(
    (agentKeys: readonly string[], pinned: boolean) =>
      commit(
        () => ({ op: "setTopPins", agentKeys: [...agentKeys], pinned }),
        (prev) => setTopPins(prev, agentKeys, pinned),
      ),
    [commit],
  );
  const reorderTopPins = useCallback(
    (agentKeys: readonly string[]) => {
      if (queryClient.getQueryData<SidebarCollapseState>(STATE_KEY) === undefined) return;
      commit(
        () => ({ op: "reorderTopPins", visibleDisplayOrder: [...agentKeys] }),
        (prev) => reorderTopPinsIn(prev, agentKeys),
      );
    },
    [commit, queryClient],
  );
  const setActivityFreezes = useCallback(
    (freezes: ActivityFreezeMap) => {
      // Never write freezes before sidebar state has loaded, or EMPTY_COLLAPSE_STATE could replace saved state.
      const previous = queryClient.getQueryData<SidebarCollapseState>(STATE_KEY);
      if (previous === undefined) return;
      const next = setActivityFreezesIn(previous, freezes);
      queryClient.setQueryData<SidebarCollapseState>(STATE_KEY, next);
      patchState({ op: "setActivityFreezes", activityFreezes: { ...freezes } }).catch(() => {});
    },
    [queryClient, patchState],
  );

  return useMemo(
    () => ({ ready, state: current, isProjectOpen, isNodeOpen, toggleProject, toggleProjectPin, reorderProjectPins, toggleNode, setNodeOpen, setNodesOpen, isGroupOpen, toggleGroup, toggleLevelPin, setTopPinned, reorderTopPins, setActivityFreezes }),
    [ready, current, isProjectOpen, isNodeOpen, toggleProject, toggleProjectPin, reorderProjectPins, toggleNode, setNodeOpen, setNodesOpen, isGroupOpen, toggleGroup, toggleLevelPin, setTopPinned, reorderTopPins, setActivityFreezes],
  );
}
