// Pure sidebar performance helpers: coarse activity bucketing and O(N) tree status aggregation.
import type { Lane, ProjectTree, TreeNode } from "./tree";
import type { WorktreeInfo } from "./project-rpc";

export type SidebarBucket = "needs_input" | "failed" | "running" | "attention" | "done";

/** States used when aggregating project and descendant urgency, most urgent first. */
export const URGENT_BUCKETS: readonly SidebarBucket[] = [
  "needs_input",
  "failed",
  "running",
  "attention",
];

/** Bucket width (ms) used to quantize `lastActivityAt` in `last_activity` sort mode. */
export const ACTIVITY_BUCKET_MS = 15_000;

export function quantizeActivityMs(ms: number, bucketMs: number = ACTIVITY_BUCKET_MS): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  if (!Number.isFinite(bucketMs) || bucketMs <= 1) return Math.floor(ms);
  return Math.floor(ms / bucketMs) * bucketMs;
}

export interface AgentStatusEntry {
  readonly bucket: SidebarBucket;
  readonly activeTurn: boolean;
  readonly pendingPermission?: boolean;
}

export interface NodeDescendantSummary {
  /** Total number of descendant nodes (workspaces + agents) under this node. */
  readonly totalCount: number;
  /** Number of descendant agents currently in the `"running"` bucket. */
  readonly runningCount: number;
  /** Running provider subtasks belonging to this chat or any nested chat. Never includes background work. */
  readonly providerRunningCount: number;
  /** True if any descendant agent has an active turn (`running` or `initializing`). */
  readonly hasActiveDescendants: boolean;
  /** True if any descendant agent currently has a pending permission request. */
  readonly hasPendingPermission: boolean;
  /** Most urgent bucket across all descendant agents, or `"done"` if none is urgent. */
  readonly urgentBelow: SidebarBucket;
  /** Descendant agents waiting for input (a permission or a question). */
  readonly needsCount: number;
  /** Descendant agents whose last turn failed. */
  readonly failedCount: number;
  /** Descendant agents with a finished result that has not been viewed. */
  readonly attentionCount: number;
}

function urgentRank(bucket: SidebarBucket): number {
  const idx = URGENT_BUCKETS.indexOf(bucket);
  return idx === -1 ? URGENT_BUCKETS.length : idx;
}

function rankToBucket(rank: number): SidebarBucket {
  return rank < URGENT_BUCKETS.length ? URGENT_BUCKETS[rank]! : "done";
}

function nodeAgentKey(node: TreeNode): string | null {
  return node.kind === "agent" ? node.key : node.agentKey;
}

const NO_LINKED_AGENTS: ReadonlySet<string> = new Set();

function summarizeChildren(
  children: readonly TreeNode[],
  summaryOf: (child: TreeNode) => NodeDescendantSummary | undefined,
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  providerRunningCount = 0,
  linkedAgents = NO_LINKED_AGENTS,
  providerCounts?: ReadonlyMap<string, number>,
): NodeDescendantSummary {
  let totalCount = linkedAgents.size;
  let runningCount = 0;
  let needsCount = 0;
  let failedCount = 0;
  let attentionCount = 0;
  let hasActiveDescendants = false;
  let hasPendingPermission = false;
  let bestRank = URGENT_BUCKETS.length;

  function countAgent(agent: string | null) {
    const status = agent === null ? undefined : agentStatus.get(agent);
    if (!status) return;
    if (status.bucket === "needs_input") needsCount += 1;
    else if (status.bucket === "running" && !status.pendingPermission) runningCount += 1;
    else if (status.bucket === "failed") failedCount += 1;
    else if (status.bucket === "attention") attentionCount += 1;
    hasActiveDescendants ||= status.activeTurn;
    hasPendingPermission ||= status.pendingPermission === true;
    bestRank = Math.min(bestRank, urgentRank(status.bucket));
  }

  for (const child of children) {
    const summary = summaryOf(child);
    totalCount += 1 + (summary?.totalCount ?? 0);
    if (summary) {
      runningCount += summary.runningCount;
      providerRunningCount += summary.providerRunningCount;
      needsCount += summary.needsCount;
      failedCount += summary.failedCount;
      attentionCount += summary.attentionCount;
      hasActiveDescendants ||= summary.hasActiveDescendants;
      hasPendingPermission ||= summary.hasPendingPermission;
      bestRank = Math.min(bestRank, urgentRank(summary.urgentBelow));
    }
    countAgent(nodeAgentKey(child));
  }
  for (const key of linkedAgents) {
    countAgent(key);
    providerRunningCount += providerCounts?.get(key) ?? 0;
  }

  return {
    totalCount, providerRunningCount, runningCount, hasActiveDescendants, hasPendingPermission,
    urgentBelow: rankToBucket(bestRank), needsCount, failedCount, attentionCount,
  };
}

/**
 * Single bottom-up O(N) pass over the project forest that computes each node's descendant
 * count, running count, active-turn flag, pending-permission flag, and most urgent state.
 * Replaces per-row `useAgents` subscriptions and recursive render-time tree walks.
 */
export function computeDescendantSummaries(
  blocks: readonly ProjectTree[],
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  providerCounts?: ReadonlyMap<string, number>,
): ReadonlyMap<string, NodeDescendantSummary> {
  const summaries = new Map<string, NodeDescendantSummary>();

  const visit = (node: TreeNode): NodeDescendantSummary => {
    const agent = nodeAgentKey(node);
    const ownProviderCount = agent ? providerCounts?.get(agent) ?? 0 : 0;
    const summary = summarizeChildren(node.children, visit, agentStatus, ownProviderCount);
    summaries.set(node.key, summary);
    return summary;
  };

  for (const block of blocks) {
    for (const root of block.roots) {
      visit(root);
    }
  }

  return summaries;
}

export const PROJECT_INDICATOR_SEP = "\u001f";

/** Project headers include root rows, idle workspaces and sessions represented by cross-project pointers. */
export function computeProjectSummaries(
  blocks: readonly ProjectTree[],
  summaries: ReadonlyMap<string, NodeDescendantSummary>,
  agentStatus: ReadonlyMap<string, AgentStatusEntry>,
  providerCounts?: ReadonlyMap<string, number>,
  workspaceIndicators: readonly { readonly key: string; readonly items: readonly unknown[] }[] = [],
): ReadonlyMap<string, NodeDescendantSummary> {
  const result = new Map(blocks.map((block) => [
    block.projectKey,
    summarizeChildren(
      [...block.roots, ...(block.idle ?? [])],
      (node) => summaries.get(node.key),
      agentStatus,
      0,
      new Set(block.pointers?.flatMap((pointer) => pointer.agents)),
      providerCounts,
    ),
  ]));
  // Workspace indicators also cover chats omitted from the tree. They are lower bounds,
  // not extra chats: adding them would double-count agents already represented above.
  for (const group of workspaceIndicators) {
    const sep = group.key.lastIndexOf(PROJECT_INDICATOR_SEP);
    if (sep <= 0 || group.items.length === 0) continue;
    const key = group.key.slice(0, sep);
    const bucket = group.key.slice(sep + 1) as SidebarBucket;
    const summary = result.get(key);
    if (!summary || !URGENT_BUCKETS.includes(bucket)) continue;
    const n = group.items.length;
    result.set(key, {
      ...summary,
      totalCount: Math.max(summary.totalCount, n),
      runningCount: Math.max(summary.runningCount, bucket === "running" ? n : 0),
      needsCount: Math.max(summary.needsCount, bucket === "needs_input" ? n : 0),
      failedCount: Math.max(summary.failedCount, bucket === "failed" ? n : 0),
      attentionCount: Math.max(summary.attentionCount, bucket === "attention" ? n : 0),
      hasActiveDescendants: summary.hasActiveDescendants || bucket === "running",
      urgentBelow: rankToBucket(Math.min(urgentRank(summary.urgentBelow), urgentRank(bucket))),
    });
  }
  return result;
}

/**
 * Single O(P) pass computing each project's `{ index, last }` position among its reorder peers.
 */
export function computeProjectIndex(
  blocks: readonly { readonly projectKey: string }[],
  groupOf: (projectKey: string) => string | null,
): ReadonlyMap<string, { index: number; last: number }> {
  const groups = new Map<string | null, string[]>();
  for (const block of blocks) {
    const group = groupOf(block.projectKey);
    let list = groups.get(group);
    if (!list) {
      list = [];
      groups.set(group, list);
    }
    list.push(block.projectKey);
  }
  const map = new Map<string, { index: number; last: number }>();
  for (const keys of groups.values()) {
    const last = keys.length - 1;
    for (let index = 0; index < keys.length; index += 1) {
      map.set(keys[index]!, { index, last });
    }
  }
  return map;
}

export function runningSubtasks(summary: NodeDescendantSummary | undefined): number {
  return summary ? summary.runningCount + summary.providerRunningCount : 0;
}

export function sameDescendantSummary(a: NodeDescendantSummary, b: NodeDescendantSummary): boolean {
  return (
    a.totalCount === b.totalCount &&
    a.runningCount === b.runningCount &&
    a.providerRunningCount === b.providerRunningCount &&
    a.needsCount === b.needsCount &&
    a.failedCount === b.failedCount &&
    a.attentionCount === b.attentionCount &&
    a.hasActiveDescendants === b.hasActiveDescendants &&
    a.hasPendingPermission === b.hasPendingPermission &&
    a.urgentBelow === b.urgentBelow
  );
}

type GitWorktree = Extract<WorktreeInfo, { kind: "git" }>;

export function sameGitWorktree(a: GitWorktree, b: GitWorktree): boolean {
  return (
    a.worktreePath === b.worktreePath &&
    a.mainWorktreePath === b.mainWorktreePath &&
    a.isMain === b.isMain &&
    a.branch === b.branch &&
    a.defaultBranch === b.defaultBranch &&
    a.head === b.head &&
    a.detached === b.detached
  );
}

export function sameLane(a: Lane, b: Lane): boolean {
  return a.joinAbove === b.joinAbove && a.joinBelow === b.joinBelow;
}

export function sameBranchList<B extends { readonly label: string; readonly worktreePath: string | null; readonly count: number }>(
  a: readonly B[],
  b: readonly B[],
): boolean {
  return (
    a.length === b.length &&
    a.every((entry, i) => entry.label === b[i]!.label && entry.worktreePath === b[i]!.worktreePath && entry.count === b[i]!.count)
  );
}

export function sameTerminalBucket<T extends { readonly key: string }>(
  a: { readonly terminals: readonly T[]; readonly scripts: readonly T[] },
  b: { readonly terminals: readonly T[]; readonly scripts: readonly T[] },
): boolean {
  return (
    a.terminals.length === b.terminals.length &&
    a.scripts.length === b.scripts.length &&
    (a.terminals[0]?.key ?? "") === (b.terminals[0]?.key ?? "") &&
    (a.scripts[0]?.key ?? "") === (b.scripts[0]?.key ?? "")
  );
}

/**
 * The next map with every value that did not change kept as the previous object, and the previous
 * map itself when nothing changed, so rows reading one key re-render only when their value does.
 */
export function shareUnchanged<V>(
  previous: ReadonlyMap<string, V>,
  next: ReadonlyMap<string, V>,
  same: (a: V, b: V) => boolean,
): ReadonlyMap<string, V> {
  let changed = previous.size !== next.size;
  const result = new Map<string, V>();
  for (const [key, value] of next) {
    const old = previous.get(key);
    if (old !== undefined && (old === value || same(old, value))) result.set(key, old);
    else {
      result.set(key, value);
      changed = true;
    }
  }
  return changed ? result : previous;
}

/** The branches shown on a row's line: the first `max`, and how many more there are. */
export function shownBranches<T>(branches: readonly T[], max = 2): { shown: readonly T[]; more: number } {
  return branches.length <= max ? { shown: branches, more: 0 } : { shown: branches.slice(0, max), more: branches.length - max };
}
