// Shared pieces of the tree sidebar: the context every row reads (`Ctx`), drag and trail state, constants.
import { type ReactNode, createContext } from "react";
import { View } from "react-native";
import {
  type AgentRef,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { type WorktreeInfo } from "../../shared/project-rpc";
import { type Lane, type TreeNode, type TreePointer } from "../../shared/tree";
import { type SidebarGeometry, type SidebarSettings } from "../../shared/sidebar-settings";
import { type ActivePath } from "../../shared/sidebar-logic";
import { type ActivityFreezeMap } from "../../shared/activity-freeze";
import { type NodeDescendantSummary } from "../../shared/sidebar-perf";
import { type Palette } from "../look";
import { type ProviderSubagents } from "../running-items";
import { type KeyedStore } from "../keyed-store";
import { type ContextMenuItem } from "../sidebar/context-menu";
import { type SelectedRowDescriptor } from "../sidebar/batch-actions";
import { type SelectionModifiers } from "../../shared/sidebar-selection";
import { type WorkspaceTerminals } from "../terminal-index";
import { type OpenPluginPanel, type WorkspaceLayoutGetter } from "../workspace-layout";

export const ROOT = "__root__";

/** How long a row stays highlighted after a jump to it. */
export const FLASH_MS = 1800;

export const NEVER = () => false;

export const DAY_MS = 86_400_000;


export const EMPTY_KEYS: ReadonlySet<string> = new Set();

/** Where a row sits in the tree: per ancestor column, whether its line continues; and whether
 *  the row is its parent's last child (its elbow ends the line). */
export interface Trail {
  readonly continues: readonly boolean[];
  readonly last: boolean;
}

export const EMPTY_LAST_TRAIL: Trail = { continues: [], last: true };

export const TrailContext = createContext<Trail>(EMPTY_LAST_TRAIL);

/** The group projects are dragged in; sessions are dragged among their parent's children. */
export const PROJECTS = "__projects__";

/** The group top-pinned chats are dragged in. */
export const TOP_PINS = "__top_pins__";

/** Manual project order breaks exact ties in automatic ranking, within each host. */
export const projectsGroup = (hostId: string | null, priority: number, lastPromptMs: number) => `${PROJECTS}\u0000${JSON.stringify([hostId, priority, lastPromptMs])}`;

export const isProjectsGroup = (group: string) => group === PROJECTS || group.startsWith(`${PROJECTS}\u0000`);

export interface DragTarget {
  readonly group: string;
  readonly key: string;
}

/** The draggable item a row stands for; null for rows that do not move (a new chat row). */
export const DragTargetContext = createContext<DragTarget | null>(null);

export interface Drag extends DragTarget {
  readonly dy: number;
}

/** Where the dragged item would land: on this item's top or bottom edge. */
export interface DropMark extends DragTarget {
  readonly edge: "top" | "bottom";
}

/** Volatile 60fps drag/drop state, kept separate from Ctx so drag moves never invalidate memoized rows. */
export interface DragState {
  readonly drag: Drag | null;
  readonly dropMark: DropMark | null;
}

export const EMPTY_DRAG_STATE: DragState = { drag: null, dropMark: null };

export const DragStateContext = createContext<DragState>(EMPTY_DRAG_STATE);

/** A branch among a row's nested sessions, ready to draw. */
export interface BranchBelow {
  readonly label: string;
  /** The worktree's folder for a linked worktree (its color); null for the main checkout. */
  readonly worktreePath: string | null;
  readonly count: number;
}

export interface Ctx {
  view: PluginSidebarViewProps;
  /** The host id of the daemon serving this plugin, once known; null before or when unavailable. */
  ownHost: string | null;
  /** Paseo 0.19+ workspace layout handle source, used to open and track `paseo/subagent` and `tree-sidebar/background-work` tabs on `ownHost`. */
  workspaceLayout?: WorkspaceLayoutGetter;
  /** Paseo 0.16.1+ plugin panel opener fallback when `workspaceLayout` is absent. */
  openPanel?: OpenPluginPanel;
  /** True for the currently focused running-item tab key (`subagentTabKey` or `backgroundWorkTabKey`), so only that row re-renders. */
  activeSubagent: KeyedStore<boolean>;
  /** Parent `AgentRef.key` of the focused running-item tab (`paseo/subagent` or `tree-sidebar/background-work`) on `ownHost`. */
  focusedSubagentParentKey: string | null;
  /** Running-entry key (`sub:<id>` or `bg:<id>`) of the focused running-item tab, kept visible past `maxRunningRows`. */
  focusedSubagentEntryKey: string | null;
  /** True when the focused tab in the active workspace is a sub-agent or background-work panel rather than a root chat. */
  hasFocusedSubagentTab: boolean;
  /** The configured host name, with the host ID as a fallback. */
  hostLabel(hostId: string): string;
  /** Whether the active host filter includes this host (true when no host filter is active). */
  includesHost(hostId: string): boolean;
  /**
   * How a row's checkout (worktree folder and branch) meets the rows drawn right above and below it.
   * Consecutive rows in one checkout form a run: the badge shows on its first row, the color bar runs
   * unbroken to its last. Keyed by `nodeKey` so branch changes re-render only affected rows.
   */
  lanes: KeyedStore<Lane>;
  /**
   * The branches a row's nested sessions work on, most used first, when any differs from the row's
   * own; absent otherwise. Keyed by `nodeKey`.
   */
  branchesBelow: KeyedStore<readonly BranchBelow[]>;
  /** Project pins move together across hosts; unpinned peers share a host, urgency and prompt time. */
  projectsGroup(projectKey: string): string;
  isProjectPinned(projectKey: string): boolean;
  toggleProjectPin(projectKey: string): void;
  p: Palette;
  g: SidebarGeometry;
  /** True when rendering inside the detached top pinned section. */
  inPinnedSection?: boolean;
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
  statusAgentWorkspaces: ReadonlyMap<string, string>;
  workspaceProject: ReadonlyMap<string, string>;
  /** Open terminals and scripts per workspace key; rows subscribe to their own workspace key. */
  workspaceTerminals: KeyedStore<WorkspaceTerminals>;
  /** Aggregated descendant running/active/urgency summaries computed once at top level; rows read
   *  their own key (`useKeyed`) so a status change re-renders only the rows it touches. */
  descendantSummary: KeyedStore<NodeDescendantSummary>;
  /** Archive safety follows SDK chat links even when the sidebar doesn't show them. */
  archiveChildCounts: KeyedStore<number>;
  activeArchiveAncestors: KeyedStore<boolean>;
  activeArchiveWorkspaces: KeyedStore<boolean>;
  /** Workspace key → sole chat key, or null when multiple chats exist. Includes hidden chats. */
  soleArchiveChats: KeyedStore<string | null>;
  /** Folded project capsules subscribe to their own aggregate. */
  projectSummary: KeyedStore<NodeDescendantSummary>;
  /** Agents that currently have live background work, replacing per-node `useAgent` hooks. */
  backgroundWorkAgentKeys: ReadonlySet<string>;
  /** The git worktree of each session folder on the plugin's own host, keyed by `worktreeKey(hostId, cwd)`;
   *  folders outside git and other hosts' folders are absent. */
  worktrees: KeyedStore<Extract<WorktreeInfo, { kind: "git" }>>;
  /** Whether AI rename has a title plugin to answer it on a host; computed once at top level. */
  retitleAvailable(hostId: string): boolean;
  isProjectOpen(projectKey: string): boolean;
  isNodeOpen(nodeKey: string, hasChildren: boolean): boolean;
  toggleProject(projectKey: string): void;
  toggleNode(nodeKey: string, hasChildren: boolean): void;
  setNodesOpen(nodeKeys: readonly string[], open: boolean): void;
  /** Groups closed by default (a project's idle workspaces); the choice is saved like the rest. */
  isGroupOpen(key: string): boolean;
  toggleGroup(key: string): void;
  /** First among siblings (`hoistLevelPins`); stays visible under a folded parent in Project grouping. */
  isLevelPinned(nodeKey: string): boolean;
  toggleLevelPin(nodeKey: string): void;
  /** Pinned to the pinned section: an agent ref key (saved in the sidebar state, #36). */
  isTopPinned(agentKey: string): boolean;
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
  /** The chat folder's project, drawn as "General". */
  isChatProject(projectKey: string): boolean;
  /** A project's top-level row with nothing active in it, or under it, for `olderAfterDays`; it
   *  folds into the project's "Inactive" group (see `olderSessions`). */
  isOlderRoot(nodeKey: string): boolean;
  /** True for the row briefly highlighted after a jump to it (a pointer row's root). */
  flashing: KeyedStore<boolean>;
  /** Pre-clear activity timestamps kept while Paseo #11648 stamps updatedAt on read. */
  activityFreezes?: ActivityFreezeMap;
  /** Opens the project, highlights the row and scrolls it into view. */
  reveal(projectKey: string, rowKey: string): void;
  /** Scrolls the list so the row's own line shows, when it is out of view. */
  scrollToRow(key: string): void;
  openContextMenu(
    title: string,
    x: number,
    y: number,
    items: readonly ContextMenuItem[],
    details?: ReactNode,
    showDetailsOnWeb?: boolean,
  ): void;
  canDragSessions: boolean;
  /** True while project headers show up/down buttons instead of their rows. */
  reordering: boolean;
  /** Moves a project one place up (-1) or down (+1). */
  moveProject(key: string, delta: -1 | 1): void;
  /** Moves a project to the first or last position among its reorder peers. */
  moveProjectToEdge(key: string, edge: "top" | "bottom"): void;
  /** Each project's place among its move/drag peers (all pins, or same-host automatic rank ties). */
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
  /** True while at least one row is selected or explicit multi-select mode is active. */
  selectionActive: boolean;
  /** Selected row keys (`true` when selected); toggling one row re-renders only that row. */
  selectedRows: KeyedStore<boolean>;
  /** Handles a row click with optional Ctrl/Cmd/Shift modifiers. Returns true if the row should open. */
  handleRowSelect(key: string, modifiers: SelectionModifiers): boolean;
  /** Explicitly toggles one row's selection (e.g. checkbox click or context menu). */
  toggleSelectRow(key: string, enterMode?: boolean): void;
  /** Keeps the latest live descriptor for a rendered row so batch actions always read fresh state. */
  setRowDescriptor(key: string, descriptor: SelectedRowDescriptor | null): void;
  /** Opens the batch context menu when right-clicking a selected row. */
  openBatchContextMenu(x: number, y: number): void;
  /** Selects these rows and asks to archive them all, as the batch archive does. The rows must be
   *  drawn (their group open) for the dialog to list them. */
  archiveRows(keys: readonly string[]): void;
  /** Unread agents in the row and below it (sub-agents' finished turns included). */
  unreadUnder(nodeKey: string): readonly string[];
  /** Unread agents in the project's rows and below them. */
  unreadInProject(projectKey: string): readonly string[];
  /** Clears these agents' unread marks on their hosts. */
  markRead(agentKeys: readonly string[]): void;
}

export const NO_POINTERS: readonly TreePointer[] = [];

export const NO_NODES: readonly TreeNode[] = [];

export const IDLE_CONTINUES: readonly boolean[] = [false];


export const EMPTY_MID_TRAIL: Trail = { continues: [], last: false };

export interface RunningBadge {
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
