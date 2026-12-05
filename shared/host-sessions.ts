import type { AgentStatusEntry, SidebarBucket } from "./sidebar-perf";
import { sortTreeNodesByMode, type NodeMeta } from "./sidebar-logic";
import type { SidebarSortMode } from "./sidebar-settings";
import { hoistLevelPins, type TreeNode } from "./tree";

const SESSION_PRIORITY = {
  needs_input: 0,
  failed: 1,
  attention: 1,
  running: 2,
  done: 3,
} satisfies Record<SidebarBucket, number>;

export function retainSameHostParents(
  parents: ReadonlyMap<string, string | null>,
  children: ReadonlyMap<string, { hostId: string }>,
  agents: ReadonlyMap<string, { hostId: string }>,
): ReadonlyMap<string, string | null> {
  const localParents = new Map<string, string>();
  for (const [child, parent] of parents) {
    if (!parent) continue;
    const hostId = children.get(child)?.hostId;
    if (hostId && hostId === agents.get(parent)?.hostId) localParents.set(child, parent);
  }
  return localParents;
}

/** Every visible branch ranks by the child that most needs attention. Equal ranks keep their order. */
export function sortSessionRootsByPriority<T extends { node: TreeNode }>(
  rows: readonly T[],
  status: ReadonlyMap<string, AgentStatusEntry>,
): T[] {
  const rank = (node: TreeNode): number => {
    const agent = node.kind === "agent" ? node.key : node.agentKey;
    const own = agent ? status.get(agent) : undefined;
    let best = own ? SESSION_PRIORITY[own.pendingPermission ? "needs_input" : own.bucket] : SESSION_PRIORITY.done;
    for (const child of node.children) {
      if (best === SESSION_PRIORITY.needs_input) break;
      best = Math.min(best, rank(child));
    }
    return best;
  };
  return rows.map((row) => ({ row, rank: rank(row.node) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ row }) => row);
}

/** Orders all root sessions of one host by attention priority, with sortMode and level pins breaking ties across projects. */
export function orderHostSessionRoots<T extends { node: TreeNode }>(
  rows: readonly T[],
  options: {
    status: ReadonlyMap<string, AgentStatusEntry>;
    sortMode: SidebarSortMode;
    nodeMeta: ReadonlyMap<string, NodeMeta>;
    levelPinOrder: ReadonlyMap<string, number>;
  },
): T[] {
  if (rows.length <= 1) return [...rows];
  const byKey = new Map<string, T>();
  for (const row of rows) byKey.set(row.node.key, row);
  const baseNodes =
    options.sortMode === "manual"
      ? rows.map(({ node }) => node)
      : sortTreeNodesByMode(rows.map(({ node }) => node), options.sortMode, options.nodeMeta);
  const pinnedNodes = hoistLevelPins(baseNodes, options.levelPinOrder, options.sortMode === "manual");
  const orderedRows = pinnedNodes.map((node) => {
    const row = byKey.get(node.key)!;
    return row.node === node ? row : { ...row, node };
  });
  return sortSessionRootsByPriority(orderedRows, options.status);
}
