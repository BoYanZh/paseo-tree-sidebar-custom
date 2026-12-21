import { runningSubtasks, type AgentStatusEntry, type NodeDescendantSummary, type SidebarBucket } from "./sidebar-perf";
import { sessionActivityMs, sortTreeNodesByMode, type NodeMeta } from "./sidebar-logic";
import type { SidebarGrouping, SidebarSortMode } from "./sidebar-settings";
import { hoistLevelPins, type ProjectTree, type TreeNode } from "./tree";

export const SESSION_SECTIONS = ["needsInput", "review", "running", "done"] as const;
type SessionSection = (typeof SESSION_SECTIONS)[number];

const SESSION_PRIORITY = {
  needs_input: 0,
  failed: 1,
  attention: 1,
  running: 2,
  done: 3,
} satisfies Record<SidebarBucket, number>;

function chatBucket(node: TreeNode, status: ReadonlyMap<string, AgentStatusEntry>): SidebarBucket {
  const agent = node.kind === "agent" ? node.key : node.agentKey;
  const own = agent ? status.get(agent) : undefined;
  return own?.pendingPermission ? "needs_input" : (own?.bucket ?? "done");
}

type Summaries = ReadonlyMap<string, NodeDescendantSummary>;

/** Section/host priority of an intact tree, not the status mark of its root chat. */
function treePriority(node: TreeNode, status: ReadonlyMap<string, AgentStatusEntry>, summaries: Summaries): number {
  const own = chatBucket(node, status);
  // A finished, unread turn is not a request for input. Keep showing the work it delegated.
  if ((own === "done" || own === "attention") && runningSubtasks(summaries.get(node.key)) > 0) return SESSION_PRIORITY.running;
  return SESSION_PRIORITY[own];
}

interface ProjectSessionRank {
  readonly priority: number;
  readonly lastPromptMs: number;
  readonly lastChatCreatedMs?: number;
}

export const DEFAULT_PROJECT_SESSION_RANK: ProjectSessionRank = { priority: SESSION_PRIORITY.done, lastPromptMs: 0 };

export function projectRankTime(rank: ProjectSessionRank): number {
  return rank.lastPromptMs || rank.lastChatCreatedMs || 0;
}

export interface ProjectRankSnapshot {
  readonly activeProjectKey: string | null;
  readonly ranks: ReadonlyMap<string, ProjectSessionRank>;
}

export function reconcileProjectRanks(
  previous: ProjectRankSnapshot | null,
  activeProjectKey: string | null,
  liveRanks: ReadonlyMap<string, ProjectSessionRank> | null,
): ProjectRankSnapshot | null {
  if (!liveRanks) return null;
  if (!previous || (activeProjectKey !== null && activeProjectKey !== previous.activeProjectKey)) {
    return { activeProjectKey, ranks: liveRanks };
  }

  // Archiving the selected chat can clear the selection before another project opens.
  // Keep the previous ranks and their tie order. A project can appear before its first chat.
  let added: Map<string, ProjectSessionRank> | undefined;
  for (const [key, rank] of liveRanks) {
    const held = previous.ranks.get(key);
    if (!held || (held === DEFAULT_PROJECT_SESSION_RANK && rank !== held)) {
      (added ??= new Map(previous.ranks)).set(key, rank);
    }
  }
  return added ? { ...previous, ranks: added } : previous;
}

/** Rank the full tree, including folded and pinned chats. Output must not move projects. */
export function projectSessionRanks(
  blocks: readonly ProjectTree[], status: ReadonlyMap<string, AgentStatusEntry>,
  nodeMeta: ReadonlyMap<string, NodeMeta>, agentWorkspace: ReadonlyMap<string, string>,
): ReadonlyMap<string, ProjectSessionRank> {
  const ranks = new Map<string, ProjectSessionRank>();
  for (const block of blocks) {
    let priority = SESSION_PRIORITY.done;
    let lastPromptMs = 0;
    let lastChatCreatedMs = 0;
    const visit = (node: TreeNode, isRoot: boolean): void => {
      if (node.kind === "agent" || node.agentKey !== null) {
        const agentKey = node.kind === "agent" ? node.key : node.agentKey;
        lastChatCreatedMs = Math.max(lastChatCreatedMs, (agentKey ? nodeMeta.get(agentKey)?.createdMs : undefined) ?? 0);
        const bucket = chatBucket(node, status);
        // Nested failures are shown on the child and capsule, not promoted to project urgency.
        if (isRoot || bucket !== "failed") priority = Math.min(priority, SESSION_PRIORITY[bucket]);
        // The SDK exposes last user input on the workspace, not on individual chats. A delegated
        // sub-agent running in the same shared workspace can advance the workspace's `lastPromptAt`
        // past this chat's own activity, so cap each chat's contribution at its own activity time.
        const ws = node.kind === "workspace" ? node.key : agentWorkspace.get(node.key);
        if (ws) {
          const wsPromptMs = nodeMeta.get(ws)?.lastPromptMs ?? 0;
          const chatMs = sessionActivityMs(node, nodeMeta);
          lastPromptMs = Math.max(lastPromptMs, chatMs > 0 ? Math.min(wsPromptMs, chatMs) : wsPromptMs);
        }
      }
      for (const child of node.children) visit(child, false);
    };
    for (const root of block.roots) visit(root, true);
    const rank = { priority, lastPromptMs, lastChatCreatedMs };
    ranks.set(block.projectKey, priority === SESSION_PRIORITY.done && projectRankTime(rank) === 0 ? DEFAULT_PROJECT_SESSION_RANK : rank);
  }
  return ranks;
}

/** Pinned blocks keep their saved order across hosts; other projects use chat rank, then baseline order. */
export function orderProjectBlocks<T extends { projectKey: string }>(
  blocks: readonly T[], ranks: ReadonlyMap<string, ProjectSessionRank>, pinIndex?: (projectKey: string) => number | undefined,
): T[] {
  const rank = (key: string) => ranks.get(key) ?? DEFAULT_PROJECT_SESSION_RANK;
  return [...blocks].sort((a, b) => {
    const aPin = pinIndex?.(a.projectKey);
    const bPin = pinIndex?.(b.projectKey);
    if (aPin !== undefined || bPin !== undefined) return (aPin ?? Infinity) - (bPin ?? Infinity);
    const left = rank(a.projectKey);
    const right = rank(b.projectKey);
    return left.priority - right.priority || projectRankTime(right) - projectRankTime(left);
  });
}

/** Host groups follow execution location. Other groups follow cross-host delegation when both ends are visible. */
export function sessionTreeParents(
  grouping: SidebarGrouping,
  parents: ReadonlyMap<string, string | null>,
  children: ReadonlyMap<string, { hostId: string }>,
  agents: ReadonlyMap<string, { hostId: string }>,
  canNestAcrossHosts: (child: string, parent: string) => boolean,
): ReadonlyMap<string, string> {
  const links = new Map<string, string>();
  for (const [child, parent] of parents) {
    if (!parent) continue;
    const childHost = children.get(child)?.hostId;
    const parentHost = agents.get(parent)?.hostId;
    if (!childHost || !parentHost) continue;
    if (childHost === parentHost || (grouping !== "host" && canNestAcrossHosts(child, parent))) {
      links.set(child, parent);
    }
  }
  return links;
}

/** Rank intact session trees; equal ranks keep their order. */
export function sortSessionRootsByPriority<T extends { node: TreeNode }>(
  rows: readonly T[], status: ReadonlyMap<string, AgentStatusEntry>, summaries: Summaries,
): T[] {
  return rows.map((row) => ({ row, rank: treePriority(row.node, status, summaries) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ row }) => row);
}

/** Keep trees intact, but order the roots in each section by the timestamp shown on that chat. */
export function sectionSessionRootsByStatus<T extends { node: TreeNode }>(
  rows: readonly T[], status: ReadonlyMap<string, AgentStatusEntry>, summaries: Summaries, nodeMeta?: ReadonlyMap<string, NodeMeta>,
): (readonly [SessionSection, readonly T[]])[] {
  const groups = SESSION_SECTIONS.map(() => [] as T[]);
  for (const row of rows) groups[treePriority(row.node, status, summaries)].push(row);
  if (nodeMeta) {
    for (const group of groups) group.sort((a, b) => sessionActivityMs(b.node, nodeMeta) - sessionActivityMs(a.node, nodeMeta));
  }
  return SESSION_SECTIONS.map((key, i) => [key, groups[i]] as const).filter(([, group]) => group.length > 0);
}

type SessionOrder = {
  sortMode: SidebarSortMode;
  nodeMeta: ReadonlyMap<string, NodeMeta>;
  levelPinOrder: ReadonlyMap<string, number>;
};

/** Sorts and pins whole roots across projects, without changing their parent/child ownership. */
export function orderSessionRoots<T extends { node: TreeNode }>(rows: readonly T[], options: SessionOrder): T[] {
  if (rows.length <= 1) return [...rows];
  const byKey = new Map<string, T>();
  for (const row of rows) byKey.set(row.node.key, row);
  const baseNodes =
    options.sortMode === "manual"
      ? rows.map(({ node }) => node)
      : sortTreeNodesByMode(rows.map(({ node }) => node), options.sortMode, options.nodeMeta);
  const pinnedNodes = hoistLevelPins(baseNodes, options.levelPinOrder, options.sortMode === "manual");
  return pinnedNodes.map((node) => {
    const row = byKey.get(node.key)!;
    return row.node === node ? row : { ...row, node };
  });
}

/** Orders roots of one host by attention priority, with sort mode and pins breaking ties. */
export function orderHostSessionRoots<T extends { node: TreeNode }>(
  rows: readonly T[],
  options: SessionOrder & { status: ReadonlyMap<string, AgentStatusEntry>; summaries: Summaries },
): T[] {
  return sortSessionRootsByPriority(orderSessionRoots(rows, options), options.status, options.summaries);
}

/** Picks the project that a host header's "New workspace" button opens: active project on that host (if non-chat), else first non-chat project, else first project. */
export function pickHostNewWorkspaceProject<T extends { key: string }>(
  projects: readonly T[],
  preferredProjectKey: string | null,
  isChatProject: (projectKey: string) => boolean,
): T | null {
  if (projects.length === 0) return null;
  if (preferredProjectKey) {
    const preferred = projects.find((project) => project.key === preferredProjectKey);
    if (preferred && !isChatProject(preferred.key)) return preferred;
  }
  return projects.find((project) => !isChatProject(project.key)) ?? projects[0] ?? null;
}
