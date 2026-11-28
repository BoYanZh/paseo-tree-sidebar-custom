import { Fragment, createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PanResponder, Pressable, ScrollView, Text, View, type GestureResponderEvent, type ViewStyle } from "react-native";
import {
  useAgent,
  useAgents,
  useHosts,
  usePaseo,
  useProject,
  useProjects,
  useRpc,
  useTranslation,
  useWorkspace,
  useWorkspaces,
  type AgentRef,
  type TerminalRef,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { checkoutKey, worktreeKey, type WorktreeInfo } from "../shared/project-rpc";
import { branchesBelow, buildTree, checkoutLanes, hoistLevelPins, worktreeProjectAliases, type Lane, type ProjectRoot, type ProjectTree, type TreeNode, type TreePointer } from "../shared/tree";
import {
  HOVER_ACTIONS,
  computeGeometry,
  type HoverAction,
  type SidebarGeometry,
  type SidebarSettings,
} from "../shared/sidebar-settings";
import {
  computeActivePath,
  parseTimestampMs,
  sortTreeNodesByMode,
  visibleChildrenForNode,
  visibleRootsForProject,
  type ActivePath,
} from "../shared/sidebar-logic";
import {
  PROJECT_INDICATOR_SEP,
  computeDescendantSummaries,
  computeProjectIndex,
  computeProjectPendingPermissions,
  computeProjectUrgency,
  quantizeActivityMs,
  sameDescendantSummary,
  shareUnchanged,
  shownBranches,
  type AgentStatusEntry,
  type NodeDescendantSummary,
} from "../shared/sidebar-perf";
import { palette, selectionColors, worktreeBadge, worktreeColor, type Palette } from "./look";
import { ProviderMark, StatusMark, WorktreeBadge, WorktreeBar, WorktreeMark, agentBucket, isAgentTurnActive, mostUrgent } from "./marks";
import type { Bucket } from "./look";
import { ChatSection, useChatDir } from "./chat";
import {
  ArchiveModal,
  useArchive,
  type ArchiveTarget,
  NO_EMPTIED,
} from "./archive";
import { RenameModal, renameFallback, useAgentRename, useCarrierRename } from "./rename";
import { runAiRetitle, useRetitleAvailable } from "./retitle";
import { DeleteProjectModal, HiddenProjects, HideProjectModal, useDeleteProject, useHideProject } from "./hide-project";
import { MoveButton, ReorderBar, isPaneDrag, outsideSidebar, useProjectOrder } from "./project-order";
import {
  beginSessionDrag,
  endSessionDrag,
  hasDropZones,
  moveSessionDrag,
  openInPanes,
  type SessionDragPayload,
} from "./panes/drop-bus";
import {
  applyOrder,
  dropIndex,
  move,
  nodesFor,
  orderTree,
  placeAt,
  projectOrderKey,
  rootsGroup,
  sectionByHost,
  upgradeOrder,
  type BlockLayout,
} from "../shared/project-order";
import { sidebarText } from "./sidebar-strings";
import { usePendingPermissions } from "./pending-permissions";
import { stopBackgroundWork, useAgentSubagents, useBackgroundWork, useProviderSubagents, useSeedSubagents, type ProviderSubagents } from "./running-items";
import { useKeyed, useKeyedStore, type KeyedStore } from "./keyed-store";
import {
  capEntries,
  entryDetail,
  entryIcon,
  entryLabel,
  entryTrails,
  isWaitingEntry,
  runningEntries,
  runningOpenByDefault,
  type RunningEntry,
} from "../shared/running-items";
import { ContextMenuArea, ContextMenuHost, type ContextMenuItem, type ContextMenuState } from "./sidebar/context-menu";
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
import { useSidebarCollapse, useSidebarSettingsValues } from "./sidebar/use-sidebar-prefs";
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
import { TerminalIndexWatcher, type TerminalIndex } from "./terminal-index";
import { useWorktrees } from "./worktrees";
import { displayedOrder, hiddenKeySet, isHiddenProject, reorderSection, sectionSaved, visibleProjectBlocks } from "./sidebar-visibility";
import { workspaceCustomTitle, workspaceRowLabel } from "./workspace-naming";

const ROOT = "__root__";
/** How long a row stays highlighted after a jump to it. */
const FLASH_MS = 1800;
const NEVER = () => false;
const EMPTY_KEYS: ReadonlySet<string> = new Set();

/** Where a row sits in the tree: per ancestor column, whether its line continues; and whether
 *  the row is its parent's last child (its elbow ends the line). */
interface Trail {
  readonly continues: readonly boolean[];
  readonly last: boolean;
}
const EMPTY_LAST_TRAIL: Trail = { continues: [], last: true };
const TrailContext = createContext<Trail>(EMPTY_LAST_TRAIL);

/** The group projects are dragged in; sessions are dragged among their parent's children. */
const PROJECTS = "__projects__";
/** The drag group of the projects in one host's section; all projects share one with a single host. */
const projectsGroup = (hostId: string | null) => (hostId === null ? PROJECTS : `${PROJECTS}\u0000${hostId}`);
const isProjectsGroup = (group: string) => group === PROJECTS || group.startsWith(`${PROJECTS}\u0000`);
interface DragTarget {
  readonly group: string;
  readonly key: string;
}
/** The draggable item a row stands for; null for rows that do not move (a new chat row). */
const DragTargetContext = createContext<DragTarget | null>(null);
interface Drag extends DragTarget {
  readonly dy: number;
}
/** Where the dragged item would land: on this item's top or bottom edge. */
interface DropMark extends DragTarget {
  readonly edge: "top" | "bottom";
}
/** Volatile 60fps drag/drop state, kept separate from Ctx so drag moves never invalidate memoized rows. */
interface DragState {
  readonly drag: Drag | null;
  readonly dropMark: DropMark | null;
  readonly paneDrag: DragTarget | null;
}
const EMPTY_DRAG_STATE: DragState = { drag: null, dropMark: null, paneDrag: null };
const DragStateContext = createContext<DragState>(EMPTY_DRAG_STATE);

/** A branch among a row's nested sessions, ready to draw. */
interface BranchBelow {
  readonly label: string;
  /** The worktree's folder for a linked worktree (its color); null for the main checkout. */
  readonly worktreePath: string | null;
  readonly count: number;
}

interface Ctx {
  view: PluginSidebarViewProps;
  /** The host's name, when more than one host is configured (the sidebar is then split by host); else null. */
  hostLabel(hostId: string): string | null;
  /**
   * How a row's checkout (worktree folder and branch) meets the rows drawn right above and below it.
   * Consecutive rows in one checkout form a run: the badge shows on its first row, the color bar runs
   * unbroken to its last. Rows with no badge (or not drawn) have no lane.
   */
  lane(nodeKey: string): Lane | null;
  /**
   * The branches a row's nested sessions work on, most used first, when any differs from the row's
   * own; null otherwise. Drawn under a collapsed row, or one whose nested sessions span several
   * branches (see `BranchesBelow`), so a parent tells them apart without a level of grouping rows.
   */
  branchesBelow(nodeKey: string): readonly BranchBelow[] | null;
  /** The drag group a project header moves in: its host's section, or all projects with one host. */
  projectsGroup(projectKey: string): string;
  p: Palette;
  g: SidebarGeometry;
  settings: SidebarSettings;
  activePath: ActivePath;
  compact: boolean;
  workspaceRefs: ReadonlyMap<string, WorkspaceRef>;
  projectRefs: ReadonlyMap<string, ProjectRef>;
  agentRefs: ReadonlyMap<string, AgentRef>;
  hasPendingPermission(ref: AgentRef): boolean;
  /** Provider sub-agents (Claude Agent/Task/Workflow, Codex sub-threads) per host. */
  subagents: ProviderSubagents;
  agentWorkspace: ReadonlyMap<string, string>;
  workspaceProject: ReadonlyMap<string, string>;
  /** Open terminals and scripts per workspace key; absent when it has none. */
  workspaceTerminals: TerminalIndex;
  /** Aggregated descendant running/active/urgency summaries computed once at top level; rows read
   *  their own key (`useKeyed`) so a status change re-renders only the rows it touches. */
  descendantSummary: KeyedStore<NodeDescendantSummary>;
  /** Projects that contain at least one pending-permission agent (value true), computed once at top level. */
  projectPendingPermissions: KeyedStore<boolean>;
  /** Most urgent workspace indicator per project computed once at top level. */
  projectUrgent: KeyedStore<Bucket>;
  /** Agents that currently have live background work, replacing per-node `useAgent` hooks. */
  backgroundWorkAgentKeys: ReadonlySet<string>;
  /** The git worktree of each session folder on the plugin's own host, keyed by `worktreeKey(hostId, cwd)`;
   *  folders outside git and other hosts' folders are absent. */
  worktrees: ReadonlyMap<string, Extract<WorktreeInfo, { kind: "git" }>>;
  /** Whether AI rename has a title plugin to answer it on a host; computed once at top level. */
  retitleAvailable(hostId: string): boolean;
  isProjectOpen(projectKey: string): boolean;
  isNodeOpen(nodeKey: string, hasChildren: boolean): boolean;
  toggleProject(projectKey: string): void;
  toggleNode(nodeKey: string, hasChildren: boolean): void;
  /** Groups closed by default (a project's idle workspaces); the choice is saved like the rest. */
  isGroupOpen(key: string): boolean;
  toggleGroup(key: string): void;
  /** Pinned within its level: first among its siblings (see `hoistLevelPins`). */
  isLevelPinned(nodeKey: string): boolean;
  toggleLevelPin(nodeKey: string): void;
  /** Pinned to the pinned section: an agent ref key (saved in the sidebar state, #36). */
  isTopPinned(agentKey: string): boolean;
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
  /** The row briefly highlighted after a jump to it (a pointer row's root); null otherwise. */
  flashKey: string | null;
  /** Opens the project, highlights the row and scrolls it into view. */
  reveal(projectKey: string, rowKey: string): void;
  /** Scrolls the list so the row's own line shows, when it is out of view. */
  scrollToRow(key: string): void;
  openContextMenu(title: string, x: number, y: number, items: readonly ContextMenuItem[]): void;
  canDragSessions: boolean;
  /** True while project headers show up/down buttons instead of their rows. */
  reordering: boolean;
  startReorder(): void;
  /** Moves a project one place up (-1) or down (+1). */
  moveProject(key: string, delta: -1 | 1): void;
  /** Each project's place among the projects it can move between (its host's section). */
  projectIndex: ReadonlyMap<string, { index: number; last: number }>;
  /** `dy`: how far the pointer moved since the press; `pageY`: where it is now on the page. */
  dragMove(target: DragTarget, dy: number, pageY: number): void;
  /** Drops the dragged item where it is, or cancels the drag when `dy` is null. */
  dragEnd(target: DragTarget, dy: number | null): void;
  /** Keeps the item's view (its whole block) or its head (its own row) for measuring. */
  register(target: DragTarget, part: "item" | "head", node: View | null): void;
  /** Records the item a press started on, the one a drag would move. */
  pressed(target: DragTarget): void;
  /**
   * Wraps a press handler so it does nothing right after a drag: on the web the pointer's release
   * still ends in a click, which would fold or open whatever the drag started on.
   */
  guard<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void;
  /** The group a project's top rows are ordered in. */
  rootGroup(projectKey: string): string;
  /** A session row says which session it stands for, so dragging it out can carry it. */
  setPayload(key: string, payload: SessionDragPayload | null): void;
  /** True while at least one row is selected or explicit multi-select mode is active. */
  selectionActive: boolean;
  /** True for the copy of a pinned row (and its nested rows) drawn in the pinned section: it folds
   *  on its own, is not dragged, and names its project. */
  pinnedScope: boolean;
  selectedCount: number;
  isSelected(key: string): boolean;
  /** Handles a row click with optional Ctrl/Cmd/Shift modifiers. Returns true if the row should open. */
  handleRowSelect(key: string, modifiers: SelectionModifiers): boolean;
  /** Explicitly toggles one row's selection (e.g. checkbox click or context menu). */
  toggleSelectRow(key: string, enterMode?: boolean): void;
  /** Keeps the latest live descriptor for a rendered row so batch actions always read fresh state. */
  setRowDescriptor(key: string, descriptor: SelectedRowDescriptor | null): void;
  /** Opens the batch context menu when right-clicking a selected row. */
  openBatchContextMenu(x: number, y: number): void;
}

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
const visibleAgent = (a: PluginAgentSnapshot) => !a.background;

export function NestedSidebar(view: PluginSidebarViewProps) {
  const { t } = useTranslation(sidebarText);
  // The free chat folder's workspaces live in the pinned section below, not in the tree.
  const chatDir = useChatDir();
  const pendingPermissions = usePendingPermissions();
  const hasPendingPermission = useCallback(
    (ref: AgentRef) => pendingPermissions.get(ref.hostId)?.has(ref.id) ?? false,
    [pendingPermissions],
  );
  const inTree = useCallback(
    (w: PluginWorkspaceSnapshot) => visibleWorkspace(w) && w.projectRootPath !== chatDir,
    [chatDir],
  );
  // Agents only reach the tree through their workspace, so filtering workspaces is enough.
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
  // Every project, empty ones included: a project whose sessions are all archived keeps its block.
  const projects = useProjects({
    where: (pr) => pr.rootPath !== chatDir,
    orderBy: ["displayName", "asc"],
  });

  const byRoot = useProjects({ where: (pr) => pr.rootPath !== chatDir, groupBy: (pr) => pr.rootPath });
  const ownHost = useOwnHost();
  const agentsByCwd = useAgents({ where: visibleAgent, groupBy: (a) => a.cwd });
  const workspacesByDir = useWorkspaces({ where: inTree, groupBy: (w) => w.directory });
  const ownHostCwds = useMemo(() => {
    if (ownHost === null) return [];
    const set = new Set<string>();
    for (const group of agentsByCwd) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    for (const group of workspacesByDir) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    // Project roots too: a project opened on a linked worktree folder is drawn in its main project.
    for (const group of byRoot) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    return [...set].sort();
  }, [ownHost, agentsByCwd, workspacesByDir, byRoot]);
  const worktrees = useWorktrees({ cwds: ownHostCwds });
  // Projects opened on a linked worktree folder, drawn inside their main checkout's project.
  const projectAlias = useMemo(() => {
    const roots: ProjectRoot[] = [];
    for (const group of byRoot) for (const ref of group.items) roots.push({ key: ref.key, hostId: ref.hostId, rootPath: group.key });
    return worktreeProjectAliases(roots, (hostId, rootPath) => worktrees.get(worktreeKey(hostId, rootPath))?.mainWorktreePath ?? null);
  }, [byRoot, worktrees]);

  const { tree, workspaceRefs, agentRefs, agentWorkspace, workspaceProject } = useMemo(() => {
    const project = index(byProject);
    const creator = index(byCreator);
    const workspace = index(byWorkspace);
    const parent = index(byParent);
    const agentWorkspace = new Map<string, string>();
    for (const [agent, ws] of workspace.owner) if (ws) agentWorkspace.set(agent, ws);
    const workspaceProject = new Map<string, string>();
    for (const [ws, pr] of project.owner) if (pr) workspaceProject.set(ws, projectAlias.get(pr) ?? pr);
    return {
      tree: buildTree({
        workspaces: workspaceOrder.map((r) => r.key),
        agents: agentOrder.map((r) => r.key),
        workspaceProject,
        workspaceParentAgent: creator.owner,
        agentWorkspace,
        agentParent: parent.owner,
      }),
      workspaceRefs: project.refs,
      agentRefs: workspace.refs,
      agentWorkspace,
      workspaceProject,
    };
  }, [workspaceOrder, agentOrder, byProject, byCreator, byWorkspace, byParent, projectAlias]);

  const { settings } = useSidebarSettingsValues();
  const g = useMemo(() => computeGeometry(settings), [settings]);

  // Top-level aggregated status queries replace 7-9 per-row/per-project collection subscriptions.
  const agentsByStatus = useAgents({
    where: visibleAgent,
    groupBy: (a) => {
      const pendingPerm = hasPendingPermission(a.ref);
      return `${agentBucket(a, pendingPerm)}|${isAgentTurnActive(a.status) ? "1" : "0"}|${pendingPerm ? "1" : "0"}`;
    },
  });
  const { descendantSummary, projectPendingPermissions } = useMemo(() => {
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
    const summary = computeDescendantSummaries(tree, statusMap);
    const pendingProjects = computeProjectPendingPermissions(tree, summary, statusMap);
    return { descendantSummary: summary, projectPendingPermissions: pendingProjects };
  }, [tree, agentsByStatus]);
  // Unchanged values keep their object so only the rows whose numbers moved re-render.
  const sharedSummary = useRef<ReadonlyMap<string, NodeDescendantSummary>>(new Map());
  sharedSummary.current = shareUnchanged(sharedSummary.current, descendantSummary, sameDescendantSummary);
  const summaryStore = useKeyedStore(sharedSummary.current);
  const pendingMap = useMemo(
    () => new Map([...projectPendingPermissions].map((key) => [key, true] as const)),
    [projectPendingPermissions],
  );
  const sharedPending = useRef<ReadonlyMap<string, boolean>>(new Map());
  sharedPending.current = shareUnchanged(sharedPending.current, pendingMap, (a, b) => a === b);
  const pendingStore = useKeyedStore(sharedPending.current);

  const workspacesByProjectIndicator = useWorkspaces({
    where: inTree,
    groupBy: (w) => `${w.project.key}${PROJECT_INDICATOR_SEP}${w.indicator}`,
  });
  const projectUrgent = useMemo(
    () =>
      computeProjectUrgency(
        workspacesByProjectIndicator.map((group) => {
          const sep = group.key.lastIndexOf(PROJECT_INDICATOR_SEP);
          const alias = sep > 0 ? projectAlias.get(group.key.slice(0, sep)) : undefined;
          return alias ? { ...group, key: alias + group.key.slice(sep) } : group;
        }),
      ),
    [workspacesByProjectIndicator, projectAlias],
  );
  const sharedUrgent = useRef<ReadonlyMap<string, Bucket>>(new Map());
  sharedUrgent.current = shareUnchanged(sharedUrgent.current, projectUrgent, (a, b) => a === b);
  const urgentStore = useKeyedStore(sharedUrgent.current);

  // Terminals and scripts are not rows: the row that carries their workspace counts them. Only
  // workspaces in the tree count; the watcher re-renders the sidebar only when a chip would change.
  const [workspaceTerminals, setWorkspaceTerminals] = useState<TerminalIndex>(() => new Map());
  // The agent each workspace row stands for: pinned rows open it rather than the workspace.
  const rowAgentByWorkspace = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (nodes: readonly TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === "workspace" && n.agentKey) map.set(n.key, n.agentKey);
        walk(n.children);
      }
    };
    for (const block of tree) walk(block.roots);
    return map;
  }, [tree]);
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
    [],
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
  const order = useProjectOrder();
  const rootOf = useCallback((key: string) => projectRoot.get(key)?.orderKey ?? key, [projectRoot]);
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

  const collapse = useSidebarCollapse(settings.defaultCollapseSubagents);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const canDragSessions = settings.sortMode === "manual";
  const canDragSessionsRef = useRef(canDragSessions);
  canDragSessionsRef.current = canDragSessions;

  // With one host every project is on it, so it goes unsaid. With more, host section headers
  // are shown only when enabled; menus and remove dialogs still name the host to disambiguate.
  const hosts = useHosts();
  const multiHost = hosts.length > 1;
  const hostSections = multiHost && settings.showHostHeaders;
  const hostLabel = useCallback(
    (hostId: string) => (multiHost ? (hosts.find((h) => h.serverId === hostId)?.label || hostId) : null),
    [hosts, multiHost],
  );
  const hostOf = useCallback(
    (projectKey: string) => (hostSections ? (projectRefs.get(projectKey)?.hostId ?? null) : null),
    [hostSections, projectRefs],
  );
  const hiddenKeys = useMemo(() => hiddenKeySet(order.hidden), [order.hidden]);
  // Order keys of hidden projects: their place in the saved order survives reordering the rest.
  const hiddenRoots = useMemo(
    () => new Set(projects.filter((r) => isHiddenProject(r, hiddenKeys)).map((r) => rootOf(r.key))),
    [projects, hiddenKeys, rootOf],
  );

  const nodeMeta = useSidebarIndex({
    inTree,
    visibleAgent,
    sortMode: settings.sortMode,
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
  const baseOrder = useMemo(
    () => displayedOrder(allBlocks.map((b) => rootOf(b.projectKey)), savedOrder),
    [allBlocks, savedOrder, rootOf],
  );
  // Rows pinned within their level go first among their siblings (pin order, or the manual order).
  const levelPinOrder = useMemo(
    () => new Map(collapse.state.levelPins.map((key, i) => [key, i] as const)),
    [collapse.state.levelPins],
  );
  const isLevelPinned = useCallback((key: string) => levelPinOrder.has(key), [levelPinOrder]);
  const topPinSet = useMemo(() => new Set(collapse.state.topPins), [collapse.state.topPins]);
  const isTopPinned = useCallback((key: string) => topPinSet.has(key), [topPinSet]);
  const fullBlocks = useMemo(() => {
    // Hidden from this sidebar (project.hide): by host and id, since ids can repeat across hosts.
    const shown = visibleProjectBlocks(allBlocks, projectRefs, hiddenKeys);
    // Projects follow saved manual order, new ones after it; sessions inside each project follow `settings.sortMode`.
    const ordered = applyOrder(shown, savedOrder, (b) => rootOf(b.projectKey), "last").map((b) => ({
      ...b,
      roots:
        settings.sortMode === "manual"
          ? orderTree(b.roots, rootGroup(b.projectKey), nodeOrders(b.projectKey))
          : sortTreeNodesByMode(b.roots, settings.sortMode, nodeMeta),
    })).map((b) => ({ ...b, roots: hoistLevelPins(b.roots, levelPinOrder, settings.sortMode === "manual") }));
    if (!hostSections) return ordered;
    // Hosts in the app's order, a host it no longer lists last; projects keep their order inside.
    return sectionByHost(ordered, (b) => hostOf(b.projectKey), hosts.map((h) => h.serverId));
  }, [allBlocks, projectRefs, hiddenKeys, savedOrder, rootOf, rootGroup, nodeOrders, hostSections, hosts, hostOf, settings.sortMode, nodeMeta, levelPinOrder]);

  // A project's top row pinned to the pinned section is drawn only there (with its nested rows);
  // nested rows stay under their parent, where the lineage is. `fullBlocks` keeps every row for the
  // pinned section, branch summaries, selection and the active path.
  const isPinnedWorkspace = useCallback((w: PluginWorkspaceSnapshot) => inTree(w) && w.pinnedAt !== null, [inTree]);
  const pinnedWorkspaces = useWorkspaces({ where: settings.showPinnedSection && settings.pinnedLeaveProject ? isPinnedWorkspace : NEVER });
  const blocks = useMemo(() => {
    const agents = settings.showPinnedSection && settings.pinnedLeaveProject ? topPinSet : EMPTY_KEYS;
    if (agents.size === 0 && pinnedWorkspaces.length === 0) return fullBlocks;
    const workspaces = new Set(pinnedWorkspaces.map((r) => r.key));
    const moved = (node: TreeNode) =>
      node.kind === "workspace" ? workspaces.has(node.key) || (node.agentKey !== null && agents.has(node.agentKey)) : agents.has(node.key);
    return fullBlocks.map((b) => {
      const roots = b.roots.filter((node) => !moved(node));
      return roots.length === b.roots.length ? b : { ...b, roots, movedOut: b.roots.length - roots.length };
    });
  }, [fullBlocks, topPinSet, pinnedWorkspaces, settings.showPinnedSection, settings.pinnedLeaveProject]);

  const activePath = useMemo(
    () => computeActivePath(fullBlocks, view.active.workspace?.key ?? null, view.active.agent?.key ?? null),
    [fullBlocks, view.active.workspace?.key, view.active.agent?.key],
  );

  const [reordering, setReordering] = useState(false);
  // A project moves among its own host's projects: a place in another host's section would not show.
  const sectionOf = useCallback(
    (key: string) => blocks.filter((b) => hostOf(b.projectKey) === hostOf(key)),
    [blocks, hostOf],
  );
  const projectIndex = useMemo(() => computeProjectIndex(blocks, hostOf), [blocks, hostOf]);
  const moveProject = useCallback(
    (key: string, delta: -1 | 1) => {
      const shown = sectionOf(key).map((b) => rootOf(b.projectKey));
      const host = hostOf(key);
      order.save(reorderSection(baseOrder, move(shown, sectionSaved(baseOrder, host), rootOf(key), delta), host, hiddenRoots));
    },
    [sectionOf, hostOf, order, baseOrder, rootOf, hiddenRoots],
  );
  const projectsGroupOf = useCallback((projectKey: string) => projectsGroup(hostOf(projectKey)), [hostOf]);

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
  // Pane drag: a session dragged out of the sidebar toward the panes screen. While it lasts the
  // reorder preview is off; the row stays in place, dimmed.
  const payloads = useRef(new Map<string, SessionDragPayload>());
  const setPayload = useCallback((key: string, payload: SessionDragPayload | null) => {
    if (payload) payloads.current.set(key, payload);
    else payloads.current.delete(key);
  }, []);
  const [paneDrag, setPaneDrag] = useState<DragTarget | null>(null);
  const paneMode = useRef(false);
  const frameBox = useRef({ left: 0, right: 0 });
  const measureFrame = useCallback(() => {
    frameRef.current?.measureInWindow((x, _y, w) => {
      frameBox.current = { left: x, right: x + w };
    });
  }, []);
  /** Ends a running pane drag: dropped at the point, or cancelled with null coordinates. */
  const panePayload = useRef<SessionDragPayload | null>(null);
  const endPane = useCallback((at: { x: number; y: number } | null) => {
    if (!paneMode.current) return;
    paneMode.current = false;
    setPaneDrag(null);
    dragEndedAt.current = Date.now();
    const payload = panePayload.current;
    panePayload.current = null;
    endSessionDrag(at?.x ?? null, at?.y ?? null)
      .then((accepted) => {
        // No pane area took it: released outside the sidebar, the panes screen opens with it.
        // Released back inside the sidebar (or cancelled), nothing happens.
        if (!accepted && at && payload && outsideSidebar(at.x, frameBox.current.left, frameBox.current.right)) {
          openInPanes(payload);
        }
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => () => endPane(null), [endPane]);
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
        // Within the dragged project's host section; other hosts' places are left as they are.
        const host = hostOf(target.key);
        const next = placeAt(shown.map(rootOf), sectionSaved(baseOrder, host), rootOf(target.key), land.at);
        order.save(reorderSection(baseOrder, next, host, hiddenRoots));
      } else {
        // Only the children shown now: archived sessions do not come back, so they need no place.
        order.saveNodes(target.group, placeAt(shown, [], target.key, land.at));
      }
    },
    [landing, hostOf, order, baseOrder, rootOf, hiddenRoots, stopTimer],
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
  const pressX = useRef(0);
  const lastX = useRef(0);
  const latestDrag = useRef({ dragMove, dragEnd, endPane });
  latestDrag.current = { dragMove, dragEnd, endPane };
  /** This gesture pulled a row with no chat (a workspace with no agent yet) toward the panes:
   *  said so once, and the rest of the gesture is dropped instead of reordering on release. */
  const noChatDrag = useRef(false);
  const toast = useToast();
  const noChatText = t("panesNoChat");
  const noChatRef = useRef({ toast, noChatText });
  noChatRef.current = { toast, noChatText };
  /** One step of the gesture: a reorder move, or a pane drag once the pointer leaves the sidebar. */
  const step = (target: DragTarget) => {
    const { dragMove, dragEnd, endPane } = latestDrag.current;
    const payload = isProjectsGroup(target.group) ? undefined : payloads.current.get(target.key);
    if (noChatDrag.current) return;
    if (!payload && !isProjectsGroup(target.group) && isPaneDrag({
      x: lastX.current,
      startX: pressX.current,
      left: frameBox.current.left,
      right: frameBox.current.right,
      active: false,
      dropZones: hasDropZones(),
    })) {
      // Nothing to open: put the row back and say why, instead of a drop that silently does nothing.
      noChatDrag.current = true;
      dragEnd(target, null);
      noChatRef.current.toast.show(noChatRef.current.noChatText);
      return;
    }
    if (payload) {
      const toward = isPaneDrag({
        x: lastX.current,
        startX: pressX.current,
        left: frameBox.current.left,
        right: frameBox.current.right,
        active: paneMode.current,
        dropZones: hasDropZones(),
      });
      if (toward && !paneMode.current) {
        // Back to place, no reorder on release; the panes screen takes the gesture from here.
        dragEnd(target, null);
        paneMode.current = true;
        panePayload.current = payload;
        setPaneDrag(target);
        beginSessionDrag(payload);
      } else if (!toward && paneMode.current) {
        endPane(null);
      }
      if (paneMode.current) {
        moveSessionDrag(lastX.current, lastY.current);
        return;
      }
    }
    dragMove(target, lastY.current - pressY.current, lastY.current);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  const measureFrameRef = useRef(measureFrame);
  measureFrameRef.current = measureFrame;
  const listResponder = useMemo(
    () =>
      PanResponder.create({
        // Runs first on every press in the list (capture goes from the top down), before a row
        // records itself, so a press outside any row leaves nothing to drag.
        onStartShouldSetPanResponderCapture: (e) => {
          pressedRef.current = null;
          pressY.current = lastY.current = e.nativeEvent.pageY;
          pressX.current = lastX.current = e.nativeEvent.pageX;
          measureFrameRef.current();
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_, gesture) => {
          const target = pressedRef.current;
          if (compactRef.current || target === null) return false;
          const isProject = isProjectsGroup(target.group);
          if (Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx)) {
            return isProject || canDragSessionsRef.current;
          }
          // A sideways start on a session can only be a pull toward the panes.
          return !isProject && Math.abs(gesture.dx) > 6;
        },
        onPanResponderGrant: (e) => {
          lastY.current = e.nativeEvent.pageY;
          lastX.current = e.nativeEvent.pageX;
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderMove: (e) => {
          lastY.current = e.nativeEvent.pageY;
          lastX.current = e.nativeEvent.pageX;
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderRelease: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          if (noChatDrag.current) {
            noChatDrag.current = false;
            return;
          }
          if (paneMode.current) {
            latestDrag.current.endPane({ x: lastX.current, y: lastY.current });
            return;
          }
          // The release lands where the last move left the pointer.
          if (target) latestDrag.current.dragEnd(target, lastY.current - pressY.current);
        },
        onPanResponderTerminate: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          if (noChatDrag.current) {
            noChatDrag.current = false;
            return;
          }
          if (paneMode.current) {
            latestDrag.current.endPane(null);
            return;
          }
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
    (title: string, x: number, y: number, items: readonly ContextMenuItem[]) => {
      setContextMenu({ title, x, y, items });
    },
    [],
  );

  const subagents = useProviderSubagents(settings.showRunningItems);
  // Opening a session counts as seeing its failed sub-agents.
  const activeAgentRef = view.active.agent ?? null;
  const acknowledge = subagents.acknowledge;
  useEffect(() => {
    if (activeAgentRef) acknowledge(activeAgentRef);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAgentRef?.key, subagents.byHost]);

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
    for (const block of blocks) {
      if (!isProjectOpen(block.projectKey)) continue;
      collectCollapsed(block.roots);
      for (const [key, lane] of checkoutLanes(block.roots, collapsedNodes, rowWorktree)) all.set(key, lane);
    }
    return all;
  }, [blocks, isProjectOpen, collapse, rowWorktree]);
  const lane = useCallback((nodeKey: string) => lanes.get(nodeKey) ?? null, [lanes]);
  const summaries = useMemo(() => {
    const byKey = new Map<string, { label: string; worktreePath: string | null }>();
    for (const b of rowBranches.values()) byKey.set(b.key, b);
    const all = new Map<string, BranchBelow[]>();
    for (const block of fullBlocks) {
      for (const [node, counts] of branchesBelow(block.roots, (key) => rowBranches.get(key)?.key ?? null)) {
        all.set(node, counts.map(({ key, count }) => ({ ...byKey.get(key)!, count })));
      }
    }
    return all;
  }, [fullBlocks, rowBranches]);
  const branchesBelowOf = useCallback((nodeKey: string) => summaries.get(nodeKey) ?? null, [summaries]);

  const { t: te } = useTranslation(extText);
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const rowDescriptorsRef = useRef(new Map<string, SelectedRowDescriptor>());
  const [descriptorTick, setDescriptorTick] = useState(0);

  const visibleRowKeys = useMemo(
    () =>
      reordering
        ? []
        : flattenVisibleRowKeys(
            blocks,
            isProjectOpen,
            collapse.isNodeOpen,
            activePath,
            settings.keepActiveVisibleWhenCollapsed,
          ),
    [reordering, blocks, isProjectOpen, collapse.isNodeOpen, activePath, settings.keepActiveVisibleWhenCollapsed],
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
    for (const block of fullBlocks) collect(block.roots);
    return keys;
  }, [fullBlocks]);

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

  const isSelected = useCallback((key: string) => selection.selected.has(key), [selection.selected]);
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

  const startReorder = useCallback(() => {
    clearSelection();
    setReordering(true);
  }, [clearSelection]);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const dragState = useMemo<DragState>(
    () => ({ drag, dropMark, paneDrag }),
    [drag, dropMark, paneDrag],
  );

  const p = useMemo(() => palette(view.theme.colors), [view.theme]);
  const selectedCount = selection.selected.size;
  const terminalInTree = useCallback((workspaceKey: string) => workspaceRefs.has(workspaceKey), [workspaceRefs]);

  // A jump to a row: the project opens, the row lights up for a moment and scrolls into view.
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);
  const reveal = useCallback(
    (projectKey: string, rowKey: string) => {
      if (!isProjectOpen(projectKey)) toggleProject(projectKey);
      setFlashKey(rowKey);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlashKey(null), FLASH_MS);
    },
    [isProjectOpen, toggleProject],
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
      hostLabel,
      lane,
      branchesBelow: branchesBelowOf,
      projectsGroup: projectsGroupOf,
      p,
      g,
      settings,
      activePath,
      compact: view.layout.compact,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      workspaceProject,
      workspaceTerminals,
      descendantSummary: summaryStore,
      projectPendingPermissions: pendingStore,
      projectUrgent: urgentStore,
      backgroundWorkAgentKeys,
      worktrees,
      retitleAvailable,
      hasPendingPermission,
      subagents,
      isProjectOpen,
      isNodeOpen: collapse.isNodeOpen,
      toggleProject,
      toggleNode: collapse.toggleNode,
      isGroupOpen: collapse.isGroupOpen,
      toggleGroup: collapse.toggleGroup,
      isLevelPinned,
      toggleLevelPin: collapse.toggleLevelPin,
      isTopPinned,
      setTopPinned: collapse.setTopPinned,
      flashKey,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragSessions,
      reordering,
      startReorder,
      moveProject,
      projectIndex,
      dragMove,
      dragEnd,
      register,
      pressed,
      guard,
      rootGroup,
      setPayload,
      selectionActive,
      pinnedScope: false,
      selectedCount,
      isSelected,
      handleRowSelect,
      toggleSelectRow,
      setRowDescriptor,
      openBatchContextMenu,
    }),
    [
      view,
      hostLabel,
      lane,
      branchesBelowOf,
      projectsGroupOf,
      p,
      g,
      settings,
      activePath,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      workspaceProject,
      workspaceTerminals,
      summaryStore,
      pendingStore,
      urgentStore,
      backgroundWorkAgentKeys,
      worktrees,
      retitleAvailable,
      hasPendingPermission,
      subagents,
      isProjectOpen,
      collapse.isNodeOpen,
      toggleProject,
      collapse.toggleNode,
      collapse.isGroupOpen,
      collapse.toggleGroup,
      isLevelPinned,
      collapse.toggleLevelPin,
      isTopPinned,
      collapse.setTopPinned,
      flashKey,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragSessions,
      reordering,
      startReorder,
      moveProject,
      projectIndex,
      dragMove,
      dragEnd,
      register,
      pressed,
      guard,
      rootGroup,
      setPayload,
      selectionActive,
      selectedCount,
      isSelected,
      handleRowSelect,
      toggleSelectRow,
      setRowDescriptor,
      openBatchContextMenu,
    ],
  );

  // Pinned rows are the tree's own rows, drawn again in the pinned section. They fold on their
  // own (a saved group per row), are not dragged or measured, and leave the project's copy to
  // carry the row's drag payload, selection details and jump highlight.
  const pinnedCtx: Ctx = useMemo(() => {
    const step = settings.indentStep;
    return {
      ...ctx,
      pinnedScope: true,
      g: { ...ctx.g, slotX: (depth: number) => ctx.g.slotX(depth) - step, connectorX: (column: number) => ctx.g.connectorX(column) - step },
      lane: () => null,
      isNodeOpen: (key: string) => ctx.isGroupOpen(`pin:${key}`),
      toggleNode: (key: string) => ctx.toggleGroup(`pin:${key}`),
      canDragSessions: false,
      register: () => {},
      pressed: () => {},
      setPayload: () => {},
      setRowDescriptor: () => {},
      flashKey: null,
    };
  }, [ctx, settings.indentStep]);
  const nodeByKey = useMemo(() => {
    const map = new Map<string, TreeNode>();
    const walk = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        map.set(node.key, node);
        walk(node.children);
      }
    };
    for (const block of fullBlocks) walk(block.roots);
    return map;
  }, [fullBlocks]);
  const renderPinnedTreeRow = useCallback(
    (nodeKey: string) => {
      const node = nodeByKey.get(nodeKey);
      return node ? <PinnedTreeRow key={`pin:${nodeKey}`} node={node} ctx={pinnedCtx} /> : null;
    },
    [nodeByKey, pinnedCtx],
  );

  return (
    <View style={{ flex: 1 }}>
    <TerminalIndexWatcher inTree={terminalInTree} onChange={setWorkspaceTerminals} />
    <View ref={frameRef} style={{ flex: 1 }} {...listResponder}>
    <DragStateContext.Provider value={dragState}>
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1 }}
      // No text selection: a drag that starts on selected text becomes the browser's own drag of
      // that text, and the pointer events this list needs stop coming.
      // userSelect is a web style React Native's types leave out of ViewStyle.
      contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 12, userSelect: "none" } as ViewStyle}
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
      {reordering ? (
        <ReorderBar
          p={p}
          canReset={order.saved.length > 0}
          onReset={() => order.save([])}
          onDone={() => setReordering(false)}
        />
      ) : null}
      {!reordering ? (
        <PinnedSection
          view={view}
          chatDir={chatDir}
          p={p}
          g={g}
          settings={settings}
          resolveRootAgent={resolveRootAgent}
          hasPendingPermission={hasPendingPermission}
          onOpenContextMenu={openContextMenu}
          renderTreeRow={renderPinnedTreeRow}
          topPins={collapse.state.topPins}
          setTopPinned={collapse.setTopPinned}
        />
      ) : null}
      {blocks.map((project, i) => {
        const host = hostOf(project.projectKey);
        const first = host !== null && (i === 0 || hostOf(blocks[i - 1].projectKey) !== host);
        return (
          <Fragment key={project.projectKey}>
            {first ? <HostHeader hostId={host} first={i === 0} ctx={ctx} /> : null}
            <ProjectBlock project={project} ctx={ctx} />
          </Fragment>
        );
      })}
      {reordering ? null : <HiddenProjects hidden={order.hidden} p={p} />}
    </ScrollView>
    </DragStateContext.Provider>
    </View>
    {selectionActive && !reordering ? (
      <BatchActionBar
        count={selection.selected.size}
        totalVisible={visibleRowKeys.length}
        controller={batch}
        onSelectAllVisible={selectAllVisible}
        onClear={clearSelection}
        p={p}
      />
    ) : null}
    <ChatSection view={view} p={p} chatDir={chatDir} />
    <BatchArchiveModal
      open={batch.archiveOpen}
      items={selectedItems}
      onClose={batch.closeArchive}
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
    </View>
  );
}

/** The head of one host's section, shown when more than one host is configured. */
const HostHeader = memo(function HostHeader({ hostId, first, ctx }: { hostId: string; first: boolean; ctx: Ctx }) {
  const status = useHosts().find((h) => h.serverId === hostId)?.status;
  const label = ctx.hostLabel(hostId) ?? hostId;
  const { p, g } = ctx;
  return (
    <View
      accessibilityRole="header"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: 8,
        paddingRight: 8,
        marginTop: first ? 6 : g.projectBlockGap,
        marginBottom: 4,
        opacity: status === "online" ? 1 : 0.6,
      }}
    >
      <Icon name="Server" size={12} color={p.muted} />
      <Text numberOfLines={1} selectable={false} style={{ flex: 1, color: p.muted, fontSize: 11, fontWeight: "600", letterSpacing: 0.4 }}>
        {label}
      </Text>
    </View>
  );
});

/** A project: its header, then its rows on the indented rail; an empty project offers a new chat. */
const ProjectBlock = memo(function ProjectBlock({ project, ctx }: { project: ProjectTree & { readonly movedOut?: number }; ctx: Ctx }) {
  const ref = ctx.projectRefs.get(project.projectKey);
  // While reordering only the headers show, so the whole list fits and moves read clearly.
  const open = !ctx.reordering && ctx.isProjectOpen(project.projectKey);
  const { p, g } = ctx;
  const pointers = !ctx.reordering && open ? (project.pointers ?? NO_POINTERS) : NO_POINTERS;
  const idle = !ctx.reordering && open ? (project.idle ?? NO_NODES) : NO_NODES;
  const idleKey = `idle:${project.projectKey}`;
  const idleOpen = ctx.isGroupOpen(idleKey);
  // Rows moved to the pinned section still belong here: the project is not empty for them.
  const empty = project.roots.length === 0 && (project.pointers?.length ?? 0) === 0 && !project.movedOut;
  const visibleRoots = ctx.reordering
    ? []
    : visibleRootsForProject(project, open, ctx.activePath, ctx.settings.keepActiveVisibleWhenCollapsed);
  const hasVisibleBody = visibleRoots.length > 0 || pointers.length > 0 || idle.length > 0 || (open && empty);
  const projectsGroup = ctx.projectsGroup(project.projectKey);
  const target = useMemo(() => ({ group: projectsGroup, key: project.projectKey }), [projectsGroup, project.projectKey]);
  const group = ctx.rootGroup(project.projectKey);
  const projectPending = useKeyed(ctx.projectPendingPermissions, project.projectKey) ?? false;
  const hasPendingPermission = !open && projectPending;
  if (!ref) return null;
  return (
    <DragItem target={target} inset={0} paddingBottom={hasVisibleBody ? g.projectBlockGap : 2} ctx={ctx}>
      <DragTargetContext.Provider value={target}>
        <ProjectRow reference={ref} open={open} hasPendingPermission={hasPendingPermission} ctx={ctx} />
      </DragTargetContext.Provider>
      {hasVisibleBody ? (
        // The project's line leaves its chevron and runs down to the first row.
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: g.x0 - 0.5,
            // From just under the chevron (centred in the header) to the first row's top.
            top: g.rowMinHeight / 2 + 8,
            height: Math.max(0, g.rowMinHeight / 2 - 8 + g.projectGapBelow + 2),
            width: 1,
            backgroundColor: p.guide,
          }}
        />
      ) : null}
      {open && empty ? (
        <TrailContext.Provider value={EMPTY_LAST_TRAIL}>
          <StartChatRow reference={ref} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {visibleRoots.map((node, i) => (
        <Node
          key={node.key}
          node={node}
          group={group}
          depth={0}
          place={null}
          trailContinues={EMPTY_LAST_TRAIL.continues}
          trailLast={i === visibleRoots.length - 1 && pointers.length === 0 && idle.length === 0}
          ctx={ctx}
        />
      ))}
      {pointers.map((pointer, i) => (
        <TrailContext.Provider key={pointer.key} value={i === pointers.length - 1 && idle.length === 0 ? EMPTY_LAST_TRAIL : EMPTY_MID_TRAIL}>
          <PointerRow pointer={pointer} projectKey={project.projectKey} ctx={ctx} />
        </TrailContext.Provider>
      ))}
      {idle.length > 0 ? (
        <TrailContext.Provider value={EMPTY_LAST_TRAIL}>
          <IdleGroupRow count={idle.length} open={idleOpen} onPress={() => ctx.toggleGroup(idleKey)} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {idle.length > 0 && idleOpen
        ? idle.map((node, i) => (
            <Node
              key={node.key}
              node={node}
              group={`idle:${project.projectKey}`}
              depth={1}
              place={null}
              trailContinues={IDLE_CONTINUES}
              trailLast={i === idle.length - 1}
              ctx={ctx}
            />
          ))
        : null}
    </DragItem>
  );
});

const NO_POINTERS: readonly TreePointer[] = [];
const NO_NODES: readonly TreeNode[] = [];
const IDLE_CONTINUES: readonly boolean[] = [false];

/** Folds the project's empty workspaces no agent claims; closed by default. */
function IdleGroupRow({ count, open, onPress, ctx }: { count: number; open: boolean; onPress(): void; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  const label = t("idleWorkspaces", { n: count });
  return (
    <Row depth={0} active={false} label={label} onPress={onPress} ctx={ctx}>
      {(hovered) => (
        <>
          <Glyph name={open ? "ChevronDown" : "ChevronRight"} ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
            {label}
          </Text>
        </>
      )}
    </Row>
  );
}

/** Counts of a workspace's open terminals and scripts; each opens the first of its kind. */
function TerminalChips({ workspaceKey, ctx }: { workspaceKey: string; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const entry = ctx.workspaceTerminals.get(workspaceKey);
  if (!entry) return null;
  const chip = (refs: readonly TerminalRef[], icon: string, label: string) =>
    refs.length > 0 ? (
      <Pressable
        key={icon}
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={4}
        onPress={() => ctx.view.navigation.openTerminal(refs[0])}
        style={{ flexDirection: "row", alignItems: "center", gap: 2, height: ctx.g.titleLine }}
      >
        <Icon name={icon} size={11} color={ctx.p.muted} />
        <Text style={{ fontSize: 11, color: ctx.p.muted, fontVariant: ["tabular-nums"] }}>{refs.length}</Text>
      </Pressable>
    ) : null;
  return (
    <>
      {chip(entry.scripts, "Play", t("scriptsOpen", { n: entry.scripts.length }))}
      {chip(entry.terminals, "SquareTerminal", t("terminalsOpen", { n: entry.terminals.length }))}
    </>
  );
}
const EMPTY_MID_TRAIL: Trail = { continues: [], last: false };

/**
 * Stands in a project for its sessions that sit under another project's row (they follow the
 * session that started them). Pressing it jumps to that row; its chevron lists the sessions here.
 */
function PointerRow({ pointer, projectKey, ctx }: { pointer: TreePointer; projectKey: string; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  const rootRef = pointer.rootAgent ? ctx.agentRefs.get(pointer.rootAgent) : undefined;
  const agentLabel = useAgent(rootRef ?? pointer.rootAgent ?? "", (a) => a.title ?? a.provider) ?? "";
  // Named as its row shows it: a workspace row reads its workspace title first.
  const rootWorkspace = ctx.workspaceRefs.get(pointer.rootKey);
  const workspaceTitle = useWorkspace(rootWorkspace ?? "", (w) => workspaceCustomTitle(w)) ?? null;
  const rootLabel = workspaceTitle || agentLabel;
  const projectRef = ctx.projectRefs.get(pointer.rootProject);
  const label = t("pointerRow", { n: pointer.agents.length, root: rootLabel });
  const listKey = `${pointer.key}\u0000${projectKey}`;
  const open = ctx.isGroupOpen(listKey);
  const trail = useContext(TrailContext);
  return (
    <>
      <Row depth={0} active={false} label={label} onPress={() => ctx.reveal(pointer.rootProject, pointer.rootKey)} ctx={ctx}>
        {(hovered) => (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              accessibilityLabel={t(open ? "pointerHide" : "pointerShow")}
              hitSlop={6}
              onPress={(e) => {
                e.stopPropagation();
                ctx.guard(() => ctx.toggleGroup(listKey))();
              }}
            >
              <Glyph name={open ? "ChevronDown" : "CornerUpRight"} ctx={ctx} />
            </Pressable>
            <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
              {t("pointerCount", { n: pointer.agents.length })}
              {projectRef ? <ProjectName reference={projectRef} /> : null}
              {rootLabel ? ` · ${rootLabel}` : ""}
            </Text>
          </>
        )}
      </Row>
      {open
        ? pointer.agents.map((agentKey, i) => (
            <TrailContext.Provider
              key={agentKey}
              value={{ continues: [...trail.continues, !trail.last], last: i === pointer.agents.length - 1 }}
            >
              <PointedAgentRow agentKey={agentKey} ctx={ctx} />
            </TrailContext.Provider>
          ))
        : null}
    </>
  );
}

/** One session a pointer row lists: opens it, which also shows it under its root. */
function PointedAgentRow({ agentKey, ctx }: { agentKey: string; ctx: Ctx }) {
  const { p } = ctx;
  const reference = ctx.agentRefs.get(agentKey);
  const agent = useAgent(reference ?? agentKey, (a) => ({
    title: a.title,
    provider: a.provider,
    status: a.status,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
  }));
  const title = agent?.title || agent?.provider || agentKey;
  const active = ctx.view.active.agent?.key === agentKey;
  return (
    <Row depth={1} active={active} label={title} onPress={() => (reference ? ctx.view.navigation.openAgent(reference) : undefined)} ctx={ctx}>
      {(hovered) => (
        <>
          {agent ? <ProviderMark provider={agent.provider} p={p} /> : null}
          <Text numberOfLines={1} style={titleStyle(ctx, hovered, active)}>
            {title}
          </Text>
          {agent && reference ? <StatusMark bucket={agentBucket(agent, ctx.hasPendingPermission(reference))} p={p} /> : null}
        </>
      )}
    </Row>
  );
}

/** A project's display name, inline in a surrounding text. */
function ProjectName({ reference }: { reference: ProjectRef }) {
  const name = useProject(reference, (pr) => pr.displayName);
  return <>{name ?? ""}</>;
}

/** Names the project a session runs in when it is not its parent's. */
function ForeignProjectChip({ projectKey, ctx }: { projectKey: string; ctx: Ctx }) {
  const reference = ctx.projectRefs.get(projectKey);
  if (!reference) return null;
  return (
    <Text numberOfLines={1} style={{ fontSize: 11, color: ctx.p.muted, flexShrink: 1 }}>
      <ProjectName reference={reference} />
    </Text>
  );
}

/** The one row of a project with no sessions: opens Paseo's new workspace screen for it. */
function StartChatRow({ reference, ctx }: { reference: ProjectRef; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  return (
    <Row depth={0} active={false} label={t("startChat")} onPress={() => ctx.view.navigation.openProject(reference)} ctx={ctx}>
      {(hovered) => (
        <>
          <Glyph name="SquarePen" ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
            {t("startChat")}
          </Text>
        </>
      )}
    </Row>
  );
}

/** `place`: the workspace the parent row lives in, so a row names its own only when it differs. */
const Node = memo(function Node({
  node,
  group,
  depth,
  place,
  trailContinues,
  trailLast,
  ctx,
}: {
  node: TreeNode;
  /** The group it is dragged in: its parent's key, or its project's for a top row. */
  group: string;
  depth: number;
  place: string | null;
  trailContinues: readonly boolean[];
  trailLast: boolean;
  ctx: Ctx;
}) {
  const hasChildren = node.children.length > 0;
  const open = ctx.isNodeOpen(node.key, hasChildren);
  const visibleChildren = visibleChildrenForNode(
    node,
    open,
    ctx.activePath,
    ctx.settings.keepActiveVisibleWhenCollapsed,
  );
  const lane = ctx.lane(node.key);
  const here = node.kind === "workspace" ? node.key : (ctx.agentWorkspace.get(node.key) ?? place);
  const trail = useMemo<Trail>(() => ({ continues: trailContinues, last: trailLast }), [trailContinues, trailLast]);
  const childContinues = useMemo(() => [...trailContinues, !trailLast], [trailContinues, trailLast]);
  const target = useMemo(() => ({ group, key: node.key }), [group, node.key]);
  const runningRef = node.kind === "agent" ? ctx.agentRefs.get(node.key) : node.agentKey ? ctx.agentRefs.get(node.agentKey) : undefined;
  const running = useRunning(runningRef ?? null, ctx);
  const [showAllRunning, setShowAllRunning] = useState(false);
  // A row with nested sessions folds its running work with them. A row without folds it on its
  // own: open by default while something works, folded when it only waits (a heartbeat).
  const runningKeys = runningFoldKeys(node.key, ctx.pinnedScope);
  const runningDefault = runningOpenByDefault(running);
  const runningOpen = runningDefault ? !ctx.isGroupOpen(runningKeys.closed) : ctx.isGroupOpen(runningKeys.opened);
  const toggleRunning = useCallback(
    () => ctx.toggleGroup(runningDefault ? runningKeys.closed : runningKeys.opened),
    [ctx, runningDefault, runningKeys.closed, runningKeys.opened],
  );
  const runningShown = running.length > 0 && (hasChildren ? open : runningOpen);
  const capped = showAllRunning ? { visible: running, hidden: 0 } : capEntries(running, ctx.settings.maxRunningRows);
  const runningTrails = runningShown ? entryTrails(capped.visible, capped.hidden > 0 || visibleChildren.length > 0) : [];
  const runningBadge = useMemo<RunningBadge | null>(
    () =>
      running.length > 0
        ? {
            count: running.length,
            active: running.filter((e) => !isWaitingEntry(e) && !(e.type === "subagent" && e.subagent.status === "failed")).length,
            failedCount: running.filter((e) => e.type === "subagent" && e.subagent.status === "failed").length,
            open: runningShown,
            toggle: hasChildren ? () => ctx.toggleNode(node.key, true) : toggleRunning,
          }
        : null,
    [running, runningShown, hasChildren, toggleRunning, ctx, node.key],
  );
  // The row and everything under it move as one.
  return (
    <DragItem target={target} inset={ctx.g.slotX(depth) - 6} ctx={ctx}>
      <TrailContext.Provider value={trail}>
        <DragTargetContext.Provider value={target}>
          {node.kind === "workspace" ? (
            <WorkspaceRow node={node} depth={depth} open={open} lane={lane} runningBadge={runningBadge} ctx={ctx} />
          ) : (
            <AgentRow node={node} depth={depth} open={open} away={here !== place ? here : null} lane={lane} runningBadge={runningBadge} ctx={ctx} />
          )}
        </DragTargetContext.Provider>
      </TrailContext.Provider>
      {runningShown && runningRef
        ? capped.visible.map((entry, i) => (
            <TrailContext.Provider
              key={entry.key}
              value={{ continues: [...childContinues, ...runningTrails[i].continues], last: runningTrails[i].last }}
            >
              <RunningRow entry={entry} parent={runningRef} depth={depth + 1 + entry.depth} ctx={ctx} />
            </TrailContext.Provider>
          ))
        : null}
      {runningShown && capped.hidden > 0 ? (
        <TrailContext.Provider value={{ continues: childContinues, last: visibleChildren.length === 0 }}>
          <RunningMoreRow hidden={capped.hidden} depth={depth + 1} onPress={() => setShowAllRunning(true)} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {visibleChildren.map((child, i) => (
        <Node
          key={child.key}
          node={child}
          group={node.key}
          depth={depth + 1}
          place={here}
          trailContinues={childContinues}
          trailLast={i === visibleChildren.length - 1}
          ctx={ctx}
        />
      ))}
    </DragItem>
  );
});

/** A pinned row from the tree, with the rows under it, in the pinned section (see `pinnedCtx`). */
function PinnedTreeRow({ node, ctx }: { node: TreeNode; ctx: Ctx }) {
  return (
    <Node
      node={node}
      group={PINNED_GROUP}
      depth={0}
      place={null}
      trailContinues={EMPTY_LAST_TRAIL.continues}
      trailLast
      ctx={ctx}
    />
  );
}
const PINNED_GROUP = "pinned";

/** In the pinned section a leaf row names its project, as a row there stands outside its project. */
function PinnedProjectChip({ node, depth, ctx }: { node: TreeNode; depth: number; ctx: Ctx }) {
  if (!ctx.pinnedScope || depth > 0 || node.children.length > 0) return null;
  const workspace = node.kind === "workspace" ? node.key : ctx.agentWorkspace.get(node.key);
  const project = workspace ? ctx.workspaceProject.get(workspace) : undefined;
  return project ? (
    <View style={{ height: ctx.g.titleLine, justifyContent: "center", maxWidth: 84 }}>
      <ForeignProjectChip projectKey={project} ctx={ctx} />
    </View>
  ) : null;
}

/**
 * Something that can be dragged among its siblings: a project with its rows, or a row with the
 * rows under it. Reports where it sits, follows the pointer while dragged, and shows the drop
 * line when the dragged item would land next to it.
 */
function DragItem({
  target,
  inset,
  paddingBottom,
  ctx,
  children,
}: {
  target: DragTarget;
  /** Where the drop line starts, so it lines up with the item's own indent. */
  inset: number;
  paddingBottom?: number;
  ctx: Ctx;
  children: ReactNode;
}) {
  const { register } = ctx;
  const { drag, dropMark } = useContext(DragStateContext);
  const ref = useCallback((node: View | null) => register(target, "item", node), [register, target]);
  const same = (t: DragTarget | null) => t !== null && t.group === target.group && t.key === target.key;
  const dragged = same(drag) ? drag : null;
  const mark = same(dropMark) ? dropMark!.edge : null;
  return (
    <View
      ref={ref}
      style={{
        paddingBottom,
        // The dragged item follows the pointer above the others.
        ...(dragged
          ? {
              transform: [{ translateY: dragged.dy }],
              zIndex: 10,
              opacity: 0.85,
              borderRadius: 8,
              backgroundColor: ctx.p.background,
            }
          : null),
      }}
    >
      {children}
      {mark ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: Math.max(0, inset),
            right: 4,
            [mark]: -1,
            height: 2,
            borderRadius: 1,
            backgroundColor: ctx.p.foreground,
          }}
        />
      ) : null}
    </View>
  );
}

// ── Row chrome ─────────────────────────────────────────────────────────

/** Tree connectors: ancestor lines that continue past this row, then this row's elbow. */
const Connectors = memo(function Connectors({ ctx }: { ctx: Ctx }) {
  const { continues, last } = useContext(TrailContext);
  const color = ctx.p.guide;
  const { g } = ctx;
  const own = g.clampedDepth(continues.length);
  // A pinned top row has no project header above it to connect to.
  if (ctx.pinnedScope && continues.length === 0) return null;
  const x = (column: number) => g.connectorX(column) - 0.5;
  // The elbow reaches to just short of the row's leading slot.
  const tick = Math.max(4, g.slotX(own) - g.connectorX(own) - 2);
  // Deduplicate clamped ancestor columns when depth exceeds maxIndentDepth.
  const ancestorCols = new Set<number>();
  for (let i = 0; i < continues.length; i++) {
    if (continues[i]) {
      const col = Math.min(i, g.maxIndentDepth);
      if (col < own) ancestorCols.add(col);
    }
  }
  return (
    <>
      {[...ancestorCols].map((column) => (
        <View
          key={column}
          pointerEvents="none"
          style={{ position: "absolute", left: x(column), top: -2, bottom: -2, width: 1, backgroundColor: color }}
        />
      ))}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: x(own),
          top: -2,
          width: 1,
          backgroundColor: color,
          ...(last ? { height: g.elbowY + 2.5 } : { bottom: -2 }),
        }}
      />
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: x(own),
          top: g.elbowY - 0.5,
          width: tick,
          height: 1,
          backgroundColor: color,
        }}
      />
    </>
  );
});

function readSelectionModifiers(event?: GestureResponderEvent): SelectionModifiers {
  const native = event?.nativeEvent as
    | { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }
    | undefined;
  return {
    ctrlOrMeta: Boolean(native?.ctrlKey || native?.metaKey),
    shift: Boolean(native?.shiftKey),
  };
}

function Row({
  depth,
  active,
  selected = false,
  onToggleSelect,
  label,
  onPress,
  onLongPress,
  onContextMenu,
  ctx,
  children,
}: {
  depth: number;
  active: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  label: string;
  onPress(event?: GestureResponderEvent): void;
  onLongPress?: () => void;
  onContextMenu?: (x: number, y: number) => void;
  ctx: Ctx;
  children: (hovered: boolean) => ReactNode;
}) {
  // pointerenter/leave ignore moves between the row and the controls inside it, so the row
  // stays hovered while the pointer is on its archive button or chevron and back again.
  const [hovered, setHovered] = useState(false);
  const { p, g, settings } = ctx;
  const sel = selectionColors(p, settings.selectionStyle);
  const target = useContext(DragTargetContext);
  const { paneDrag } = useContext(DragStateContext);
  const dragSource = useDragSource(target, ctx);
  const toPanes = target !== null && paneDrag?.group === target.group && paneDrag.key === target.key;
  const flashing = target !== null && ctx.flashKey === target.key;
  const scrollToRow = ctx.scrollToRow;
  useEffect(() => {
    // After the project opened and the row laid out.
    if (!flashing || !target) return;
    const timer = setTimeout(() => scrollToRow(target.key), 60);
    return () => clearTimeout(timer);
  }, [flashing, target, scrollToRow]);
  const showBorder = selected || flashing || (active && sel.borderColor !== "transparent");
  return (
    <ContextMenuArea onContextMenu={onContextMenu}>
    <View {...dragSource} style={toPanes ? { opacity: 0.5 } : undefined}>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: selected || active }}
      onPress={ctx.guard((e: GestureResponderEvent) => onPress(e))}
      // Desktop rows use right-click & hover buttons; compact layouts open the unified menu on long-press.
      onLongPress={onLongPress && ctx.compact ? onLongPress : undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      // Indent is row padding, so hover and selection still span the full width.
      style={({ pressed }) => ({
        minHeight: g.rowMinHeight,
        paddingVertical: g.rowPaddingY,
        paddingLeft: g.slotX(depth),
        paddingRight: 10,
        borderRadius: 7,
        marginBottom: g.rowGap,
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 7,
        borderWidth: showBorder ? 1 : 0,
        borderColor: selected || flashing ? p.accentBorder : active ? sel.borderColor : "transparent",
        backgroundColor: selected || flashing
          ? p.accentTint
          : active
            ? sel.backgroundColor
            : pressed
              ? p.pressed
              : hovered
                ? p.hover
                : "transparent",
      })}
    >
      <Connectors ctx={ctx} />
      {active && sel.barColor ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 2,
            top: 4,
            bottom: 4,
            width: 3,
            borderRadius: 2,
            backgroundColor: sel.barColor,
            zIndex: 2,
          }}
        />
      ) : null}
      {ctx.selectionActive && onToggleSelect ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: selected }}
          hitSlop={4}
          onPress={(e) => {
            e.stopPropagation();
            ctx.guard(onToggleSelect)();
          }}
          style={{
            width: 16,
            height: g.titleLine,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon
            name={selected ? "CheckSquare" : "Square"}
            size={13}
            color={selected ? p.accent : p.muted}
          />
        </Pressable>
      ) : null}
      {children(hovered)}
      {toPanes ? <PaneDragCue ctx={ctx} /> : null}
    </Pressable>
    </View>
    </ContextMenuArea>
  );
}

/** On the row being pulled toward the panes: an icon and a hint, over the row's right end. */
function PaneDragCue({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  return (
    <View
      pointerEvents="none"
      accessibilityLabel={t("paneDrag")}
      style={{ position: "absolute", right: 8, top: 0, bottom: 0, justifyContent: "center" }}
    >
      <Icon name="PanelRightOpen" size={14} color={ctx.p.foreground} />
    </View>
  );
}

/** Tells the sidebar which session a row stands for, so a drag out of it can carry the session. */
function useSessionPayload(key: string, agent: AgentRef | null | undefined, title: string | undefined, ctx: Ctx) {
  const { setPayload } = ctx;
  const payload = useMemo(
    (): SessionDragPayload | null => (agent ? { kind: "tree-sidebar.session", agent, title } : null),
    [agent, title],
  );
  useEffect(() => {
    setPayload(key, payload);
    return () => setPayload(key, null);
  }, [key, payload, setPayload]);
  return payload;
}

/**
 * The one control on a row for everything under it, and its only fold. It counts the row's nested
 * sessions and the agent's own running work (provider sub-agents, shells, monitors, heartbeats)
 * as one set: "● 2 / 27" is how many are busy (or wait for input) out of how many. Waiting
 * heartbeats count as idle. Folded, it turns amber or red when one below waits or failed.
 * A row with nested sessions folds them with its running work; a row without folds the work alone.
 */
function RowCapsule({
  node,
  open,
  summary,
  running,
  ctx,
}: {
  node: TreeNode;
  open: boolean;
  summary: NodeDescendantSummary | undefined;
  running: RunningBadge | null;
  ctx: Ctx;
}) {
  const { t } = useTranslation(extText);
  const nested = summary?.totalCount ?? 0;
  const total = nested + (running?.count ?? 0);
  if (total === 0) return null;
  const { p } = ctx;
  const busy = (summary?.runningCount ?? 0) + (running?.active ?? 0);
  const needs = summary?.needsCount ?? 0;
  const failed = (summary?.failedCount ?? 0) + (running?.failedCount ?? 0);
  const shown = nested > 0 ? open : (running?.open ?? false);
  const toggle = nested > 0 ? () => ctx.toggleNode(node.key, true) : (running?.toggle ?? (() => {}));
  const tone = shown ? null : needs > 0 ? "needs" : failed > 0 ? "failed" : null;
  const bg = tone === "needs" ? p.warningTint : tone === "failed" ? p.dangerTint : p.hover;
  const muted = tone === "needs" ? p.warning : tone === "failed" ? p.danger : p.muted;
  const lead = needs > 0 ? { n: needs, color: p.warning } : busy > 0 ? { n: busy, color: p.running } : null;
  const num = { fontSize: 11, lineHeight: 14, fontVariant: ["tabular-nums" as const] };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("subagentCapsuleLabel", { n: total, running: busy, waiting: needs })}
      accessibilityState={{ expanded: shown }}
      hitSlop={ctx.compact ? 10 : 6}
      onPress={(e) => {
        e.stopPropagation();
        ctx.guard(toggle)();
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        height: 20,
        paddingLeft: 7,
        paddingRight: 5,
        borderRadius: 10,
        backgroundColor: pressed ? p.pressed : hovered ? p.accentTint : bg,
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        alignSelf: "center",
      })}
    >
      {lead ? (
        <>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: lead.color }} />
          <Text style={{ ...num, color: lead.color, fontWeight: "600" }}>{lead.n}</Text>
          <Text style={{ ...num, color: p.muted, opacity: 0.55 }}>/</Text>
        </>
      ) : null}
      <Text style={{ ...num, color: lead ? p.muted : muted, fontWeight: lead ? "500" : "600" }}>{total}</Text>
      <Icon name={shown ? "ChevronDown" : "ChevronRight"} size={11} color={muted} />
    </Pressable>
  );
}

const HOVER_ICON: Record<HoverAction, string> = {
  "level-pin": "Pin",
  panes: "PanelRightOpen",
  rename: "Pencil",
  "ai-retitle": "Sparkles",
  "copy-ref": "Copy",
  "copy-path": "Folder",
  archive: "Archive",
};

/**
 * The row's hover buttons: the actions of its own menu that the settings turn on, so a button does
 * exactly what the menu item does and is left out where the menu leaves it out or disables it.
 * A pinned row's pin mark moves into the group as its first button, which unpins the row; the
 * "Pin" button shows only on rows not pinned yet.
 */
function HoverActions({ items, unpin, ctx }: { items: readonly ContextMenuItem[]; unpin?: () => void; ctx: Ctx }) {
  const { t } = useTranslation(extText);
  const enabled = new Set<string>(ctx.settings.hoverActions);
  const byId = new Map(items.map((item) => [item.id, item]));
  return (
    <>
      {unpin ? (
        <HoverButton icon="Pin" hoverIcon="PinOff" color={ctx.p.accent} label={t("unpin")} onPress={ctx.guard(unpin)} ctx={ctx} />
      ) : null}
      {HOVER_ACTIONS.map((id) => {
        const item = byId.get(id);
        if (!item || item.disabled) return null;
        // A level pin always shows, as the row's mark that unpins it; the pin button only when chosen.
        const levelPinned = id === "level-pin" && item.icon === "PinOff";
        if (!enabled.has(id) && !levelPinned) return null;
        return (
          <HoverButton
            key={id}
            icon={HOVER_ICON[id]}
            hoverIcon={levelPinned ? "PinOff" : undefined}
            label={item.label}
            onPress={ctx.guard(item.onPress)}
            ctx={ctx}
          />
        );
      })}
    </>
  );
}

/** The menu item that pins a row within its level, or unpins it. */
function levelPinItem(nodeKey: string, ctx: Ctx, te: (key: "pinLevel" | "unpinLevel") => string): ContextMenuItem {
  const pinned = ctx.isLevelPinned(nodeKey);
  return {
    id: "level-pin",
    label: pinned ? te("unpinLevel") : te("pinLevel"),
    icon: pinned ? "PinOff" : "Pin",
    onPress: () => ctx.toggleLevelPin(nodeKey),
  };
}

function HoverButton({
  icon,
  hoverIcon,
  color,
  label,
  onPress,
  ctx,
}: {
  icon: string;
  hoverIcon?: string;
  /** The icon's color at rest; muted by default. */
  color?: string;
  label: string;
  onPress(): void;
  ctx: Ctx;
}) {
  const [hovered, setHovered] = useState(false);
  const { p } = ctx;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={(e) => {
        e.stopPropagation();
        onPress();
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        width: 20,
        height: ctx.g.titleLine,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered ? p.pressed : "transparent",
      }}
    >
      <View style={{ transform: [{ translateY: opticalOffset(hovered && hoverIcon ? hoverIcon : icon) }] }}>
        <Icon name={hovered && hoverIcon ? hoverIcon : icon} size={13} color={hovered ? p.foreground : (color ?? p.muted)} />
      </View>
    </Pressable>
  );
}

/**
 * Lucide's pin carries its weight in its head (the needle is one thin line), so centered in its box
 * it reads about a pixel higher than the pencil and archive beside it. Moved down to match.
 */
function opticalOffset(icon: string): number {
  return icon === "Pin" || icon === "PinOff" ? 1 : 0;
}

/**
 * A pinned row's pins beside its title: accent for the pinned section, muted for its own level.
 * On hover they move into the hover buttons, where they unpin.
 */
function PinMark({ global, level, ctx }: { global: boolean; level: boolean; ctx: Ctx }) {
  if (!global && !level) return null;
  return (
    <View style={{ height: ctx.g.titleLine, flexDirection: "row", alignItems: "center", gap: 2 }}>
      {global ? <View style={{ transform: [{ translateY: 1 }] }}><Icon name="Pin" size={11} color={ctx.p.accent} /></View> : null}
      {level ? <View style={{ transform: [{ translateY: 1 }] }}><Icon name="Pin" size={11} color={ctx.p.muted} /></View> : null}
    </View>
  );
}

function titleStyle(ctx: Ctx, emphasized: boolean, active = false) {
  return {
    flex: 1,
    minWidth: 0,
    color: ctx.p.foreground,
    fontSize: ctx.g.titleFontSize,
    lineHeight: ctx.g.titleLine,
    fontWeight: active && ctx.settings.boldActiveTitle ? "600" : "400",
    opacity: emphasized ? 1 : 0.78,
    // The layout stays left to right in every language; without this, react-native-web aligns
    // Arabic text to the right, away from its icon.
    textAlign: "left",
  } as const;
}

// ── Rows ───────────────────────────────────────────────────────────────


const WorkspaceRow = memo(function WorkspaceRow({
  node,
  depth,
  open,
  lane,
  runningBadge,
  ctx,
}: {
  node: Extract<TreeNode, { kind: "workspace" }>;
  depth: number;
  open: boolean;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  ctx: Ctx;
}) {
  const reference = ctx.workspaceRefs.get(node.key);
  const ws = useWorkspace(reference ?? node.key, (w) => ({
    label: w.title ?? w.name,
    title: w.title,
    customTitle: workspaceCustomTitle(w),
    branch: w.branch,
    directory: w.directory,
    indicator: w.indicator,
    kind: w.kind,
    pinned: w.pinnedAt !== null,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const hasActiveDescendants = summary?.hasActiveDescendants ?? false;
  const below: Bucket = !open ? (summary?.urgentBelow ?? "done") : "done";
  // The row stands for the workspace's first root agent and opens it: opening the workspace would
  // restore whichever tab was focused last, often a sub-agent's chat. With no agent it is an
  // empty-workspace row, the one kind of row that is not an agent.
  const rootAgent = node.agentKey ? ctx.agentRefs.get(node.agentKey) : undefined;
  const activeAgent = ctx.view.active.agent?.key ?? null;
  const inWorkspace = ctx.view.active.workspace?.key === node.key;
  const active = rootAgent
    ? activeAgent
      ? activeAgent === rootAgent.key
      : inWorkspace
    : inWorkspace && !activeAgent;
  const root = useAgent(rootAgent ?? node.key, (a) => ({
    provider: a.provider,
    title: a.title,
    activeTurn: isAgentTurnActive(a.status),
    bucket: agentBucket(a, ctx.hasPendingPermission(a.ref)),
  }));
  // One name per row: the workspace's own title when it has one (usually the better, AI-made
  // one), else the agent's name, else the name Paseo derives. Renaming here sets both.
  const label = ws
    ? workspaceRowLabel({ customTitle: ws.customTitle, name: ws.label, singleAgent: !!rootAgent, agentTitle: root?.title })
    : undefined;
  // Pinned on the agent; a workspace pinned before pins moved to agents still counts.
  const rowPinned = ws ? (rootAgent ? ctx.isTopPinned(rootAgent.key) || ws.pinned : ws.pinned) : false;
  // Archiving an agent row archives the agent (and, in Paseo, its sub-sessions) and nothing else:
  // its workspace stays, as an empty row, until it is cleaned up on purpose. Cleaning up is the
  // archive of an empty row, or the owning row's "clean up worktree" once nothing runs there.
  const workspaceTarget: ArchiveTarget | null = useMemo(
    () =>
      reference && ws
        ? {
            kind: "workspace",
            ref: reference,
            rootAgent: null,
            worktree: ws.kind === "worktree",
            hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0,
            emptied: NO_EMPTIED,
          }
        : null,
    [reference, ws?.kind, ws?.additions, ws?.deletions],
  );
  const target: ArchiveTarget | null = useMemo(
    () => (rootAgent ? { kind: "agent", ref: rootAgent, emptied: NO_EMPTIED } : workspaceTarget),
    [rootAgent, workspaceTarget],
  );
  const archive = useArchive(target);
  const cleanup = useArchive(rootAgent && ws?.kind === "worktree" ? workspaceTarget : null);
  const rename = useCarrierRename(reference ?? null, rootAgent ?? null, ws?.title ?? null);
  const beginRename = rename.begin;
  const togglePin = () => {
    if (!reference) return;
    const work: Promise<unknown>[] = [];
    if (rootAgent) {
      ctx.setTopPinned([rootAgent.key], !rowPinned);
      if (rowPinned && ws?.pinned) work.push(paseo.workspaces.ref(reference).setPinned(false));
    } else {
      work.push(paseo.workspaces.ref(reference).setPinned(!rowPinned));
    }
    Promise.all(work).catch(() => toast.error(te("pinFailed")));
  };
  const payload = useSessionPayload(node.key, rootAgent, label, ctx);
  const open_ = () =>
    rootAgent
      ? ctx.view.navigation.openAgent(rootAgent)
      : reference && ctx.view.navigation.openWorkspace(reference);
  const canArchive = ws ? (rootAgent ? !root?.activeTurn : ws.indicator !== "running") && !hasActiveDescendants : false;
  // A worktree goes only when no session runs in it or under its row.
  const canCleanUp = ws ? ws.indicator !== "running" && !root?.activeTurn && !hasActiveDescendants : false;
  const rowSelected = ctx.isSelected(node.key);
  const setRowDescriptor = ctx.setRowDescriptor;
  useEffect(() => {
    if (!ws || !reference || label === undefined) {
      setRowDescriptor(node.key, null);
      return;
    }
    setRowDescriptor(node.key, {
      key: node.key,
      kind: "workspace",
      label,
      workspaceRef: reference,
      agentRef: rootAgent ?? null,
      pinned: rowPinned,
      canArchive,
      worktree: ws.kind === "worktree",
      hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0,
      archiveTarget: target,
      activeTurn: Boolean(root?.activeTurn || ws.indicator === "running"),
      copyRefId: rootAgent ? rootAgent.id : reference.id,
    });
  }, [
    setRowDescriptor,
    node.key,
    rowPinned,
    ws?.kind,
    ws?.additions,
    ws?.deletions,
    ws?.indicator,
    reference,
    label,
    rootAgent,
    canArchive,
    target,
    root?.activeTurn,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!ws || !reference || label === undefined) return null;
  const { p, g, settings } = ctx;
  const totalChildren = summary?.totalCount ?? 0;
  const bucket = mostUrgent(ws.indicator, root?.bucket === "needs_input" ? root.bucket : null, below);
  const modal = target ? (
    <ArchiveModal
      state={archive}
      title={label}
      target={target}
      descendants={totalChildren}
      danger={target.kind === "workspace" && target.worktree}
      p={p}
    />
  ) : null;
  const cleanupModal = workspaceTarget ? (
    <ArchiveModal
      state={cleanup}
      title={label}
      warning={[t(workspaceTarget.hasChanges ? "archiveWorktreeChanges" : "archiveWorktree"), t("cleanUpWorktreeAgents")]
        .map((part) => `• ${part}`)
        .join("\n")}
      danger
      labels={{ heading: t("cleanUpWorktreeTitle"), icon: "FolderX", confirm: t("cleanUpWorktree"), pending: t("archiving"), cancel: t("cancel") }}
      p={p}
    />
  ) : null;
  const canRetitle = ctx.retitleAvailable(reference.hostId);
  const triggerAiRetitle = () => runAiRetitle(paseo, reference, rootAgent?.id, toast, te);
  const renameModal = (
    <RenameModal
      state={rename}
      fallback={renameFallback(ws.branch, ws.directory)}
      p={p}
      onAiRetitle={canRetitle ? triggerAiRetitle : undefined}
    />
  );
  // A branch only says something when the row works in its own worktree; rows on the project's
  // checkout would all repeat the same branch.
  const worktree = ctx.worktrees.get(worktreeKey(reference.hostId, ws.directory)) ?? null;
  const badge = worktreeBadge(worktree);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
  const showFullBadge = badgeMode === "full" && showBadge;
  const showIconBadge = badgeMode === "icon" || (badgeMode === "full" && !showBadge);
  // Our badge says it better; Paseo's own branch is the fallback when there is no answer.
  const branch = badgeMode !== "hidden" && !worktree && ws.kind === "worktree" ? ws.branch : null;

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "select",
        label: rowSelected ? te("deselectItem") : te("selectItem"),
        icon: rowSelected ? "Square" : "CheckSquare",
        onPress: () => ctx.toggleSelectRow(node.key, true),
      },
      {
        id: "pin",
        label: rowPinned ? te("unpin") : te("pin"),
        icon: rowPinned ? "PinOff" : "Pin",
        separatorBefore: true,
        onPress: togglePin,
      },
      levelPinItem(node.key, ctx, te),
    ];
    if (payload) {
      items.push({
        id: "panes",
        label: t("openInPanes"),
        icon: "Columns2",
        onPress: () => openInPanes(payload),
      });
    }
    items.push(
      {
        id: "rename",
        label: t("rename"),
        icon: "Pencil",
        onPress: beginRename,
      },
    );

    if (canRetitle) {
      items.push({
        id: "ai-retitle",
        label: te("aiRetitle"),
        icon: "Sparkles",
        onPress: triggerAiRetitle,
      });
    }
    if (totalChildren > 0) {
      items.push({
        id: "toggle-children",
        label: open ? te("collapseChildren", { n: totalChildren }) : te("expandChildren", { n: totalChildren }),
        icon: open ? "ChevronUp" : "ChevronDown",
        onPress: () => ctx.toggleNode(node.key, true),
      });
    }
    items.push(
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: true,
        onPress: () => {
          copyText(ws.directory).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          const text = rootAgent ? `${ws.label} (${rootAgent.id})` : `${ws.label} (${reference.id})`;
          copyText(text).then(() => toast.show(te("copiedRef"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "archive",
        label: t("archive"),
        icon: "Archive",
        separatorBefore: true,
        disabled: !canArchive,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: archive.begin,
      },
    );
    if (rootAgent && ws.kind === "worktree") {
      items.push({
        id: "clean-up-worktree",
        label: t("cleanUpWorktree"),
        icon: "FolderX",
        disabled: !canCleanUp,
        disabledReason: !canCleanUp ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: cleanup.begin,
      });
    }
    return items;
  };

  return (
    <>
    {modal}
    {cleanupModal}
    {renameModal}
    <Row
      depth={depth}
      active={active}
      selected={rowSelected}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      label={t("openRow", { name: label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) open_();
      }}
      onLongPress={() =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(label, 16, 16, buildMenuItems())
      }
      onContextMenu={(x, y) =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(label, x, y, buildMenuItems())
      }
      ctx={ctx}
    >
      {(hovered) => (
        <>
          {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
          {/* The harness's logo always: the capsule folds and opens the row. */}
          {rootAgent && root?.provider ? (
                <ProviderMark provider={root.provider} p={ctx.p} />
              ) : (
                <Glyph name="FolderGit2" ctx={ctx} />
              )}
          <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
              <Text
                numberOfLines={1}
                style={{
                  ...titleStyle(ctx, hovered || active, active),
                  // An empty workspace is a place, not a session: it reads quieter than the rows around it.
                  ...(rootAgent || hovered || active ? null : { color: p.muted, fontStyle: "italic" as const }),
                }}
              >
                {label}
              </Text>
              <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
              {!(hovered && !archive.confirming && !rename.editing) ? <PinMark global={rowPinned} level={ctx.isLevelPinned(node.key)} ctx={ctx} /> : null}
              {worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null}
              <TerminalChips workspaceKey={node.key} ctx={ctx} />
              {ws.additions !== null && ws.deletions !== null ? (
                <Text style={{ fontSize: 11, lineHeight: g.titleLine, fontVariant: ["tabular-nums"] }}>
                  <Text style={{ color: p.success }}>+{ws.additions}</Text>
                  <Text style={{ color: p.danger }}> -{ws.deletions}</Text>
                </Text>
              ) : null}
              {hovered && !archive.confirming && !rename.editing ? (
                <View style={{ flexDirection: "row", gap: 2 }}>
                  <HoverActions items={buildMenuItems()} unpin={rowPinned ? togglePin : undefined} ctx={ctx} />
                  {bucket === "needs_input" ? <StatusMark bucket={bucket} p={p} /> : null}
                </View>
              ) : (
                <StatusMark bucket={bucket} p={p} />
              )}
              <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
            </View>
            {worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null}
            <BranchesBelow branches={ctx.branchesBelow(node.key)} open={open} ctx={ctx} />
            {branch ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <View style={{ flexShrink: 0 }}>
                  <Icon name="GitBranch" size={12} color={p.muted} />
                </View>
                <Text numberOfLines={1} style={{ flexShrink: 1, color: p.muted, fontSize: 11 }}>
                  {branch}
                </Text>
              </View>
            ) : null}
          </View>
        </>
      )}
    </Row>
    </>
  );
});

const AgentRow = memo(function AgentRow({
  node,
  depth,
  open,
  away,
  lane,
  runningBadge,
  ctx,
}: {
  node: Extract<TreeNode, { kind: "agent" }>;
  depth: number;
  open: boolean;
  /** The agent's workspace when it differs from its parent's; shown under the title. */
  away: string | null;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  ctx: Ctx;
}) {
  const reference = ctx.agentRefs.get(node.key);
  const pinned = ctx.isTopPinned(node.key);
  const agent = useAgent(reference ?? node.key, (a) => ({
    label: a.title ?? a.provider,
    title: a.title,
    provider: a.provider,
    status: a.status,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    cwd: a.cwd,
  }));
  const active = ctx.view.active.agent?.key === node.key;
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const hasActiveDescendants = summary?.hasActiveDescendants ?? false;
  const below: Bucket = !open ? (summary?.urgentBelow ?? "done") : "done";
  const target: ArchiveTarget | null = useMemo(
    () => (reference ? { kind: "agent", ref: reference, emptied: NO_EMPTIED } : null),
    [reference],
  );
  const paseo = usePaseo();
  const rename = useAgentRename(reference ?? null, agent?.title ?? null);
  const togglePin = () => {
    if (reference) ctx.setTopPinned([reference.key], !pinned);
  };
  const archive = useArchive(target);
  const payload = useSessionPayload(node.key, reference, agent?.label, ctx);
  const canArchive = agent ? !isAgentTurnActive(agent.status) && !hasActiveDescendants : false;
  const rowSelected = ctx.isSelected(node.key);
  const setRowDescriptor = ctx.setRowDescriptor;
  const agentWsKey = ctx.agentWorkspace.get(node.key);
  const agentWsRef = agentWsKey ? (ctx.workspaceRefs.get(agentWsKey) ?? null) : null;
  useEffect(() => {
    if (!agent || !reference) {
      setRowDescriptor(node.key, null);
      return;
    }
    setRowDescriptor(node.key, {
      key: node.key,
      kind: "agent",
      label: agent.label,
      workspaceRef: node.ownsWorkspace ? agentWsRef : null,
      agentRef: reference,
      pinned,
      canArchive,
      worktree: false,
      hasChanges: false,
      archiveTarget: target,
      activeTurn: isAgentTurnActive(agent.status),
      copyRefId: reference.id,
    });
  }, [
    setRowDescriptor,
    node.key,
    node.ownsWorkspace,
    agent?.label,
    agent?.status,
    pinned,
    reference,
    agentWsRef,
    canArchive,
    target,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!agent || !reference) return null;
  const { p, g, settings } = ctx;
  const totalChildren = summary?.totalCount ?? 0;
  const worktree = ctx.worktrees.get(worktreeKey(reference.hostId, agent.cwd)) ?? null;
  const badge = worktreeBadge(worktree);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
  const showFullBadge = badgeMode === "full" && showBadge;
  const showIconBadge = badgeMode === "icon" || (badgeMode === "full" && !showBadge);
  const modal = target ? (
    <ArchiveModal
      state={archive}
      title={agent.label}
      target={target}
      descendants={totalChildren}
      danger={false}
      p={p}
    />
  ) : null;

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "select",
        label: rowSelected ? te("deselectItem") : te("selectItem"),
        icon: rowSelected ? "Square" : "CheckSquare",
        onPress: () => ctx.toggleSelectRow(node.key, true),
      },
      {
        id: "pin",
        label: pinned ? te("unpin") : te("pin"),
        icon: pinned ? "PinOff" : "Pin",
        separatorBefore: true,
        onPress: togglePin,
      },
      levelPinItem(node.key, ctx, te),
    ];
    if (payload) {
      items.push({
        id: "panes",
        label: t("openInPanes"),
        icon: "Columns2",
        onPress: () => openInPanes(payload),
      });
    }
    items.push({
      id: "rename",
      label: t("rename"),
      icon: "Pencil",
      disabled: !rename.available,
      disabledReason: rename.available ? undefined : t("renameOtherHost"),
      onPress: rename.begin,
    });
    if (totalChildren > 0) {
      items.push({
        id: "toggle-children",
        label: open ? te("collapseChildren", { n: totalChildren }) : te("expandChildren", { n: totalChildren }),
        icon: open ? "ChevronUp" : "ChevronDown",
        onPress: () => ctx.toggleNode(node.key, true),
      });
    }
    items.push(
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: items.length > 0,
        onPress: () => {
          copyText(agent.cwd).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          copyText(`${agent.label} (${reference.id})`)
            .then(() => toast.show(te("copiedRef")))
            .catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "archive",
        label: t("archive"),
        icon: "Archive",
        separatorBefore: true,
        disabled: !canArchive,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: archive.begin,
      },
    );
    return items;
  };

  return (
    <>
    {modal}
    <RenameModal state={rename} p={p} />
    <Row
      depth={depth}
      active={active}
      selected={rowSelected}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      label={t("openAgentRow", { name: agent.label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) {
          ctx.view.navigation.openAgent(reference);
        }
      }}
      onLongPress={() =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(agent.label, 16, 16, buildMenuItems())
      }
      onContextMenu={(x, y) =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(agent.label, x, y, buildMenuItems())
      }
      ctx={ctx}
    >
      {(hovered) => (
        <>
          {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
          <ProviderMark provider={agent.provider} p={ctx.p} />
          <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
              <Text numberOfLines={1} style={titleStyle(ctx, hovered || active, active)}>
                {agent.label}
              </Text>
              <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
              {worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null}
              {!(hovered && !archive.confirming && !rename.editing) ? <PinMark global={pinned} level={ctx.isLevelPinned(node.key)} ctx={ctx} /> : null}
              {node.foreignProject ? <ForeignProjectChip projectKey={node.foreignProject} ctx={ctx} /> : null}
              {away && node.ownsWorkspace ? <TerminalChips workspaceKey={away} ctx={ctx} /> : null}
              {away && node.ownsWorkspace ? <DiffStat workspaceKey={away} ctx={ctx} /> : null}
              {hovered && !archive.confirming && !rename.editing ? (
                <View style={{ flexDirection: "row", gap: 2 }}>
                  <HoverActions items={buildMenuItems()} unpin={pinned ? togglePin : undefined} ctx={ctx} />
                </View>
              ) : (
                <StatusMark bucket={mostUrgent(agentBucket(agent, ctx.hasPendingPermission(reference)), below)} p={p} />
              )}
              <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
            </View>
            {worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null}
            <BranchesBelow branches={ctx.branchesBelow(node.key)} open={open} ctx={ctx} />
          </View>
        </>
      )}
    </Row>
    </>
  );
});

// ── Running background work and provider sub-agents ────────────────────

interface RunningBadge {
  readonly count: number;
  /** Items doing something now: shells, monitors, running provider sub-agents (not waiting heartbeats). */
  readonly active: number;
  /** Provider sub-agents that failed. */
  readonly failedCount: number;
  /** Whether the running rows are shown; the capsule's chevron says so. */
  readonly open: boolean;
  /** Folds or opens them: the row with its nested sessions, or the running rows alone. */
  toggle(): void;
}

/** Saved fold state of a row's running work, apart from the row's; the pinned copy keeps its own. */
function runningFoldKeys(nodeKey: string, pinned: boolean) {
  const base = `${pinned ? "pin:" : ""}run:${nodeKey}`;
  return { opened: `${base}:open`, closed: `${base}:closed` };
}

const NO_RUNNING: RunningEntry[] = [];

/** What a session row shows under it: its provider sub-agents and live background work. */
function useRunning(ref: AgentRef | null, ctx: Ctx): RunningEntry[] {
  const enabled = ctx.settings.showRunningItems;
  const count = ref && ctx.backgroundWorkAgentKeys.has(ref.key) ? 1 : 0;
  const background = useBackgroundWork(ref, count, enabled);
  useSeedSubagents(ref, ctx.subagents, enabled);
  const subagents = useAgentSubagents(ctx.subagents, ref);
  return useMemo(
    () => (enabled && ref ? runningEntries(subagents, background) : NO_RUNNING),
    [enabled, ref, subagents, background],
  );
}

function RunningRow({ entry, parent, depth, ctx }: { entry: RunningEntry; parent: AgentRef; depth: number; ctx: Ctx }) {
  const { t } = useTranslation(extText);
  const toast = useToast();
  const [stopping, setStopping] = useState(false);
  const { p, g } = ctx;
  const label = entryLabel(entry);
  const detail = entryDetail(entry);
  const failed = entry.type === "subagent" && entry.subagent.status === "failed";
  const stoppable = entry.type === "background" && entry.item.canStop === true;
  const stop = () => {
    if (entry.type !== "background" || !stoppable || stopping) return;
    setStopping(true);
    stopBackgroundWork(parent, entry.item)
      .catch(() => toast.error(t("runningStopFailed")))
      .finally(() => setStopping(false));
  };
  const menu = (): ContextMenuItem[] => [
    ...(entry.type === "background"
      ? [{
          id: "stop",
          label: t("runningStop"),
          icon: "Square",
          danger: true,
          disabled: !stoppable || stopping,
          disabledReason: !stoppable ? t("runningStopUnsupported") : undefined,
          onPress: stop,
        }]
      : []),
    {
      id: "open-parent",
      label: t("runningOpenParent"),
      icon: "ArrowUpRight",
      separatorBefore: entry.type === "background",
      onPress: () => ctx.view.navigation.openAgent(parent),
    },
    {
      id: "copy-title",
      label: t("runningCopyTitle"),
      icon: "Copy",
      onPress: () => {
        copyText(label).then(() => toast.show(t("copiedRef"))).catch(() => toast.error(t("copyFailed")));
      },
    },
  ];
  return (
    <Row
      depth={depth}
      active={false}
      label={label}
      onPress={() => ctx.view.navigation.openAgent(parent)}
      onLongPress={() => ctx.openContextMenu(label, 16, 16, menu())}
      onContextMenu={(x, y) => ctx.openContextMenu(label, x, y, menu())}
      ctx={ctx}
    >
      {(hovered) => (
        <>
          <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name={entryIcon(entry)} size={13} color={failed ? p.danger : p.muted} />
          </View>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <Text
              numberOfLines={1}
              style={{ flexShrink: 1, color: failed ? p.danger : p.muted, fontSize: g.titleFontSize - 1, lineHeight: g.titleLine }}
            >
              {label}
              {failed ? <Text> · {t("runningFailed")}</Text> : null}
              {detail ? <Text style={{ fontSize: 11 }}> · {detail}</Text> : null}
            </Text>
            <View style={{ flex: 1 }} />
            {hovered && stoppable ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("runningStop")}
                hitSlop={6}
                disabled={stopping}
                onPress={(e) => {
                  e.stopPropagation();
                  ctx.guard(stop)();
                }}
                style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center", opacity: stopping ? 0.4 : 1 }}
              >
                <Icon name="Square" size={11} color={p.danger} />
              </Pressable>
            ) : failed ? null : (
              // A heartbeat between runs waits; only work that is doing something spins.
              <StatusMark bucket={isWaitingEntry(entry) ? "done" : "running"} p={p} />
            )}
          </View>
        </>
      )}
    </Row>
  );
}

function RunningMoreRow({ hidden, depth, onPress, ctx }: { hidden: number; depth: number; onPress(): void; ctx: Ctx }) {
  const { t } = useTranslation(extText);
  const label = t("runningMore", { n: hidden });
  return (
    <Row depth={depth} active={false} label={label} onPress={onPress} ctx={ctx}>
      {() => (
        <>
          <View style={{ width: 16, height: ctx.g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Ellipsis" size={13} color={ctx.p.muted} />
          </View>
          <Text numberOfLines={1} style={{ flex: 1, color: ctx.p.muted, fontSize: 11, lineHeight: ctx.g.titleLine }}>
            {label}
          </Text>
        </>
      )}
    </Row>
  );
}

/**
 * Under a parent row: the branches its nested sessions work on, e.g. "● feat/x 5 · ● main 3 · +2".
 * The count of sessions is the capsule's; this line only says where they work, the two busiest
 * branches first and how many more. Shown when the row is collapsed, or when its nested sessions
 * span more than one branch. An expanded row whose children are all on one branch leaves it to
 * their badge and color bar.
 */
function BranchesBelow({ branches, open, ctx }: { branches: readonly BranchBelow[] | null; open: boolean; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  if (!branches || branches.length === 0) return null;
  if (open && branches.length < 2) return null;
  const { p } = ctx;
  const list = branches.map((b) => `${b.label} ${b.count}`).join(", ");
  const { shown, more } = shownBranches(branches);
  return (
    <View
      accessible
      accessibilityLabel={t("branchesBelow", { list })}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 }}
    >
      <View style={{ flexShrink: 0 }}>
        <Icon name="CornerDownRight" size={12} color={p.muted} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 12, color: p.muted }}>
        {shown.map((b, i) => {
          const color = b.worktreePath ? worktreeColor(p, b.worktreePath) : p.muted;
          return (
            <Text key={`${b.worktreePath ?? ""}|${b.label}`}>
              {i > 0 ? " · " : ""}
              <Text style={{ color }}>● {b.label}</Text>
              <Text style={{ fontVariant: ["tabular-nums"] }}> {b.count}</Text>
            </Text>
          );
        })}
        {more > 0 ? ` · +${more}` : null}
      </Text>
    </View>
  );
}

function Glyph({ name, ctx }: { name: string; ctx: Ctx }) {
  return (
    <View style={{ width: 16, height: ctx.g.titleLine, alignItems: "center", justifyContent: "center" }}>
      <Icon name={name} size={14} color={ctx.p.muted} />
    </View>
  );
}

function DiffStat({ workspaceKey, ctx }: { workspaceKey: string; ctx: Ctx }) {
  const reference = ctx.workspaceRefs.get(workspaceKey);
  const diff = useWorkspace(reference ?? workspaceKey, (w) => ({
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  if (!diff || diff.additions === null || diff.deletions === null) return null;
  return (
    <Text style={{ fontSize: 11, lineHeight: ctx.g.titleLine, fontVariant: ["tabular-nums"] }}>
      <Text style={{ color: ctx.p.success }}>+{diff.additions}</Text>
      <Text style={{ color: ctx.p.danger }}> -{diff.deletions}</Text>
    </Text>
  );
}

/** Project header: a chevron where Paseo draws the project tile, then the muted name. The
 *  project's connector line starts under the chevron. */
const ProjectRow = memo(function ProjectRow({
  reference,
  open,
  hasPendingPermission,
  ctx,
}: {
  reference: ProjectRef;
  open: boolean;
  hasPendingPermission: boolean;
  ctx: Ctx;
}) {
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const project = useProject(reference, (pr) => ({ displayName: pr.displayName, rootPath: pr.rootPath }));
  const displayName = project?.displayName;
  const host = ctx.hostLabel(reference.hostId);
  // Menus and the hide dialog name the host too, so the right one of two same-named projects is meant.
  const name = displayName && host ? `${displayName} · ${host}` : displayName;
  const [hovered, setHovered] = useState(false);
  const hide = useHideProject(reference);
  const removal = useDeleteProject(reference);
  const { index, last } = ctx.projectIndex.get(reference.key) ?? { index: 0, last: 0 };
  const dragTarget = useContext(DragTargetContext);
  const dragSource = useDragSource(dragTarget, ctx);
  // Folded, the header stands in for its rows: it shows the most urgent state among them.
  const projectUrgency = useKeyed(ctx.projectUrgent, reference.key);
  const workspaceUrgency: Bucket = !open ? (projectUrgency ?? "done") : "done";
  const urgent = hasPendingPermission ? "needs_input" : workspaceUrgency;
  // Folded over the workspace that is open right now: the header is the only place left to show it.
  const activeKey = ctx.view.active.workspace?.key ?? null;
  const holdsActive = !open && activeKey !== null && ctx.workspaceProject.get(activeKey) === reference.key;
  const { p, g } = ctx;
  if (!name || !project) return null;

  const buildMenuItems = (): ContextMenuItem[] => [
    {
      id: "new-session",
      label: te("newSession"),
      icon: "SquarePen",
      onPress: () => ctx.view.navigation.openProject(reference),
    },
    {
      id: "toggle-project",
      label: open ? te("collapse") : te("expand"),
      icon: open ? "ChevronUp" : "ChevronDown",
      onPress: () => ctx.toggleProject(reference.key),
    },
    {
      id: "copy-path",
      label: te("copyPath"),
      icon: "Folder",
      separatorBefore: true,
      onPress: () => {
        copyText(project.rootPath).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
      },
    },
    {
      id: "move-up",
      label: t("moveUp"),
      icon: "ArrowUp",
      separatorBefore: true,
      disabled: index === 0,
      onPress: () => ctx.moveProject(reference.key, -1),
    },
    {
      id: "move-down",
      label: t("moveDown"),
      icon: "ArrowDown",
      disabled: index >= last,
      onPress: () => ctx.moveProject(reference.key, 1),
    },
    {
      id: "reorder",
      label: t("reorder"),
      icon: "ArrowUpDown",
      onPress: ctx.startReorder,
    },
    {
      id: "hide",
      label: t("hide"),
      icon: "EyeOff",
      separatorBefore: true,
      onPress: hide.begin,
    },
    {
      id: "remove-project",
      label: t("removeFromPaseo"),
      icon: "Trash2",
      danger: true,
      disabled: !removal.available,
      disabledReason: removal.available ? undefined : t("removeProjectOtherHost"),
      onPress: removal.begin,
    },
  ];

  const actionTop = Math.max(2, Math.round((g.rowMinHeight - 24) / 2));

  return (
    <>
    <HideProjectModal name={name} state={hide} p={p} />
    <DeleteProjectModal
      name={name}
      state={removal}
      inProject={(workspaceKey) => ctx.workspaceProject.get(workspaceKey) === reference.key}
      p={p}
    />
    <ContextMenuArea
      onContextMenu={!ctx.reordering ? (x, y) => ctx.openContextMenu(name, x, y, buildMenuItems()) : undefined}
    >
    {/* Hover is tracked on the whole header so moving onto its buttons keeps them shown. */}
    <View
      {...dragSource}
      style={{ marginBottom: g.projectGapBelow }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open, selected: holdsActive }}
        accessibilityLabel={name}
        onPress={ctx.guard(() => (ctx.reordering ? undefined : ctx.toggleProject(reference.key)))}
        onLongPress={ctx.compact && !ctx.reordering ? () => ctx.openContextMenu(name, 16, 16, buildMenuItems()) : undefined}
        style={({ pressed }) => ({
          minHeight: g.rowMinHeight,
          paddingVertical: g.rowPaddingY,
          paddingLeft: 8,
          paddingRight: 64,
          borderRadius: 7,
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
        })}
      >
        <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center" }}>
          <Icon
            name={ctx.reordering ? "GripVertical" : open ? "ChevronDown" : "ChevronRight"}
            size={14}
            color={hovered ? p.foreground : p.muted}
          />
        </View>
        {/* Not selectable, so dragging the header never selects its name. */}
        <Text
          numberOfLines={1}
          selectable={false}
          style={{
            flex: 1,
            color: holdsActive ? p.foreground : p.muted,
            fontSize: g.titleFontSize,
            fontWeight: "600",
            textAlign: "left",
          }}
        >
          {displayName}
        </Text>
      </Pressable>
      {ctx.reordering ? (
        <View style={{ position: "absolute", right: 6, top: actionTop, flexDirection: "row", gap: 2 }}>
          <MoveButton up disabled={index === 0} onPress={() => ctx.moveProject(reference.key, -1)} p={p} />
          <MoveButton up={false} disabled={index >= last} onPress={() => ctx.moveProject(reference.key, 1)} p={p} />
        </View>
      ) : (
      <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("newWorkspaceIn", { name })}
        hitSlop={6}
        onPress={ctx.guard(() => ctx.view.navigation.openProject(reference))}
        style={({ pressed }) => ({
          position: "absolute",
          right: 6,
          top: actionTop,
          width: 24,
          height: 24,
          borderRadius: 6,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed ? p.pressed : "transparent",
        })}
      >
        <Icon name="Plus" size={14} color={p.muted} />
      </Pressable>
      {!open && !ctx.reordering && urgent !== "done" && !(hovered && !hide.confirming) ? (
        // Same slot as the hide button, which takes it over on hover, as rows do with archive.
        <View pointerEvents="none" style={{ position: "absolute", right: 38, top: g.rowPaddingY }}>
          <StatusMark bucket={urgent} p={p} />
        </View>
      ) : null}
      {hovered && !hide.confirming ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("hide")}
          hitSlop={6}
          onPress={ctx.guard(hide.begin)}
          style={({ pressed }) => ({
            position: "absolute",
            right: 34,
            top: actionTop,
            width: 24,
            height: 24,
            borderRadius: 6,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? p.pressed : "transparent",
          })}
        >
          <Icon name="EyeOff" size={14} color={p.muted} />
        </Pressable>
      ) : null}
      </>
      )}
    </View>
    </ContextMenuArea>
    </>
  );
});

/**
 * Props for the row or header an item is dragged by. A press on it only records the item: the drag
 * itself is caught by the list (see `useListDrag`), because react-native-web asks only the pressed
 * element's common ancestors with the element under the pointer, and after a quick move that is no
 * longer the row.
 */
function useDragSource(target: DragTarget | null, ctx: Ctx) {
  const latest = useRef(ctx);
  latest.current = ctx;
  return useMemo(
    () =>
      target
        ? {
            onStartShouldSetResponderCapture: () => {
              latest.current.pressed(target);
              return false;
            },
            ref: (node: View | null) => latest.current.register(target, "head", node),
          }
        : {},
    [target],
  );
}
