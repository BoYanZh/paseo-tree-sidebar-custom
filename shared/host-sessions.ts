import type { AgentStatusEntry, SidebarBucket } from "./sidebar-perf";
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

function chatPriority(node: TreeNode, status: ReadonlyMap<string, AgentStatusEntry>): number {
  const agent = node.kind === "agent" ? node.key : node.agentKey;
  const own = agent ? status.get(agent) : undefined;
  return own ? SESSION_PRIORITY[own.pendingPermission ? "needs_input" : own.bucket] : SESSION_PRIORITY.done;
}

interface ProjectSessionRank {
  readonly priority: number;
  readonly lastPromptMs: number;
}

export const DEFAULT_PROJECT_SESSION_RANK: ProjectSessionRank = { priority: SESSION_PRIORITY.done, lastPromptMs: 0 };

/** Rank the full tree, including folded and pinned chats. Output must not move projects. */
export function projectSessionRanks(
  blocks: readonly ProjectTree[], status: ReadonlyMap<string, AgentStatusEntry>,
  nodeMeta: ReadonlyMap<string, NodeMeta>, agentWorkspace: ReadonlyMap<string, string>,
): ReadonlyMap<string, ProjectSessionRank> {
  const ranks = new Map<string, ProjectSessionRank>();
  for (const block of blocks) {
    let priority = SESSION_PRIORITY.done;
    let lastPromptMs = 0;
    const visit = (node: TreeNode): void => {
      if (node.kind === "agent" || node.agentKey !== null) {
        priority = Math.min(priority, chatPriority(node, status));
        // The SDK exposes last user input on the workspace, not on individual chats.
        const ws = node.kind === "workspace" ? node.key : agentWorkspace.get(node.key);
        if (ws) lastPromptMs = Math.max(lastPromptMs, nodeMeta.get(ws)?.lastPromptMs ?? 0);
      }
      for (const child of node.children) visit(child);
    };
    for (const root of block.roots) visit(root);
    ranks.set(block.projectKey, { priority, lastPromptMs });
  }
  return ranks;
}

/** Rank projects across hosts; exact ties retain the baseline order. */
export function orderProjectBlocks<T extends { projectKey: string }>(
  blocks: readonly T[], ranks: ReadonlyMap<string, ProjectSessionRank>,
): T[] {
  const rank = (key: string) => ranks.get(key) ?? DEFAULT_PROJECT_SESSION_RANK;
  return [...blocks].sort((a, b) => {
    const left = rank(a.projectKey);
    const right = rank(b.projectKey);
    return left.priority - right.priority || right.lastPromptMs - left.lastPromptMs;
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

/** Rank each row by its own chat. Equal ranks keep their order. */
export function sortSessionRootsByPriority<T extends { node: TreeNode }>(
  rows: readonly T[],
  status: ReadonlyMap<string, AgentStatusEntry>,
): T[] {
  return rows.map((row) => ({ row, rank: chatPriority(row.node, status) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ row }) => row);
}

/** Keep trees intact, but order the roots in each section by the timestamp shown on that chat. */
export function sectionSessionRootsByStatus<T extends { node: TreeNode }>(
  rows: readonly T[], status: ReadonlyMap<string, AgentStatusEntry>, nodeMeta?: ReadonlyMap<string, NodeMeta>,
): (readonly [SessionSection, readonly T[]])[] {
  const groups = SESSION_SECTIONS.map(() => [] as T[]);
  for (const row of rows) groups[chatPriority(row.node, status)].push(row);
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
  options: SessionOrder & { status: ReadonlyMap<string, AgentStatusEntry> },
): T[] {
  return sortSessionRootsByPriority(orderSessionRoots(rows, options), options.status);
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
