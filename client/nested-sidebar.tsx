import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PanResponder, ScrollView, Text, View, type ViewStyle } from "react-native";
import {
  useAgents,
  useHosts,
  useProjects,
  useTranslation,
  useWorkspaces,
  type AgentRef,
  type PluginSidebarViewProps,
  type ProjectRef,
} from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginProjectSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { checkoutKey, worktreeKey } from "../shared/project-rpc";
import { resolveHostAppearance, updateHostAppearanceMap, type ResolvedHostAppearance } from "../shared/host-appearance";
import {
  filterBlocksByHost,
  hostsFromKeys,
  isAgentKeptByHostFilter,
  isWorkspaceKeptByHostFilter,
  resolveHostFilter,
} from "../shared/host-filter";
import { DEFAULT_PROJECT_SESSION_RANK, orderHostSessionRoots, orderProjectBlocks, orderSessionRoots, pickHostNewWorkspaceProject, projectRankTime, projectSessionRanks, reconcileProjectRanks, sectionSessionRootsByStatus, sessionTreeParents, type ProjectRankSnapshot } from "../shared/host-sessions";
import {
  branchesBelow,
  buildTree,
  checkoutLanes,
  extractTopPinnedNodes,
  hoistLevelPins,
  worktreeProjectAliases,
  type Lane,
  type ProjectRoot,
  type ProjectTree,
  type TreeNode,
} from "../shared/tree";
import { computeGeometry, isHostSectionExpanded, toggleHostSection } from "../shared/sidebar-settings";
import { computeActivePath, latestActivityDay, parseTimestampMs, projectSessionRows, sortSessionTreeByActivity, sortTreeNodesByMode, visibleChildrenForNode } from "../shared/sidebar-logic";
import { effectiveChatActivityAt } from "../shared/activity-freeze";
import { resolveActiveSessionTarget } from "../shared/active-session-freeze";
import {
  PROJECT_INDICATOR_SEP,
  computeDescendantSummaries,
  computeProjectIndex,
  computeProjectSummaries,
  sameBranchList,
  sameDescendantSummary,
  sameLane,
  sameTerminalBucket,
  shareUnchanged,
  type AgentStatusEntry,
  type NodeDescendantSummary,
} from "../shared/sidebar-perf";
import { archiveScope } from "../shared/archive-scope";
import { palette, worktreeBadge } from "./look";
import { agentBucket, isAgentTurnActive } from "./marks";
import { useMarkRead } from "./mark-read";
import type { Bucket } from "./look";
import { GeneralPlaceholder, useChatDir } from "./chat";
import { useRetitleAvailable } from "./retitle";
import { HiddenProjects } from "./hide-project";
import { HostAppearanceModal } from "./host-appearance-modal";
import { ReorderBar, useProjectOrder } from "./project-order";
import {
  applyOrder,
  dropIndex,
  move,
  moveKnownHost,
  nodesFor,
  orderTree,
  orderedHostIds,
  placeAt,
  projectOrderKey,
  rootsGroup,
  sectionByHost,
  staleNodeOrderGroups,
  upgradeOrder,
  type BlockLayout,
} from "../shared/project-order";
import { usePendingPermissions } from "./pending-permissions";
import { useProviderSubagents, useSyncProviderLists } from "./running-items";
import { runningProviderCounts } from "../shared/running-items";
import { useKeyedStore } from "./keyed-store";
import {
  parseFocusedRunningTab,
  useFocusedRunningTabKey,
  useOptionalOpenPanel,
  useOptionalWorkspaceLayout,
  type OpenPluginPanel,
  type WorkspaceLayoutGetter,
} from "./workspace-layout";
import { ContextMenuHost, type ContextMenuItem, type ContextMenuState } from "./sidebar/context-menu";
import {
  BatchActionBar,
  BatchArchiveModal,
  BatchBroadcastModal,
  useBatchController,
  type SelectedRowDescriptor,
} from "./sidebar/batch-actions";
import { extText } from "./sidebar/ext-strings";
import { PinnedSection } from "./sidebar/pinned-section";
import { useSidebarIndex } from "./sidebar/use-sidebar-index";
import { useActivityFreeze } from "./sidebar/use-activity-freeze";
import { useActiveSessionPositionFreeze } from "./sidebar/use-active-session-freeze";
import { useSidebarCollapse, useSidebarSettingsValues } from "./sidebar/use-sidebar-prefs";
import { WorkspaceDisplayMenu } from "./sidebar/row-display-menu";
import { rowDisplayText } from "./sidebar/row-display-strings";
import { WorkspaceDetailsProvider } from "./sidebar/use-workspace-details";
import { needsWorkspaceDetails } from "../shared/row-display";
import {
  EMPTY_SELECTION,
  applyRowSelectionClick,
  flattenVisibleRowKeys,
  pruneSelection,
  toggleRowSelection,
  type SelectionModifiers,
  type SelectionState,
} from "../shared/sidebar-selection";
import { useOwnHost } from "./own-host";
import { TerminalIndexWatcher, type TerminalIndex, type WorkspaceTerminals } from "./terminal-index";
import { useWorktrees } from "./worktrees";
import {
  displayedOrder,
  filterDelegatedProjectBlocks,
  filterEmptyProjectBlocks,
  occupiedWorkspaces,
  hiddenKeySet,
  keepHiddenSlots,
  isHiddenProject,
  replaceProjectOrderSlots,
  unsavedLast,
  visibleProjectBlocks,
} from "./sidebar-visibility";
import {
  ROOT,
  FLASH_MS,
  NEVER,
  DAY_MS,
  EMPTY_LAST_TRAIL,
  PROJECTS,
  TOP_PINS,
  projectsGroup,
  isProjectsGroup,
  type DragTarget,
  type Drag,
  type DropMark,
  type DragState,
  DragStateContext,
  type BranchBelow,
  type Ctx,
} from "./tree/context";
import { Node } from "./tree/node";
import { HostHeader, ProjectList } from "./tree/project";

/** Group keys → member keys, plus a key → ref lookup. */
function index<Ref extends { key: string }>(
  groups: readonly { key: string; items: readonly Ref[] }[],
) {
  const owner = new Map<string, string | null>();
  const refs = new Map<string, Ref>();
  for (const group of groups) {
    for (const ref of group.items) {
      owner.set(ref.key, group.key === ROOT ? null : group.key);
      refs.set(ref.key, ref);
    }
  }
  return { owner, refs };
}

const visibleWorkspace = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;

// "closed" only means the agent's process is down (after a daemon restart, for instance); the
// session is still there and Paseo's own sidebar keeps it. Archived agents never reach here.
const foregroundAgent = (a: PluginAgentSnapshot) => !a.background;

export function NestedSidebar(
  view: PluginSidebarViewProps & { workspaceLayout?: WorkspaceLayoutGetter; openPanel?: OpenPluginPanel },
) {
  const workspaceLayout = useOptionalWorkspaceLayout(view.workspaceLayout);
  const openPanel = useOptionalOpenPanel(view.openPanel);
  // The free chat folder is a project like the others, drawn as "General" (see `isChatProject`).
  const { settings, saving: savingSettings, ready: settingsReady, patch } = useSidebarSettingsValues();
  const collapse = useSidebarCollapse(settings.defaultCollapseSubagents);
  const levelPinnedHosts = useMemo(() => hostsFromKeys(collapse.state.levelPins), [collapse.state.levelPins]);
  const topPinnedHosts = useMemo(() => hostsFromKeys(collapse.state.topPins), [collapse.state.topPins]);
  const hosts = useHosts();
  const knownHostIds = useMemo(() => orderedHostIds(hosts.map((host) => host.serverId), settings.hostOrder), [hosts, settings.hostOrder]);
  const hostFilter = useMemo(() => resolveHostFilter(settings.hostFilters, knownHostIds), [settings.hostFilters, knownHostIds]);
  const includesHost = useCallback((id: string) => hostFilter.size === 0 || hostFilter.has(id), [hostFilter]);
  const hostIds = useMemo(() => knownHostIds.filter(includesHost), [knownHostIds, includesHost]);
  const multiHost = hostIds.length > 1;
  const hostSections = settings.grouping === "host";
  const projectSections = settings.grouping === "project";
  const [reorderingHosts, setReorderingHosts] = useState(false);
  const [editingHostAppearance, setEditingHostAppearance] = useState<string | null>(null);
  const updateHostAppearance = useCallback((hostId: string, next: Partial<ResolvedHostAppearance>) => {
    void patch("hostAppearance", updateHostAppearanceMap(settings.hostAppearance, hostId, next));
  }, [patch, settings.hostAppearance]);
  useEffect(() => {
    if (!multiHost && reorderingHosts) setReorderingHosts(false);
  }, [multiHost, reorderingHosts]);
  const moveHost = useCallback((hostId: string, direction: -1 | 1) => {
    const moved = moveKnownHost(hostIds, settings.hostOrder, hostId, direction);
    const filteredOut = new Set(knownHostIds.filter((id) => !includesHost(id)));
    void patch("hostOrder", keepHiddenSlots(moved, knownHostIds, filteredOut));
  }, [hostIds, knownHostIds, includesHost, patch, settings.hostOrder]);
  const { grouping, collapsedHostIds } = settings;
  const isHostExpanded = useCallback(
    (hostId: string) => isHostSectionExpanded(grouping, collapsedHostIds, hostId),
    [grouping, collapsedHostIds],
  );
  // Subscribe to included hosts, plus filtered-out hosts only when they have a relevant pin.
  const isHostVisible = useCallback(
    (hostId: string) =>
      (isHostExpanded(hostId) &&
        (includesHost(hostId) || (!projectSections && levelPinnedHosts.has(hostId)))) ||
      (settings.showPinnedSection && topPinnedHosts.has(hostId)),
    [isHostExpanded, includesHost, levelPinnedHosts, projectSections, settings.showPinnedSection, topPinnedHosts],
  );
  const toggleHost = useCallback((hostId: string) => {
    void patch("collapsedHostIds", toggleHostSection(settings, hostId));
  }, [patch, settings]);
  const chatDir = useChatDir(settings.showGeneral);
  const pendingPermissions = usePendingPermissions();
  const hasPendingPermission = useCallback(
    (ref: AgentRef) => pendingPermissions.get(ref.hostId)?.has(ref.id) ?? false,
    [pendingPermissions],
  );
  const inTree = useCallback((w: PluginWorkspaceSnapshot) => visibleWorkspace(w) && isHostVisible(w.ref.hostId), [isHostVisible]);
  const visibleAgent = useCallback((a: PluginAgentSnapshot) => foregroundAgent(a) && isHostVisible(a.ref.hostId), [isHostVisible]);
  const visibleProject = useCallback((project: PluginProjectSnapshot) => isHostVisible(project.ref.hostId), [isHostVisible]);
  // Ordered lists, then the same entities grouped by each relation the tree needs.
  const workspaceOrder = useWorkspaces({ where: inTree, orderBy: ["createdAt", "desc"] });
  const agentOrder = useAgents({ where: visibleAgent, orderBy: ["createdAt", "asc"] });
  const byProject = useWorkspaces({ where: inTree, groupBy: (w) => w.project.key });
  const byCreator = useWorkspaces({
    where: inTree,
    groupBy: (w) => w.parentAgent?.key ?? ROOT,
  });
  const byWorkspace = useAgents({ where: visibleAgent, groupBy: (a) => a.workspace.key });
  const byParent = useAgents({ where: visibleAgent, groupBy: (a) => a.parentAgent?.key ?? ROOT });
  // Archive considerations include SDK-visible background chats and collapsed hosts.
  const archiveGroups = useAgents({ groupBy: (a) => JSON.stringify([a.workspace.key, a.parentAgent?.key ?? null]) });
  const activeArchiveAgents = useAgents({ where: (a) => isAgentTurnActive(a.status) });
  const archive = useMemo(() => archiveScope(archiveGroups, activeArchiveAgents), [archiveGroups, activeArchiveAgents]);
  const archiveChildCountStore = useKeyedStore(archive.childCounts);
  const activeArchiveAncestorStore = useKeyedStore(archive.activeAncestors);
  const activeArchiveWorkspaceStore = useKeyedStore(archive.activeWorkspaces);
  const soleArchiveChatStore = useKeyedStore(archive.workspaceChats);
  // Keep every project in the catalog so empty ones can be restored without losing their order.
  const projects = useProjects({ where: visibleProject, orderBy: ["displayName", "asc"] });
  const allProjectsByHost = useProjects({ groupBy: (pr) => pr.ref.hostId, orderBy: ["displayName", "asc"] });

  const byRoot = useProjects({ where: visibleProject, groupBy: (pr) => pr.rootPath });
  const ownHost = useOwnHost();
  const whereChatProject = useCallback(
    (pr: PluginProjectSnapshot) => chatDir !== null && pr.ref.hostId === ownHost && pr.rootPath === chatDir,
    [chatDir, ownHost],
  );
  const chatProjects = useProjects({ where: chatDir !== null && ownHost !== null ? whereChatProject : NEVER });
  const chatProjectKeys = useMemo(() => new Set(chatProjects.map((r) => r.key)), [chatProjects]);
  const agentsByCwd = useAgents({ where: visibleAgent, groupBy: (a) => a.cwd });
  const workspacesByDir = useWorkspaces({ where: inTree, groupBy: (w) => w.directory });
  const { ownHostCwds, ownEntityCwds } = useMemo(() => {
    if (ownHost === null) return { ownHostCwds: [] as readonly string[], ownEntityCwds: new Map<string, string>() };
    const set = new Set<string>();
    const byEntity = new Map<string, string>();
    for (const group of agentsByCwd) {
      if (group.key.length === 0) continue;
      for (const r of group.items) {
        if (r.hostId === ownHost) {
          set.add(group.key);
          byEntity.set(r.key, group.key);
        }
      }
    }
    for (const group of workspacesByDir) {
      if (group.key.length === 0) continue;
      for (const r of group.items) {
        if (r.hostId === ownHost) {
          set.add(group.key);
          byEntity.set(r.key, group.key);
        }
      }
    }
    // Project roots too: a project opened on a linked worktree folder is drawn in its main project.
    for (const group of byRoot) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    return { ownHostCwds: [...set].sort(), ownEntityCwds: byEntity };
  }, [ownHost, agentsByCwd, workspacesByDir, byRoot]);
  const [turnWatch, setTurnWatch] = useState<{ count: number; cwds: readonly string[] }>({ count: 0, cwds: [] });
  const activeAgentKeyForWatch = view.active.agent?.key ?? null;
  const activeWsKeyForWatch = view.active.workspace?.key ?? null;
  const watchCwds = useMemo(() => {
    const out: string[] = [];
    if (activeAgentKeyForWatch) {
      const cwd = ownEntityCwds.get(activeAgentKeyForWatch);
      if (cwd) out.push(cwd);
    }
    if (activeWsKeyForWatch) {
      const dir = ownEntityCwds.get(activeWsKeyForWatch);
      if (dir && !out.includes(dir)) out.push(dir);
    }
    for (const cwd of turnWatch.cwds) {
      if (!out.includes(cwd)) out.push(cwd);
    }
    return out;
  }, [activeAgentKeyForWatch, activeWsKeyForWatch, ownEntityCwds, turnWatch.cwds]);
  const worktrees = useWorktrees({ cwds: ownHostCwds, watchCwds, turnCompleteCount: turnWatch.count });
  const worktreesStore = useKeyedStore(worktrees);
  // Projects opened on a linked worktree folder, drawn inside their main checkout's project.
  const projectAlias = useMemo(() => {
    const roots: ProjectRoot[] = [];
    for (const group of byRoot) for (const ref of group.items) roots.push({ key: ref.key, hostId: ref.hostId, rootPath: group.key });
    return worktreeProjectAliases(roots, (hostId, rootPath) => worktrees.get(worktreeKey(hostId, rootPath))?.mainWorktreePath ?? null);
  }, [byRoot, worktrees]);

  const projectRefs = useMemo(() => new Map(projects.map((r) => [r.key, r])), [projects]);
  // The saved order names projects by host and root folder, which outlive the project's id; the
  // same folder on two hosts is two projects with places of their own.
  const projectRoot = useMemo(() => {
    const map = new Map<string, { orderKey: string; root: string }>();
    for (const group of byRoot) {
      for (const ref of group.items) map.set(ref.key, { orderKey: projectOrderKey(ref.hostId, group.key), root: group.key });
    }
    return map;
  }, [byRoot]);
  const rootOf = useCallback((key: string) => projectRoot.get(key)?.orderKey ?? key, [projectRoot]);
  // Rows pinned within their level go first among their siblings (pin order, or the manual order).
  const levelPinOrder = useMemo(
    () => new Map(collapse.state.levelPins.map((key, i) => [key, i] as const)),
    [collapse.state.levelPins],
  );
  const isLevelPinned = useCallback((key: string) => levelPinOrder.has(key), [levelPinOrder]);
  const topPinSet = useMemo(() => new Set(collapse.state.topPins), [collapse.state.topPins]);
  const isTopPinned = useCallback((key: string) => topPinSet.has(key), [topPinSet]);
  // Whole-project pins have their own persisted order, independent of chats and host order.
  const projectPinOrder = useMemo(
    () => new Map((collapse.state.projectPins ?? []).map((key, i) => [key, i] as const)),
    [collapse.state.projectPins],
  );
  const projectPinIndex = useCallback((key: string) => projectPinOrder.get(rootOf(key)), [projectPinOrder, rootOf]);
  const isProjectPinned = useCallback((key: string) => projectPinIndex(key) !== undefined, [projectPinIndex]);
  const toggleProjectPin = useCallback((key: string) => collapse.toggleProjectPin(rootOf(key)), [collapse.toggleProjectPin, rootOf]);
  const order = useProjectOrder();
  const hiddenKeys = useMemo(() => hiddenKeySet(order.hidden), [order.hidden]);
  const filteredHiddenProjects = useMemo(() => order.hidden.filter((project) => includesHost(project.hostId)), [order.hidden, includesHost]);
  // The chat folder's project, on any host: drawn as "General", last until it is given a place.
  const isChatProject = useCallback(
    (key: string) => chatDir !== null && projectRoot.get(key)?.root === chatDir,
    [chatDir, projectRoot],
  );

  // Watch all workspace refs, including hidden rows, so a new terminal can bring a row back.
  const [workspaceTerminals, setWorkspaceTerminals] = useState<TerminalIndex>(() => new Map());
  const { tree: rawTree, workspaceRefs, agentRefs, agentWorkspace, workspaceProject, occupiedProjects } = useMemo(() => {
    const project = index(byProject);
    const creator = index(byCreator);
    const workspace = index(byWorkspace);
    const parent = index(byParent);
    const agentWorkspace = new Map<string, string>();
    for (const [agent, ws] of workspace.owner) if (ws) agentWorkspace.set(agent, ws);
    const workspaceProject = new Map<string, string>();
    for (const [ws, pr] of project.owner) if (pr) workspaceProject.set(ws, projectAlias.get(pr) ?? pr);
    const occupied = occupiedWorkspaces(agentWorkspace, workspaceTerminals.keys());
    const workspaceVisible = (key: string | undefined) => {
      const projectKey = key ? workspaceProject.get(key) : undefined;
      const ref = projectKey ? projectRefs.get(projectKey) : undefined;
      return !!ref && !isHiddenProject(ref, hiddenKeys) && (settings.showGeneral || !isChatProject(ref.key));
    };
    const hostLinkOpts = hostFilter.size === 0 ? null : {
      includesHost,
      hostOfAgent: (key: string) => workspace.refs.get(key)?.hostId ?? null,
      agentWorkspace,
      agentParent: parent.owner,
      isLevelPinned: grouping === "project" ? () => false : isLevelPinned,
    };
    // A hidden, filtered-out, or not-yet-loaded parent must not swallow a visible session on another host.
    return {
      tree: buildTree({
        workspaces: workspaceOrder.map((r) => r.key).filter((key) => occupied.has(key)),
        agents: agentOrder.map((r) => r.key),
        workspaceProject,
        workspaceParentAgent: sessionTreeParents(grouping, creator.owner, project.refs, workspace.refs,
          (ws, parentAgent) =>
            workspaceVisible(ws) &&
            workspaceVisible(agentWorkspace.get(parentAgent)) &&
            (!hostLinkOpts || (
              isAgentKeptByHostFilter(parentAgent, hostLinkOpts) &&
              isWorkspaceKeptByHostFilter(ws, project.refs.get(ws)?.hostId ?? null, parentAgent, hostLinkOpts)
            ))),
        agentWorkspace,
        agentParent: sessionTreeParents(grouping, parent.owner, workspace.refs, workspace.refs,
          (child, parentAgent) =>
            workspaceVisible(agentWorkspace.get(child)) &&
            workspaceVisible(agentWorkspace.get(parentAgent)) &&
            (!hostLinkOpts || (
              isAgentKeptByHostFilter(parentAgent, hostLinkOpts) &&
              isAgentKeptByHostFilter(child, hostLinkOpts)
            ))),
      }),
      workspaceRefs: project.refs,
      occupiedProjects: new Map([...workspaceProject].filter(([key]) => occupied.has(key))),
      agentRefs: workspace.refs,
      agentWorkspace,
      workspaceProject,
    };
  }, [workspaceTerminals, workspaceOrder, agentOrder, byProject, byCreator, byWorkspace, byParent, projectAlias, grouping, projectRefs, hiddenKeys, settings.showGeneral, isChatProject, hostFilter.size, includesHost, isLevelPinned]);

  const { pinned: rawTopPinnedNodes, blocks: tree } = useMemo(
    () => (settings.showPinnedSection ? extractTopPinnedNodes(rawTree, collapse.state.topPins) : { pinned: [], blocks: rawTree }),
    [rawTree, settings.showPinnedSection, collapse.state.topPins],
  );
  const topPinnedTrees = useMemo<readonly ProjectTree[]>(
    () => (rawTopPinnedNodes.length > 0 ? [{ projectKey: TOP_PINS, roots: rawTopPinnedNodes.map((entry) => entry.node) }] : []),
    [rawTopPinnedNodes],
  );
  const treeWithTopPins = useMemo(
    () => (topPinnedTrees.length > 0 ? [...topPinnedTrees, ...tree] : tree),
    [topPinnedTrees, tree],
  );

  const focusedRunningRaw = useFocusedRunningTabKey(workspaceLayout, view.active.workspace, ownHost);
  const focusedRunning = useMemo(() => parseFocusedRunningTab(focusedRunningRaw), [focusedRunningRaw]);
  const activeSubagentMap = useMemo(
    () => (focusedRunning?.rowKey ? new Map([[focusedRunning.rowKey, true] as const]) : new Map<string, boolean>()),
    [focusedRunning],
  );
  const activeSubagentStore = useKeyedStore(activeSubagentMap);
  const focusedSubagentParentKey = useMemo(() => {
    if (!focusedRunning) return null;
    for (const ref of agentRefs.values()) {
      if (ref.hostId === focusedRunning.hostId && ref.id === focusedRunning.parentAgentId) return ref.key;
    }
    return null;
  }, [focusedRunning, agentRefs]);
  const focusedSubagentEntryKey = focusedRunning?.entryKey ?? null;
  const hasFocusedSubagentTab = focusedRunning !== null;

  const g = useMemo(() => computeGeometry(settings, projectSections), [settings, projectSections]);
  const pinGeometry = useMemo(() => computeGeometry(settings, false), [settings]);

  // Top-level aggregated status queries replace 7-9 per-row/per-project collection subscriptions.
  const agentsByStatus = useAgents({
    where: visibleAgent,
    groupBy: (a) => {
      const pendingPerm = hasPendingPermission(a.ref);
      return `${agentBucket(a, pendingPerm, archive.agentWorkspaces)}|${isAgentTurnActive(a.status) ? "1" : "0"}|${pendingPerm ? "1" : "0"}`;
    },
  });
  const agentStatus = useMemo(() => {
    const statusMap = new Map<string, AgentStatusEntry>();
    for (const group of agentsByStatus) {
      const [bucket = "done", activeFlag = "0", permFlag = "0"] = String(group.key).split("|");
      const entry: AgentStatusEntry = {
        bucket: bucket as Bucket,
        activeTurn: activeFlag === "1",
        pendingPermission: permFlag === "1",
      };
      for (const ref of group.items) statusMap.set(ref.key, entry);
    }
    return statusMap;
  }, [agentsByStatus]);
  // Hiding the detail rows must not hide delegated activity from Status, Host, or a folded parent.
  const subagents = useProviderSubagents(ownHost);
  const byHost = subagents.byHost; // immutable snapshot, unlike the stable facade passed to rows
  const providerCounts = useMemo(() => runningProviderCounts(agentRefs, byHost), [agentRefs, byHost]);
  const sharedCounts = useRef<ReadonlyMap<string, number>>(new Map());
  const counts = sharedCounts.current = shareUnchanged(sharedCounts.current, providerCounts, Object.is);
  const descendantSummary = useMemo(() => computeDescendantSummaries(treeWithTopPins, agentStatus, counts), [treeWithTopPins, agentStatus, counts]);
  // Unchanged values keep their object so only the rows whose numbers moved re-render.
  const sharedSummary = useRef<ReadonlyMap<string, NodeDescendantSummary>>(new Map());
  sharedSummary.current = shareUnchanged(sharedSummary.current, descendantSummary, sameDescendantSummary);
  const summaryStore = useKeyedStore(sharedSummary.current);
  const workspacesByProjectIndicator = useWorkspaces({
    where: inTree,
    groupBy: (w) => `${projectAlias.get(w.project.key) ?? w.project.key}${PROJECT_INDICATOR_SEP}${w.indicator}`,
  });
  const projectSummary = useMemo(
    () => computeProjectSummaries(tree, descendantSummary, agentStatus, counts, workspacesByProjectIndicator),
    [tree, descendantSummary, agentStatus, counts, workspacesByProjectIndicator],
  );
  const sharedProjectSummary = useRef<ReadonlyMap<string, NodeDescendantSummary>>(new Map());
  sharedProjectSummary.current = shareUnchanged(sharedProjectSummary.current, projectSummary, sameDescendantSummary);
  const projectSummaryStore = useKeyedStore(sharedProjectSummary.current);

  // Refresh a session folder's git branch promptly when an agent turn on this host completes.
  const prevActiveAgentsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const currentActive = new Set<string>();
    for (const [key, entry] of agentStatus) {
      if (entry.activeTurn && ownEntityCwds.has(key)) currentActive.add(key);
    }
    const previous = prevActiveAgentsRef.current;
    prevActiveAgentsRef.current = currentActive;
    if (!previous) return;
    const finishedCwds = new Set<string>();
    for (const key of previous) {
      if (!currentActive.has(key)) {
        const cwd = ownEntityCwds.get(key);
        if (cwd) finishedCwds.add(cwd);
      }
    }
    if (finishedCwds.size > 0) {
      setTurnWatch((prev) => ({ count: prev.count + 1, cwds: [...finishedCwds] }));
    }
  }, [agentStatus, ownEntityCwds]);

  const sharedTerminals = useRef<ReadonlyMap<string, WorkspaceTerminals>>(new Map());
  sharedTerminals.current = shareUnchanged(sharedTerminals.current, workspaceTerminals, sameTerminalBucket);
  const terminalsStore = useKeyedStore(sharedTerminals.current);
  // The agent each workspace row stands for: pinned rows open it rather than the workspace.
  const rowAgentByWorkspace = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (nodes: readonly TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === "workspace" && n.agentKey) map.set(n.key, n.agentKey);
        walk(n.children);
      }
    };
    for (const block of rawTree) walk(block.roots);
    return map;
  }, [rawTree]);
  const resolveRootAgent = useCallback(
    (workspaceKey: string): AgentRef | null => {
      const key = rowAgentByWorkspace.get(workspaceKey);
      return key ? (agentRefs.get(key) ?? null) : null;
    },
    [rowAgentByWorkspace, agentRefs],
  );

  // One top-level query replaces a per-Node `useAgent(ref, a => a.backgroundWork.count)` subscription.
  const hasBackgroundWork = useCallback(
    (a: PluginAgentSnapshot) => visibleAgent(a) && a.backgroundWork.count > 0,
    [visibleAgent],
  );
  const bgWorkAgents = useAgents({
    where: settings.showRunningItems ? hasBackgroundWork : NEVER,
  });
  const backgroundWorkAgentKeys = useMemo(
    () => new Set(bgWorkAgents.map((r) => r.key)),
    [bgWorkAgents],
  );

  const retitleAvailable = useRetitleAvailable();
  const rowWorktrees = useMemo(() => {
    const map = new Map<string, string>();
    const add = (groups: readonly { key: string; items: readonly { key: string; hostId: string }[] }[]) => {
      for (const group of groups) {
        for (const ref of group.items) {
          const info = worktrees.get(worktreeKey(ref.hostId, group.key));
          if (info && worktreeBadge(info)) map.set(ref.key, checkoutKey(ref.hostId, info));
        }
      }
    };
    add(agentsByCwd);
    add(workspacesByDir);
    return map;
  }, [agentsByCwd, workspacesByDir, worktrees]);
  const rowWorktree = useCallback((nodeKey: string) => rowWorktrees.get(nodeKey) ?? null, [rowWorktrees]);
  // Every row's branch, badge or not (the main checkout on its default branch counts too), for the
  // nested-branch summary. Keyed like the badge's checkout, so one worktree and branch is one entry.
  const rowBranches = useMemo(() => {
    const map = new Map<string, { key: string; label: string; worktreePath: string | null }>();
    const add = (groups: readonly { key: string; items: readonly { key: string; hostId: string }[] }[]) => {
      for (const group of groups) {
        for (const ref of group.items) {
          const info = worktrees.get(worktreeKey(ref.hostId, group.key));
          if (!info) continue;
          const label = info.detached ? (info.head ?? "HEAD") : (info.branch ?? info.head ?? "HEAD");
          map.set(ref.key, { key: checkoutKey(ref.hostId, info), label, worktreePath: info.isMain ? null : info.worktreePath });
        }
      }
    };
    add(agentsByCwd);
    add(workspacesByDir);
    return map;
  }, [agentsByCwd, workspacesByDir, worktrees]);
  const activityFreezes = useActivityFreeze(
    visibleAgent,
    collapse.state.activityFreezes,
    collapse.setActivityFreezes,
    collapse.ready,
  );
  // Agents by the day of their last activity, for the "Inactive" groups: a coarse key, so streaming
  // does not re-render. Only General's agents unless the setting covers every project.
  const olderScope = settings.olderSessions;
  const whereDated = useCallback(
    (a: PluginAgentSnapshot) => visibleAgent(a) && (olderScope === "all" || (chatDir !== null && a.cwd === chatDir)),
    [visibleAgent, olderScope, chatDir],
  );
  const agentDays = useAgents({
    where: olderScope === "off" ? NEVER : whereDated,
    groupBy: (a) => String(Math.floor(parseTimestampMs(effectiveChatActivityAt(a.ref.key, a, activityFreezes)) / DAY_MS)),
  });
  const agentDay = useMemo(() => {
    const map = new Map<string, number>();
    for (const group of agentDays) for (const ref of group.items) map.set(ref.key, Number(group.key));
    return map;
  }, [agentDays]);
  // An order saved before hosts were told apart names root folders: each such entry stands for
  // that folder's projects on every host until the order is saved again.
  const savedOrder = useMemo(
    () => upgradeOrder(order.saved, [...projectRoot.values()].map((v) => ({ key: v.orderKey, root: v.root }))),
    [order.saved, projectRoot],
  );
  const rootGroup = useCallback((projectKey: string) => rootsGroup(rootOf(projectKey)), [rootOf]);
  const nodeOrders = useCallback(
    (projectKey: string) =>
      nodesFor(order.nodes, rootGroup(projectKey), rootsGroup(projectRoot.get(projectKey)?.root ?? projectKey)),
    [order.nodes, rootGroup, projectRoot],
  );

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const canDragSessions = hostSections && settings.sortMode === "manual";
  const canDragSessionsRef = useRef(canDragSessions);
  canDragSessionsRef.current = canDragSessions;

  // A project header identifies its owning host even when it is the only host connected.
  const hostLabel = useCallback(
    (hostId: string) => hosts.find((h) => h.serverId === hostId)?.label || hostId,
    [hosts],
  );
  const hostOf = useCallback(
    (projectKey: string) => projectRefs.get(projectKey)?.hostId ?? null,
    [projectRefs],
  );
  const nodeMeta = useSidebarIndex({
    inTree,
    visibleAgent,
    sortMode: settings.sortMode,
    exactChatActivity: !hostSections,
    activityFreezes,
  });
  const activeSessionTarget = useMemo(
    () =>
      resolveActiveSessionTarget({
        activeAgentKey: view.active.agent?.key ?? null,
        activeWorkspaceKey: view.active.workspace?.key ?? null,
        focusedSubagentParentKey,
        rowAgentByWorkspace,
        agentWorkspace,
        workspaceProject,
        tree: rawTree,
      }),
    [view.active.agent?.key, view.active.workspace?.key, focusedSubagentParentKey, rowAgentByWorkspace, agentWorkspace, workspaceProject, rawTree],
  );
  const { sortNodeMeta, sortAgentStatus, sortDescendantSummary } = useActiveSessionPositionFreeze({
    activeTarget: activeSessionTarget,
    tree,
    agentWorkspace,
    nodeMeta,
    agentStatus,
    providerCounts: counts,
    descendantSummary,
  });

  // Projects with sessions in tree order (most recent work first), then empty ones by name.
  const allBlocks = useMemo(() => {
    const all: ProjectTree[] = [...tree];
    const inTreeSet = new Set(tree.map((b) => b.projectKey));
    for (const ref of projects) {
      if (!inTreeSet.has(ref.key) && !projectAlias.has(ref.key)) all.push({ projectKey: ref.key, roots: [] });
    }
    return all;
  }, [tree, projects, projectAlias]);
  // What a reorder starts from: every project where the sidebar puts it now, hidden ones included,
  // so a hidden project keeps its place even when the saved order has never named it.
  const chatOrderKeys = useMemo(
    () => new Set(allBlocks.filter((b) => isChatProject(b.projectKey)).map((b) => rootOf(b.projectKey))),
    [allBlocks, isChatProject, rootOf],
  );
  const baseOrder = useMemo(
    () => unsavedLast(displayedOrder(allBlocks.map((b) => rootOf(b.projectKey)), savedOrder), (k) => k, chatOrderKeys, savedOrder),
    [allBlocks, savedOrder, rootOf, chatOrderKeys],
  );
  const liveBlocks = useMemo(() => {
    // Hidden from this sidebar (project.hide): by host and id, since ids can repeat across hosts.
    // With General turned off its folder's project is left out, like a hidden project.
    const shown = visibleProjectBlocks(allBlocks, projectRefs, hiddenKeys).filter((b) => settings.showGeneral || !isChatProject(b.projectKey));
    const hostFiltered = hostFilter.size === 0 ? shown : filterBlocksByHost(shown, {
      grouping,
      includesHost,
      hostOfProject: hostOf,
      isLevelPinned,
    });
    // Start with the saved project order, which breaks exact prompt-time and urgency ties.
    const baseline = unsavedLast(applyOrder(hostFiltered, savedOrder, (b) => rootOf(b.projectKey), "last"), (b) => rootOf(b.projectKey), chatOrderKeys, savedOrder);
    const ordered = baseline.map((b) => {
      const manual = !projectSections && settings.sortMode === "manual";
      const roots = projectSections
        ? sortSessionTreeByActivity(b.roots, sortNodeMeta)
        : manual
          ? orderTree(b.roots, rootGroup(b.projectKey), nodeOrders(b.projectKey))
          : sortTreeNodesByMode(b.roots, settings.sortMode, sortNodeMeta);
      return { ...b, roots: hoistLevelPins(roots, levelPinOrder, manual) };
    });
    return sectionByHost(ordered, (b) => hostOf(b.projectKey), knownHostIds);
  }, [allBlocks, projectRefs, hiddenKeys, hostFilter.size, grouping, includesHost, isLevelPinned, savedOrder, rootOf, rootGroup, nodeOrders, knownHostIds, hostOf, projectSections, settings.sortMode, sortNodeMeta, levelPinOrder, chatOrderKeys, settings.showGeneral, isChatProject]);

  const liveProjectRanks = useMemo(
    () => projectSections ? projectSessionRanks(liveBlocks, sortAgentStatus, sortNodeMeta, agentWorkspace) : null,
    [projectSections, liveBlocks, sortAgentStatus, sortNodeMeta, agentWorkspace],
  );
  const selectedWorkspaceKey = view.active.workspace?.key ?? activeSessionTarget?.workspaceKey;
  const selectedProjectKey = (selectedWorkspaceKey ? workspaceProject.get(selectedWorkspaceKey) : undefined)
    ?? activeSessionTarget?.projectKey ?? null;
  const previousProjectRanks = useRef<ProjectRankSnapshot | null>(null);
  const projectRankSnapshot = useMemo(
    () => reconcileProjectRanks(previousProjectRanks.current, selectedProjectKey, settingsReady ? liveProjectRanks : null),
    [selectedProjectKey, liveProjectRanks, settingsReady],
  );
  useEffect(() => { previousProjectRanks.current = projectRankSnapshot; }, [projectRankSnapshot]);
  const projectRanks = projectRankSnapshot?.ranks ?? liveProjectRanks;
  const blocks = useMemo(() => {
    if (!projectRanks || projectRanks === liveProjectRanks) return liveBlocks;
    // Preserve automatic ties while letting explicit project or host reordering apply immediately.
    const stable = applyOrder(liveBlocks, [...projectRanks.keys()], (b) => b.projectKey, "last");
    const manual = applyOrder(stable, savedOrder, (b) => rootOf(b.projectKey), "last");
    const baseline = unsavedLast(manual, (b) => rootOf(b.projectKey), chatOrderKeys, savedOrder);
    return sectionByHost(baseline, (b) => hostOf(b.projectKey), knownHostIds);
  }, [liveBlocks, projectRanks, liveProjectRanks, savedOrder, rootOf, chatOrderKeys, hostOf, knownHostIds]);

  const topPinnedNodes = useMemo(() => {
    if (rawTopPinnedNodes.length === 0) return rawTopPinnedNodes;
    const manual = !projectSections && settings.sortMode === "manual";
    return rawTopPinnedNodes.map((entry) => {
      if (entry.node.children.length === 0) return entry;
      const sortedChildren = projectSections
        ? sortSessionTreeByActivity(entry.node.children, sortNodeMeta)
        : manual
          ? orderTree(entry.node.children, entry.node.key, order.nodes)
          : sortTreeNodesByMode(entry.node.children, settings.sortMode, sortNodeMeta);
      return {
        ...entry,
        node: { ...entry.node, children: hoistLevelPins(sortedChildren, levelPinOrder, manual) },
      };
    });
  }, [rawTopPinnedNodes, projectSections, settings.sortMode, sortNodeMeta, order.nodes, levelPinOrder]);
  const topPinnedBlock = useMemo<readonly ProjectTree[]>(
    () => (topPinnedNodes.length > 0 ? [{ projectKey: TOP_PINS, roots: topPinnedNodes.map((entry) => entry.node) }] : []),
    [topPinnedNodes],
  );
  const topPinnedAgentByNodeKey = useMemo(
    () => new Map(topPinnedNodes.map((entry) => [entry.node.key, entry.agentKey] as const)),
    [topPinnedNodes],
  );
  const blocksWithTopPins = useMemo(
    () => (topPinnedBlock.length > 0 ? [...topPinnedBlock, ...blocks] : blocks),
    [topPinnedBlock, blocks],
  );

  const sessionSections = useMemo(() => {
    if (projectSections) return [];
    type SessionRoot = { node: TreeNode; projectKey: string };
    const byHost = new Map(hostIds.map((id) => [id, [] as SessionRoot[]]));
    const all: SessionRoot[] = [];
    for (const block of blocks) {
      let rows = all;
      if (hostSections) {
        const id = hostOf(block.projectKey);
        if (!id || !isHostExpanded(id) || !(includesHost(id) || levelPinnedHosts.has(id))) continue;
        rows = byHost.get(id) ?? [];
        if (!byHost.has(id)) byHost.set(id, rows);
      }
      for (const node of block.roots) rows.push({ node, projectKey: block.projectKey });
      if (!isChatProject(block.projectKey)) {
        for (const node of block.idle ?? []) rows.push({ node, projectKey: block.projectKey });
      }
    }
    if (hostSections) {
      for (const id of knownHostIds) {
        if (!byHost.has(id) && levelPinnedHosts.has(id) && !isHostExpanded(id)) {
          byHost.set(id, []);
        }
      }
    }
    const order = { sortMode: settings.sortMode, nodeMeta: sortNodeMeta, levelPinOrder };
    return hostSections
      ? [...byHost].map(([id, rows]) => ({ kind: "host" as const, id, rows: orderHostSessionRoots(rows, { ...order, status: sortAgentStatus, summaries: sortDescendantSummary }) }))
      : sectionSessionRootsByStatus(orderSessionRoots(all, order), sortAgentStatus, sortDescendantSummary, sortNodeMeta).map(([id, rows]) => ({ kind: "status" as const, id, rows }));
  }, [projectSections, hostSections, blocks, hostIds, knownHostIds, levelPinnedHosts, isHostExpanded, hostOf, includesHost, isChatProject, sortAgentStatus, sortDescendantSummary, settings.sortMode, sortNodeMeta, levelPinOrder]);

  // Top-level rows where nothing, the row's own agent or any below it, was active for the set days.
  const olderRoots = useMemo(() => {
    const keys = new Set<string>();
    if (olderScope === "off" || agentDay.size === 0) return keys;
    const cutoff = Math.floor(Date.now() / DAY_MS) - settings.olderAfterDays;
    for (const block of blocks) {
      if (olderScope === "general" && !isChatProject(block.projectKey)) continue;
      for (const node of block.roots) if (latestActivityDay(node, agentDay) < cutoff) keys.add(node.key);
    }
    return keys;
  }, [olderScope, agentDay, blocks, isChatProject, settings.olderAfterDays]);
  const isOlderRoot = useCallback((key: string) => olderRoots.has(key), [olderRoots]);

  const activePath = useMemo(
    () =>
      computeActivePath(
        blocksWithTopPins,
        view.active.workspace?.key ?? null,
        view.active.agent?.key ?? focusedSubagentParentKey,
      ),
    [blocksWithTopPins, view.active.workspace?.key, view.active.agent?.key, focusedSubagentParentKey],
  );

  const topPinnedProjectKeys = useMemo(
    () => new Set(rawTopPinnedNodes.map((entry) => entry.projectKey)),
    [rawTopPinnedNodes],
  );
  // Hide unpinned projects left empty solely because their chats moved into the top pinned section.
  const projectBlocks = useMemo(() => {
    if (!projectRanks) return [];
    const shown = settings.showEmptyProjects ? blocks : filterEmptyProjectBlocks(blocks, occupiedProjects, isChatProject, isProjectPinned).filter((block) =>
      isProjectPinned(block.projectKey)
      || isChatProject(block.projectKey)
      || block.roots.length > 0
      || (block.idle?.length ?? 0) > 0
      || !topPinnedProjectKeys.has(block.projectKey),
    );
    // Keep the full tree for navigation and other grouping modes; omit only delegated project headers.
    return orderProjectBlocks(filterDelegatedProjectBlocks(shown, isProjectPinned), projectRanks, projectPinIndex);
  }, [blocks, projectRanks, projectPinIndex, isProjectPinned, settings.showEmptyProjects, occupiedProjects, isChatProject, topPinnedProjectKeys]);
  const projectsGroupOf = useCallback((key: string) => {
    // All project pins can move among one another, never through the automatic-ranked projects.
    if (isProjectPinned(key)) return PROJECTS;
    const rank = projectRanks?.get(key) ?? DEFAULT_PROJECT_SESSION_RANK;
    return projectsGroup(hostOf(key), rank.priority, projectRankTime(rank));
  }, [isProjectPinned, hostOf, projectRanks]);
  const projectIndex = useMemo(() => computeProjectIndex(projectBlocks, projectsGroupOf), [projectBlocks, projectsGroupOf]);
  const saveProjectPeers = useCallback((group: string, keys: readonly string[]) => {
    if (group === PROJECTS) collapse.reorderProjectPins(keys);
    else order.save(replaceProjectOrderSlots(baseOrder, keys));
  }, [collapse.reorderProjectPins, order, baseOrder]);
  const moveProject = useCallback(
    (key: string, delta: -1 | 1) => {
      const group = projectsGroupOf(key);
      const peers = projectBlocks.filter((b) => projectsGroupOf(b.projectKey) === group).map((b) => rootOf(b.projectKey));
      saveProjectPeers(group, move(peers, [], rootOf(key), delta));
    },
    [projectBlocks, projectsGroupOf, saveProjectPeers, rootOf],
  );
  const moveProjectToEdge = useCallback(
    (key: string, edge: "top" | "bottom") => {
      const group = projectsGroupOf(key);
      const peers = projectBlocks.filter((b) => projectsGroupOf(b.projectKey) === group).map((b) => rootOf(b.projectKey));
      const target = rootOf(key);
      const rest = peers.filter((k) => k !== target);
      if (rest.length === peers.length) return;
      saveProjectPeers(group, edge === "top" ? [target, ...rest] : [...rest, target]);
    },
    [projectBlocks, projectsGroupOf, saveProjectPeers, rootOf],
  );

  // Desktop drag. The pressed item's siblings are measured when the press begins, on the page, so
  // the measures are fresh (react-native-web reports layout only when a size changes, not when a
  // row moves) and taken before the dragged item starts to move.
  const registry = useRef(new Map<string, Map<string, { item: View | null; head: View | null }>>());
  const measured = useRef<{ group: string; blocks: Map<string, BlockLayout> } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragEndedAt = useRef(0);
  const register = useCallback(({ group, key }: DragTarget, part: "item" | "head", node: View | null) => {
    let byKey = registry.current.get(group);
    if (!byKey) registry.current.set(group, (byKey = new Map()));
    const entry = byKey.get(key) ?? { item: null, head: null };
    entry[part] = node;
    if (entry.item || entry.head) byKey.set(key, entry);
    else byKey.delete(key);
  }, []);
  const measureGroup = useCallback((group: string) => {
    const blocks = new Map<string, BlockLayout>();
    measured.current = { group, blocks };
    for (const [key, { item, head }] of registry.current.get(group) ?? []) {
      item?.measureInWindow((_x, y, _w, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y, height, head: prev?.head });
      });
      head?.measureInWindow((_x, _y, _w, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y: prev?.y ?? 0, height: prev?.height ?? height, head: height });
      });
    }
  }, []);
  const groupBlocks = useCallback(
    (group: string) =>
      measured.current?.group === group
        ? [...measured.current.blocks.values()].filter((b) => b.height > 0).sort((x, y) => x.y - y.y)
        : [],
    [],
  );

  // Auto-scroll: while the pointer rests near the top or bottom edge of the list, the list scrolls,
  // so an item can be dragged past a project or session too long to fit on screen. The dragged
  // item's offset counts the scroll as well as the pointer's move, so it stays under the pointer.
  const scrollRef = useRef<ScrollView>(null);
  /** The scroll view's frame, measured for where its edges are on the page. */
  const frameRef = useRef<View>(null);
  const scroll = useRef({ y: 0, top: 0, height: 0, content: 0 });
  const active = useRef<{ target: DragTarget; dy: number; pageY: number; startScroll: number } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => stopTimer, [stopTimer]);
  const offset = (a: NonNullable<typeof active.current>) => a.dy + scroll.current.y - a.startScroll;
  const tick = useCallback(() => {
    const a = active.current;
    const { y, top, height, content } = scroll.current;
    if (!a || height <= 0) return;
    const edge = Math.min(64, height / 4);
    let step = 0;
    if (a.pageY < top + edge) step = -Math.ceil(((top + edge - a.pageY) / edge) * 18);
    else if (a.pageY > top + height - edge) step = Math.ceil(((a.pageY - (top + height - edge)) / edge) * 18);
    if (step === 0) return;
    const next = Math.max(0, Math.min(Math.max(0, content - height), y + Math.max(-18, Math.min(18, step))));
    if (next === y) return;
    scroll.current.y = next;
    scrollRef.current?.scrollTo({ y: next, animated: false });
    setDrag({ group: a.target.group, key: a.target.key, dy: offset(a) });
  }, []);
  const pressedRef = useRef<DragTarget | null>(null);
  const compactRef = useRef(view.layout.compact);
  compactRef.current = view.layout.compact;
  const pressed = useCallback(
    (target: DragTarget) => {
      pressedRef.current = target;
      if (!compactRef.current) measureGroup(target.group);
    },
    [measureGroup],
  );
  const dragMove = useCallback(
    (target: DragTarget, dy: number, pageY: number) => {
      const a = active.current;
      if (!a || a.target.group !== target.group || a.target.key !== target.key) {
        active.current = { target, dy, pageY, startScroll: scroll.current.y };
        frameRef.current?.measureInWindow((_x, top, _w, height) => {
          scroll.current.top = top;
          scroll.current.height = height;
        });
        stopTimer();
        timer.current = setInterval(tick, 16);
      } else {
        a.dy = dy;
        a.pageY = pageY;
      }
      setDrag({ group: target.group, key: target.key, dy: offset(active.current!) });
    },
    [stopTimer, tick],
  );
  /** The index the dragged item would land at among the others; null when it would stay put. */
  const landing = useCallback(
    ({ group, key }: DragTarget, dy: number) => {
      const all = groupBlocks(group);
      const at = dropIndex(all, key, dy);
      if (at < 0 || at === all.findIndex((b) => b.key === key)) return null;
      return { all, at };
    },
    [groupBlocks],
  );
  const dragEnd = useCallback(
    (target: DragTarget, rawDy: number | null) => {
      stopTimer();
      const a = active.current;
      active.current = null;
      setDrag(null);
      dragEndedAt.current = Date.now();
      if (rawDy === null) return;
      const dy = a ? rawDy + scroll.current.y - a.startScroll : rawDy;
      const land = landing(target, dy);
      if (!land) return;
      const shown = land.all.map((b) => b.key);
      if (isProjectsGroup(target.group)) {
        // A live status or timestamp change can invalidate the peer group during a drag.
        if (shown.some((key) => projectsGroupOf(key) !== target.group)) return;
        const next = placeAt(shown.map(rootOf), [], rootOf(target.key), land.at);
        saveProjectPeers(target.group, next);
      } else if (target.group === TOP_PINS) {
        const nextNodeKeys = placeAt(shown, [], target.key, land.at);
        const nextAgentKeys = nextNodeKeys
          .map((nodeKey) => topPinnedAgentByNodeKey.get(nodeKey))
          .filter((key): key is string => key !== undefined);
        collapse.reorderTopPins(nextAgentKeys);
      } else if (canDragSessionsRef.current) {
        // Only the children shown now: archived sessions do not come back, so they need no place.
        order.saveNodes(target.group, placeAt(shown, [], target.key, land.at));
      }
    },
    [landing, projectsGroupOf, saveProjectPeers, topPinnedAgentByNodeKey, collapse.reorderTopPins, order, rootOf, stopTimer],
  );
  const dropMark = useMemo((): DropMark | null => {
    if (!drag) return null;
    const land = landing(drag, drag.dy);
    if (!land) return null;
    const others = land.all.filter((b) => b.key !== drag.key);
    if (others.length === 0) return null;
    return land.at < others.length
      ? { group: drag.group, key: others[land.at].key, edge: "top" }
      : { group: drag.group, key: others[others.length - 1].key, edge: "bottom" };
  }, [drag, landing]);
  const guard = useCallback(
    <A extends unknown[]>(fn: (...args: A) => void) =>
      (...args: A) => {
        if (Date.now() - dragEndedAt.current > 400) fn(...args);
      },
    [],
  );

  // The one drag handler, on the list's frame: an ancestor of every row, so react-native-web always
  // asks it, however fast the pointer leaves the pressed row. It moves the item the press began on.
  /** Where the press began on the page. Offsets count from here: PanResponder's own `dy` starts at
   *  the moment the drag is granted, which drops the move that started it (all of it, after a quick
   *  flick), so the item would land short of the pointer. */
  const pressY = useRef(0);
  const lastY = useRef(0);
  const latestDrag = useRef({ dragMove, dragEnd });
  latestDrag.current = { dragMove, dragEnd };
  const step = (target: DragTarget) => latestDrag.current.dragMove(target, lastY.current - pressY.current, lastY.current);
  const stepRef = useRef(step);
  stepRef.current = step;
  const listResponder = useMemo(
    () =>
      PanResponder.create({
        // Runs first on every press in the list (capture goes from the top down), before a row
        // records itself, so a press outside any row leaves nothing to drag.
        onStartShouldSetPanResponderCapture: (e) => {
          pressedRef.current = null;
          pressY.current = lastY.current = e.nativeEvent.pageY;
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_, gesture) => {
          const target = pressedRef.current;
          if (compactRef.current || target === null) return false;
          const isProject = isProjectsGroup(target.group);
          const isTopPin = target.group === TOP_PINS;
          if (Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx)) {
            return isProject || isTopPin || canDragSessionsRef.current;
          }
          return false;
        },
        onPanResponderGrant: (e) => {
          lastY.current = e.nativeEvent.pageY;
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderMove: (e) => {
          lastY.current = e.nativeEvent.pageY;
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderRelease: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          // The release lands where the last move left the pointer.
          if (target) latestDrag.current.dragEnd(target, lastY.current - pressY.current);
        },
        onPanResponderTerminate: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          if (target) latestDrag.current.dragEnd(target, null);
        },
        onPanResponderTerminationRequest: () => false,
      }).panHandlers,
    [],
  );

  const isProjectOpen = useCallback(
    (projectKey: string) => collapse.isProjectOpen(rootOf(projectKey)),
    [collapse, rootOf],
  );
  const toggleProject = useCallback(
    (projectKey: string) => collapse.toggleProject(rootOf(projectKey)),
    [collapse, rootOf],
  );
  const openContextMenu = useCallback(
    (
      title: string,
      x: number,
      y: number,
      items: readonly ContextMenuItem[],
      details?: ReactNode,
      showDetailsOnWeb?: boolean,
    ) => {
      setContextMenu({ title, x, y, items, details, showDetailsOnWeb });
    },
    [],
  );

  useSyncProviderLists(ownHost, subagents, agentRefs, agentStatus);
  // Switching into a session counts as seeing its earlier failed sub-agents; a failure that happens
  // while already viewing the session stays visible until dismissed or until leaving and returning.
  const activeAgentRef = view.active.agent ?? null;
  const acknowledge = subagents.acknowledge;
  const prevActiveAgentKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const nextKey = activeAgentRef?.key ?? null;
    if (nextKey && nextKey !== prevActiveAgentKeyRef.current && activeAgentRef) {
      acknowledge(activeAgentRef);
    }
    prevActiveAgentKeyRef.current = nextKey;
  }, [activeAgentRef, acknowledge]);

  // Used by keyboard/range selection and lane calculation, in the same order as the render.
  const visibleRootBlocks = useMemo(() => {
    if (reorderingHosts) return [];
    const main = !projectSections
      ? sessionSections.map(({ id, rows }) => ({ projectKey: id, roots: rows.map(({ node }) => node) }))
      : projectBlocks.map((block) => {
          const { roots, inactive } = projectSessionRows(block, {
            open: isProjectOpen(block.projectKey),
            chat: isChatProject(block.projectKey),
            activePath,
            keepActiveVisible: settings.keepActiveVisibleWhenCollapsed,
            isOlderRoot,
            isLevelPinned,
          });
          return { projectKey: block.projectKey, roots: inactive.length > 0 && collapse.isGroupOpen(`idle:${block.projectKey}`) ? [...roots, ...inactive] : roots };
        });
    return topPinnedBlock.length > 0 ? [...topPinnedBlock, ...main] : main;
  }, [reorderingHosts, projectSections, sessionSections, projectBlocks, isProjectOpen, isChatProject, activePath, settings.keepActiveVisibleWhenCollapsed, isOlderRoot, isLevelPinned, collapse.isGroupOpen, topPinnedBlock]);

  const lanes = useMemo(() => {
    const collapsedNodes = new Set<string>();
    const collectCollapsed = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        if (node.children.length > 0 && !collapse.isNodeOpen(node.key, true)) {
          collapsedNodes.add(node.key);
        }
        collectCollapsed(node.children);
      }
    };
    const all = new Map<string, Lane>();
    for (const { roots } of visibleRootBlocks) {
      collectCollapsed(roots);
      const visibleChildren = (node: TreeNode, open: boolean) => visibleChildrenForNode(
        node, open, activePath, settings.keepActiveVisibleWhenCollapsed, projectSections ? isLevelPinned : undefined,
      );
      for (const [key, lane] of checkoutLanes(roots, collapsedNodes, rowWorktree, visibleChildren)) all.set(key, lane);
    }
    return all;
  }, [visibleRootBlocks, collapse.isNodeOpen, rowWorktree, activePath, settings.keepActiveVisibleWhenCollapsed, projectSections, isLevelPinned]);
  const sharedLanes = useRef<ReadonlyMap<string, Lane>>(new Map());
  sharedLanes.current = shareUnchanged(sharedLanes.current, lanes, sameLane);
  const lanesStore = useKeyedStore(sharedLanes.current);

  const summaries = useMemo(() => {
    const byKey = new Map<string, { label: string; worktreePath: string | null }>();
    for (const b of rowBranches.values()) byKey.set(b.key, b);
    const all = new Map<string, readonly BranchBelow[]>();
    for (const block of blocksWithTopPins) {
      for (const [node, counts] of branchesBelow(block.roots, (key) => rowBranches.get(key)?.key ?? null)) {
        all.set(node, counts.map(({ key, count }) => ({ ...byKey.get(key)!, count })));
      }
    }
    return all;
  }, [blocksWithTopPins, rowBranches]);
  const sharedBranchesBelow = useRef<ReadonlyMap<string, readonly BranchBelow[]>>(new Map());
  sharedBranchesBelow.current = shareUnchanged(sharedBranchesBelow.current, summaries, sameBranchList);
  const branchesBelowStore = useKeyedStore(sharedBranchesBelow.current);

  const { t: te } = useTranslation(extText);
  const { t: td } = useTranslation(rowDisplayText);
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const rowDescriptorsRef = useRef(new Map<string, SelectedRowDescriptor>());
  const [descriptorTick, setDescriptorTick] = useState(0);

  const visibleRowKeys = useMemo(
    () => flattenVisibleRowKeys(visibleRootBlocks, () => true, collapse.isNodeOpen, activePath, settings.keepActiveVisibleWhenCollapsed, projectSections ? isLevelPinned : undefined),
    [visibleRootBlocks, collapse.isNodeOpen, activePath, settings.keepActiveVisibleWhenCollapsed, projectSections, isLevelPinned],
  );
  const visibleRowKeysRef = useRef(visibleRowKeys);
  visibleRowKeysRef.current = visibleRowKeys;

  const allTreeKeys = useMemo(() => {
    const keys = new Set<string>();
    const collect = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        keys.add(node.key);
        collect(node.children);
      }
    };
    for (const block of blocksWithTopPins) {
      collect(block.roots);
      if (!isChatProject(block.projectKey) && block.idle) collect(block.idle);
    }
    return keys;
  }, [blocksWithTopPins, isChatProject]);

  const allLiveSessionKeys = useMemo(() => {
    const keys = new Set<string>();
    const collect = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        keys.add(node.key);
        collect(node.children);
      }
    };
    for (const block of topPinnedBlock) collect(block.roots);
    for (const block of allBlocks) {
      collect(block.roots);
      if (block.idle) collect(block.idle);
    }
    return keys;
  }, [topPinnedBlock, allBlocks]);
  const onlineHostsSet = useMemo(
    () => new Set(hosts.filter((h) => h.status === "online" && includesHost(h.serverId) && isHostExpanded(h.serverId)).map((h) => h.serverId)),
    [hosts, includesHost, isHostExpanded],
  );
  const pruneNodes = order.pruneNodes;
  useEffect(() => {
    if (onlineHostsSet.size === 0) return;
    if (projects.length === 0 && workspaceOrder.length === 0 && agentOrder.length === 0) return;
    const stale = staleNodeOrderGroups(order.nodes, onlineHostsSet, allLiveSessionKeys);
    if (stale.length > 0) pruneNodes(stale);
  }, [order.nodes, onlineHostsSet, allLiveSessionKeys, projects.length, workspaceOrder.length, agentOrder.length, pruneNodes]);

  useEffect(() => {
    setSelection((prev) => pruneSelection(prev, allTreeKeys));
  }, [allTreeKeys]);

  const setRowDescriptor = useCallback((key: string, descriptor: SelectedRowDescriptor | null) => {
    const map = rowDescriptorsRef.current;
    const prev = map.get(key) ?? null;
    if (descriptor) {
      map.set(key, descriptor);
    } else {
      map.delete(key);
    }
    const changed =
      (prev === null) !== (descriptor === null) ||
      (prev !== null &&
        descriptor !== null &&
        (prev.label !== descriptor.label ||
          prev.pinned !== descriptor.pinned ||
          prev.canArchive !== descriptor.canArchive ||
          prev.inactive !== descriptor.inactive ||
          prev.descendants !== descriptor.descendants ||
          prev.archiveTarget?.kind !== descriptor.archiveTarget?.kind ||
          (prev.archiveTarget?.kind === "workspace" && descriptor.archiveTarget?.kind === "workspace" &&
            prev.archiveTarget.changesUnknown !== descriptor.archiveTarget.changesUnknown) ||
          prev.worktree !== descriptor.worktree ||
          prev.hasChanges !== descriptor.hasChanges ||
          prev.activeTurn !== descriptor.activeTurn ||
          prev.copyRefId !== descriptor.copyRefId ||
          prev.workspaceRef?.key !== descriptor.workspaceRef?.key ||
          prev.agentRef?.key !== descriptor.agentRef?.key));
    if (changed && selectionRef.current.selected.has(key)) {
      setDescriptorTick((n) => n + 1);
    }
  }, []);

  const clearSelection = useCallback(() => {
    setSelection(EMPTY_SELECTION);
  }, []);

  const removeSelectedKeys = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const drop = new Set(keys);
    setSelection((prev) => {
      const nextSelected = new Set<string>();
      for (const k of prev.selected) {
        if (!drop.has(k)) nextSelected.add(k);
      }
      return {
        selected: nextSelected,
        anchor: prev.anchor && !drop.has(prev.anchor) ? prev.anchor : null,
        mode: nextSelected.size > 0 ? prev.mode : false,
      };
    });
  }, []);

  const selectAllVisible = useCallback(() => {
    const keys = visibleRowKeysRef.current;
    setSelection({
      selected: new Set(keys),
      anchor: keys[0] ?? null,
      mode: selectionRef.current.mode,
    });
  }, []);

  const handleRowSelect = useCallback((key: string, modifiers: SelectionModifiers): boolean => {
    const { next, shouldOpen } = applyRowSelectionClick(
      selectionRef.current,
      key,
      visibleRowKeysRef.current,
      modifiers,
    );
    selectionRef.current = next;
    setSelection(next);
    return shouldOpen;
  }, []);

  const toggleSelectRow = useCallback((key: string, enterMode = false) => {
    setSelection((prev) => {
      const next = toggleRowSelection(prev, key, enterMode);
      selectionRef.current = next;
      return next;
    });
  }, []);

  const selectedMap = useMemo(
    () => new Map([...selection.selected].map((k) => [k, true] as const)),
    [selection.selected],
  );
  const sharedSelected = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedSelected.current = shareUnchanged(sharedSelected.current, selectedMap, (a, b) => a === b);
  const selectedStore = useKeyedStore(sharedSelected.current);
  const selectionActive = selection.selected.size > 0 || selection.mode;

  const selectedItems = useMemo(() => {
    void descriptorTick;
    if (selection.selected.size === 0) return [];
    const ordered: SelectedRowDescriptor[] = [];
    const seen = new Set<string>();
    for (const key of visibleRowKeys) {
      if (!selection.selected.has(key)) continue;
      const desc = rowDescriptorsRef.current.get(key);
      if (desc) {
        ordered.push(desc);
        seen.add(key);
      }
    }
    for (const key of selection.selected) {
      if (seen.has(key)) continue;
      const desc = rowDescriptorsRef.current.get(key);
      if (desc) ordered.push(desc);
    }
    return ordered;
  }, [selection.selected, visibleRowKeys, descriptorTick]);

  const batch = useBatchController({
    selectedItems,
    setTopPinned: collapse.setTopPinned,
    clearSelection,
    removeKeys: removeSelectedKeys,
  });

  const { unreadUnder, unreadInProject, markRead } = useMarkRead(blocksWithTopPins, agentRefs);

  // Archiving a whole group: select its rows, wait until each has drawn and registered what
  // archiving it takes, then request batch archive. Cancelling it drops the selection again.
  const [groupArchive, setGroupArchive] = useState<readonly string[] | null>(null);
  const groupArchiveOpen = useRef(false);
  const archiveRows = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const next: SelectionState = { selected: new Set(keys), anchor: keys[0] ?? null, mode: true };
    selectionRef.current = next;
    setSelection(next);
    setGroupArchive(keys);
  }, []);
  const { openArchive, closeArchive } = batch;
  const openArchiveRef = useRef(openArchive);
  openArchiveRef.current = openArchive;
  useEffect(() => {
    if (!groupArchive) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      // A row that never draws (its data gone meanwhile) must not hold the dialog back for long.
      const ready = groupArchive.every((key) => rowDescriptorsRef.current.has(key));
      if (!ready && Date.now() - started < 1000) {
        timer = setTimeout(check, 50);
        return;
      }
      setGroupArchive(null);
      const selected = selectionRef.current.selected;
      if (selected.size !== groupArchive.length || !groupArchive.every((key) => selected.has(key))) return;
      groupArchiveOpen.current = openArchiveRef.current();
    };
    timer = setTimeout(check, 0);
    return () => clearTimeout(timer);
  }, [groupArchive]);
  const closeBatchArchive = useCallback(() => {
    closeArchive();
    if (groupArchiveOpen.current) {
      groupArchiveOpen.current = false;
      clearSelection();
    }
  }, [closeArchive, clearSelection]);

  const openBatchContextMenu = useCallback(
    (x: number, y: number) => {
      const count = selectionRef.current.selected.size;
      if (count === 0) return;
      openContextMenu(te("batchMenuTitle", { n: count }), x, y, batch.buildBatchMenuItems());
    },
    [openContextMenu, te, batch],
  );

  // Escape clears multiselect on web/Electron when no modal or context menu is open.
  useEffect(() => {
    if (!selectionActive || batch.archiveOpen || batch.broadcastOpen || contextMenu) return;
    const target = globalThis as unknown as {
      addEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
      removeEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
    };
    const onKey = (e: { key?: string }) => {
      if (e.key === "Escape") clearSelection();
    };
    target.addEventListener?.("keydown", onKey);
    return () => target.removeEventListener?.("keydown", onKey);
  }, [selectionActive, batch.archiveOpen, batch.broadcastOpen, contextMenu, clearSelection]);

  const startHostReorder = useCallback(() => {
    clearSelection();
    setReorderingHosts(true);
  }, [clearSelection]);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const dragState = useMemo<DragState>(
    () => ({ drag, dropMark }),
    [drag, dropMark],
  );

  const p = useMemo(() => palette(view.theme.colors), [view.theme]);
  const terminalInTree = useCallback((workspaceKey: string) => workspaceRefs.has(workspaceKey), [workspaceRefs]);

  // A jump to a row: the project opens, the row lights up for a moment and scrolls into view.
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const flashMap = useMemo(
    () => (flashKey ? new Map([[flashKey, true] as const]) : new Map<string, boolean>()),
    [flashKey],
  );
  const sharedFlash = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedFlash.current = shareUnchanged(sharedFlash.current, flashMap, (a, b) => a === b);
  const flashingStore = useKeyedStore(sharedFlash.current);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);
  const reveal = useCallback(
    (projectKey: string, rowKey: string) => {
      if (projectSections) {
        if (!isProjectOpen(projectKey)) toggleProject(projectKey);
        const inactiveKey = `idle:${projectKey}`;
        if (isOlderRoot(rowKey) && !isLevelPinned(rowKey) && rowKey !== activePath.activeNodeKey && !activePath.ancestorNodes.has(rowKey) && !collapse.isGroupOpen(inactiveKey)) {
          collapse.toggleGroup(inactiveKey);
        }
      }
      setFlashKey(rowKey);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlashKey(null), FLASH_MS);
    },
    [projectSections, isProjectOpen, toggleProject, isOlderRoot, isLevelPinned, activePath, collapse.isGroupOpen, collapse.toggleGroup],
  );
  const scrollToRow = useCallback((key: string) => {
    let head: View | null = null;
    for (const byKey of registry.current.values()) {
      head = byKey.get(key)?.head ?? null;
      if (head) break;
    }
    const frame = frameRef.current;
    if (!head || !frame) return;
    head.measureInWindow((_x, y, _w, h) => {
      frame.measureInWindow((_fx, top, _fw, height) => {
        if (height <= 0 || (y >= top && y + h <= top + height)) return;
        const next = Math.max(0, scroll.current.y + (y - top) - height / 3);
        scroll.current.y = next;
        scrollRef.current?.scrollTo({ y: next, animated: true });
      });
    });
  }, []);

  const ctx: Ctx = useMemo(
    () => ({
      view,
      ownHost,
      workspaceLayout,
      openPanel,
      activeSubagent: activeSubagentStore,
      focusedSubagentParentKey,
      focusedSubagentEntryKey,
      hasFocusedSubagentTab,
      hostLabel,
      includesHost,
      lanes: lanesStore,
      branchesBelow: branchesBelowStore,
      projectsGroup: projectsGroupOf,
      isProjectPinned,
      toggleProjectPin,
      p,
      g,
      settings,
      activePath,
      compact: view.layout.compact,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      statusAgentWorkspaces: archive.agentWorkspaces,
      workspaceProject,
      workspaceTerminals: terminalsStore,
      descendantSummary: summaryStore,
      archiveChildCounts: archiveChildCountStore,
      activeArchiveAncestors: activeArchiveAncestorStore,
      activeArchiveWorkspaces: activeArchiveWorkspaceStore,
      soleArchiveChats: soleArchiveChatStore,
      projectSummary: projectSummaryStore,
      backgroundWorkAgentKeys,
      worktrees: worktreesStore,
      retitleAvailable,
      hasPendingPermission,
      subagents,
      isProjectOpen,
      isNodeOpen: collapse.isNodeOpen,
      toggleProject,
      toggleNode: collapse.toggleNode,
      setNodesOpen: collapse.setNodesOpen,
      isGroupOpen: collapse.isGroupOpen,
      toggleGroup: collapse.toggleGroup,
      isLevelPinned,
      toggleLevelPin: collapse.toggleLevelPin,
      isTopPinned,
      setTopPinned: collapse.setTopPinned,
      isChatProject,
      isOlderRoot,
      flashing: flashingStore,
      activityFreezes,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragSessions,
      reordering: false,
      moveProject,
      moveProjectToEdge,
      projectIndex,
      dragMove,
      dragEnd,
      register,
      pressed,
      guard,
      rootGroup,
      selectionActive,
      selectedRows: selectedStore,
      handleRowSelect,
      toggleSelectRow,
      setRowDescriptor,
      openBatchContextMenu,
      archiveRows,
      unreadUnder,
      unreadInProject,
      markRead,
    }),
    [
      view,
      ownHost,
      workspaceLayout,
      openPanel,
      activeSubagentStore,
      focusedSubagentParentKey,
      focusedSubagentEntryKey,
      hasFocusedSubagentTab,
      hostLabel,
      includesHost,
      lanesStore,
      branchesBelowStore,
      projectsGroupOf,
      isProjectPinned,
      toggleProjectPin,
      p,
      g,
      settings,
      activePath,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      archive.agentWorkspaces,
      workspaceProject,
      terminalsStore,
      summaryStore,
      archiveChildCountStore,
      activeArchiveAncestorStore,
      activeArchiveWorkspaceStore,
      soleArchiveChatStore,
      projectSummaryStore,
      backgroundWorkAgentKeys,
      worktreesStore,
      retitleAvailable,
      hasPendingPermission,
      subagents,
      isProjectOpen,
      collapse.isNodeOpen,
      toggleProject,
      collapse.toggleNode,
      collapse.setNodesOpen,
      collapse.isGroupOpen,
      collapse.toggleGroup,
      isLevelPinned,
      collapse.toggleLevelPin,
      isTopPinned,
      collapse.setTopPinned,
      isChatProject,
      isOlderRoot,
      flashingStore,
      activityFreezes,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragSessions,
      moveProject,
      moveProjectToEdge,
      projectIndex,
      dragMove,
      dragEnd,
      register,
      pressed,
      guard,
      rootGroup,
      selectionActive,
      selectedStore,
      handleRowSelect,
      toggleSelectRow,
      setRowDescriptor,
      openBatchContextMenu,
      archiveRows,
      unreadUnder,
      unreadInProject,
      markRead,
    ],
  );



  const pinCtx = useMemo<Ctx>(
    () => ({ ...ctx, g: pinGeometry, inPinnedSection: true }),
    [ctx, pinGeometry],
  );

  const activeWorkspaceKeyForNew = view.active.workspace?.key ?? null;
  const activeProjectKeyForNew = activeWorkspaceKeyForNew ? (workspaceProject.get(activeWorkspaceKeyForNew) ?? null) : null;
  const hostNewWorkspaceProject = useMemo(() => {
    const map = new Map<string, ProjectRef>();
    for (const group of allProjectsByHost) {
      const picked = pickHostNewWorkspaceProject(
        group.items,
        activeProjectKeyForNew,
        (projectKey) => chatProjectKeys.has(projectKey) || isChatProject(projectKey),
      );
      if (picked) map.set(group.key, picked);
    }
    return map;
  }, [allProjectsByHost, activeProjectKeyForNew, chatProjectKeys, isChatProject]);

  return (
    <WorkspaceDetailsProvider hosts={hosts} enabled={settings.rowLayout !== "quiet" && needsWorkspaceDetails(settings.rowDisplay)}>
    <View style={{ flex: 1 }}>
    <TerminalIndexWatcher inTree={terminalInTree} onChange={setWorkspaceTerminals} />
    {!reorderingHosts ? (
      <View style={{ paddingHorizontal: 8, gap: 4 }}>
        <WorkspaceDisplayMenu compact={view.layout.compact} settings={settings} hosts={hosts} hostFilter={hostFilter} disabled={savingSettings || !settingsReady} patch={patch} p={p} />
        <HiddenProjects hidden={filteredHiddenProjects} p={p} />
      </View>
    ) : null}
    <View ref={frameRef} style={{ flex: 1 }} {...listResponder}>
    <DragStateContext.Provider value={dragState}>
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1 }}
      // No text selection: a drag that starts on selected text becomes the browser's own drag of
      // that text, and the pointer events this list needs stop coming.
      // userSelect is a web style React Native's types leave out of ViewStyle.
      contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 12, rowGap: g.sectionGap, userSelect: "none" } as ViewStyle}
      scrollEventThrottle={16}
      onScroll={(e) => {
        scroll.current.y = e.nativeEvent.contentOffset.y;
      }}
      onLayout={(e) => {
        scroll.current.height = e.nativeEvent.layout.height;
      }}
      onContentSizeChange={(_w, h) => {
        scroll.current.content = h;
      }}
    >
      {reorderingHosts ? (
        <ReorderBar
          kind="hosts"
          p={p}
          canReset={settings.hostOrder.length > 0 && !savingSettings && settingsReady}
          onReset={() => { void patch("hostOrder", []); }}
          onDone={() => setReorderingHosts(false)}
        />
      ) : null}
      {!reorderingHosts ? (
        <PinnedSection
          view={view}
          p={p}
          g={pinGeometry}
          ctx={pinCtx}
          pinnedNodes={topPinnedNodes}
          settings={settings}
          includesHost={includesHost}
          resolveRootAgent={resolveRootAgent}
          hasPendingPermission={hasPendingPermission}
          agentWorkspaces={archive.agentWorkspaces}
          onOpenContextMenu={openContextMenu}
          topPins={collapse.state.topPins}
          setTopPinned={collapse.setTopPinned}
          activityFreezes={activityFreezes}
        />
      ) : null}
      {projectSections ? <ProjectList projects={projectBlocks} ctx={ctx} /> : null}
      {sessionSections.map((section) => {
        const { id, rows } = section;
        const hostExpanded = section.kind === "host" && isHostExpanded(id);
        const hostIdx = section.kind === "host" ? hostIds.indexOf(id) : -1;
        const canReorderHost = hostIdx >= 0;
        const newWorkspaceProject = section.kind === "host" ? hostNewWorkspaceProject.get(id) : undefined;
        const showGeneral = section.kind === "host" && !reorderingHosts && settings.showGeneral && id === ownHost && includesHost(id) && hostExpanded;
        const hasBody = !reorderingHosts && (rows.length > 0 || showGeneral);
        return (
          <View key={`${section.kind}:${id}`}>
            <View style={{ marginBottom: hasBody ? g.sectionHeaderGap : 0 }}>
              {section.kind === "host" ? (
                <HostHeader
                  hostId={id}
                  ctx={ctx}
                  expanded={hostExpanded}
                  disabled={reorderingHosts || savingSettings || !settingsReady}
                  onToggle={toggleHost}
                  move={reorderingHosts && canReorderHost ? {
                    canMoveUp: hostIdx > 0 && !savingSettings && settingsReady,
                    canMoveDown: hostIdx < hostIds.length - 1 && !savingSettings && settingsReady,
                    onMove: moveHost,
                  } : undefined}
                  menu={multiHost && !reorderingHosts && canReorderHost ? {
                    canMoveUp: hostIdx > 0 && !savingSettings && settingsReady,
                    canMoveDown: hostIdx < hostIds.length - 1 && !savingSettings && settingsReady,
                    onMove: moveHost,
                    onStartReorder: startHostReorder,
                  } : undefined}
                  onNewWorkspace={newWorkspaceProject ? () => view.navigation.openProject(newWorkspaceProject) : undefined}
                  appearance={resolveHostAppearance(settings.hostAppearance, id)}
                  onEditAppearance={settingsReady ? () => setEditingHostAppearance(id) : undefined}
                />
              ) : (
                <Text accessibilityRole="header" style={{ color: p.muted, fontSize: 12, fontWeight: "600", paddingHorizontal: 8 }}>
                  {td(section.id)}
                </Text>
              )}
            </View>
            {!reorderingHosts ? rows.map(({ node, projectKey }) => (
              <Node
                key={node.key}
                node={node}
                group={rootGroup(projectKey)}
                depth={0}
                place={null}
                trailContinues={EMPTY_LAST_TRAIL.continues}
                trailLast
                ctx={ctx}
              />
            )) : null}
            {showGeneral ? <GeneralPlaceholder chatDir={chatDir} view={view} p={p} g={g} /> : null}
          </View>
        );
      })}
      {!hostSections && settings.showGeneral && (ownHost === null ? hostFilter.size === 0 : includesHost(ownHost)) ? <GeneralPlaceholder chatDir={chatDir} view={view} p={p} g={g} /> : null}
    </ScrollView>
    </DragStateContext.Provider>
    </View>
    {selectionActive && !reorderingHosts ? (
      <BatchActionBar
        count={selection.selected.size}
        totalVisible={visibleRowKeys.length}
        controller={batch}
        onSelectAllVisible={selectAllVisible}
        onClear={clearSelection}
        p={p}
      />
    ) : null}
    <BatchArchiveModal
      open={batch.archiveOpen}
      items={selectedItems}
      initialState={batch.archiveInitialState}
      onClose={closeBatchArchive}
      onArchivedKeys={removeSelectedKeys}
      p={p}
    />
    <BatchBroadcastModal
      open={batch.broadcastOpen}
      items={selectedItems}
      onClose={batch.closeBroadcast}
      p={p}
    />
    <ContextMenuHost
      menu={contextMenu}
      compact={view.layout.compact}
      onClose={closeContextMenu}
      p={p}
    />
    <HostAppearanceModal
      open={editingHostAppearance !== null}
      hostLabel={editingHostAppearance ? (hostLabel(editingHostAppearance) || editingHostAppearance) : ""}
      appearance={resolveHostAppearance(settings.hostAppearance, editingHostAppearance ?? "")}
      themeAppearance={p.dark ? "dark" : "light"}
      p={p}
      onChange={(next) => {
        if (editingHostAppearance) updateHostAppearance(editingHostAppearance, next);
      }}
      onClose={() => setEditingHostAppearance(null)}
    />
    </View>
    </WorkspaceDetailsProvider>
  );
}
