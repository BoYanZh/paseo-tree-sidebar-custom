// Pure tree building: no React, no Paseo runtime. Keys are entity ref keys.
//
// Depth means parentage and nothing else: an agent sits directly under the agent that started
// it, wherever it runs, even in another project: a session started from another project's session
// sits under that session, and its own project shows a pointer to it instead. Where it runs (a
// worktree workspace) is an attribute of its row, not a level of the tree.
//
// Every row is an agent. The first root agent of a workspace is drawn as a workspace node with
// `agentKey` set, so its row also carries what Paseo keeps per workspace (title, pin, diff,
// worktree); further root agents in the same workspace are plain agent rows beside it. The only
// rows that are not agents are workspaces with none: under the agent that created them, or else in
// their project's idle group.

export interface TreeInput {
  /** Workspace keys in display order. */
  readonly workspaces: readonly string[];
  /** Agent keys in display order. */
  readonly agents: readonly string[];
  readonly workspaceProject: ReadonlyMap<string, string>;
  /** The agent that created the workspace, when Paseo recorded one. */
  readonly workspaceParentAgent: ReadonlyMap<string, string | null>;
  readonly agentWorkspace: ReadonlyMap<string, string>;
  readonly agentParent: ReadonlyMap<string, string | null>;
}

export type TreeNode =
  | {
      readonly kind: "workspace";
      readonly key: string;
      /** The agent the row stands for; null for a workspace with no agent (an empty row). */
      readonly agentKey: string | null;
      readonly children: readonly TreeNode[];
    }
  | {
      readonly kind: "agent";
      readonly key: string;
      /**
       * True for the first agent (by display order) in its workspace. A workspace's diff is one
       * number for the whole worktree, so only this agent's row carries it.
       */
      readonly ownsWorkspace: boolean;
      /** The project the agent runs in, set only when it differs from its parent's. */
      readonly foreignProject?: string | null;
      readonly children: readonly TreeNode[];
    };

export interface ProjectTree {
  readonly projectKey: string;
  readonly roots: readonly TreeNode[];
  /** Sessions of this project drawn under a root that lives in another project. */
  readonly pointers?: readonly TreePointer[];
  /** Empty workspace rows no agent claims, drawn in a collapsible group after the rest. */
  readonly idle?: readonly TreeNode[];
}

/** One row standing for this project's sessions that sit under another project's root row. */
export interface TreePointer {
  readonly key: string;
  /** The project whose block holds the root row. */
  readonly rootProject: string;
  /** The top-level row they sit under, and the agent it stands for when it has one. */
  readonly rootKey: string;
  readonly rootAgent: string | null;
  /** This project's agents under that root, in tree order (empty workspaces are not counted). */
  readonly agents: readonly string[];
}

export function buildTree(input: TreeInput): ProjectTree[] {
  const { workspaces, agents, agentWorkspace, agentParent, workspaceParentAgent } = input;
  const known = new Set(agents.filter((a) => agentWorkspace.has(a)));
  const projectOfWorkspace = (workspace: string | undefined) =>
    workspace ? (input.workspaceProject.get(workspace) ?? null) : null;
  const projectOfAgent = (agent: string) => projectOfWorkspace(agentWorkspace.get(agent));

  // Parent links that point at a known agent, with cycles cut.
  const parentOf = new Map<string, string>();
  for (const agent of known) {
    const parent = agentParent.get(agent) ?? null;
    if (parent && known.has(parent) && parent !== agent) parentOf.set(agent, parent);
  }
  for (const agent of known) {
    const seen = new Set<string>([agent]);
    let current = parentOf.get(agent);
    while (current) {
      if (seen.has(current)) {
        parentOf.delete(agent);
        break;
      }
      seen.add(current);
      current = parentOf.get(current);
    }
  }

  const childAgents = new Map<string, string[]>();
  const rootAgentsOf = new Map<string, string[]>();
  const agentCount = new Map<string, number>();
  for (const agent of agents) {
    if (!known.has(agent)) continue;
    const workspace = agentWorkspace.get(agent)!;
    agentCount.set(workspace, (agentCount.get(workspace) ?? 0) + 1);
    const parent = parentOf.get(agent);
    if (parent) push(childAgents, parent, agent);
    else push(rootAgentsOf, workspace, agent);
  }

  // A workspace with no agent of its own yet still belongs under the agent that created it.
  const emptyCreated = new Map<string, string[]>();
  const placedUnderAgent = new Set<string>();
  for (const workspace of workspaces) {
    if (agentCount.has(workspace)) continue;
    const creator = workspaceParentAgent.get(workspace) ?? null;
    if (creator && known.has(creator)) {
      push(emptyCreated, creator, workspace);
      placedUnderAgent.add(workspace);
    }
  }

  const firstInWorkspace = new Map<string, string>();
  for (const agent of agents) {
    const workspace = agentWorkspace.get(agent);
    if (workspace && known.has(agent) && !firstInWorkspace.has(workspace)) {
      firstInWorkspace.set(workspace, agent);
    }
  }
  const agentNode = (agent: string): TreeNode => ({
    kind: "agent",
    key: agent,
    ownsWorkspace: firstInWorkspace.get(agentWorkspace.get(agent)!) === agent,
    foreignProject: foreignProjectOf(agent),
    children: childrenOfAgent(agent),
  });

  function foreignProjectOf(agent: string): string | null {
    const parent = parentOf.get(agent);
    if (!parent) return null;
    const own = projectOfAgent(agent);
    return own !== null && own !== projectOfAgent(parent) ? own : null;
  }

  // Siblings that share a workspace sit together, in order of that workspace's first sibling.
  function groupByWorkspace(siblings: readonly string[]): string[] {
    const groups = new Map<string, string[]>();
    for (const agent of siblings) push(groups, agentWorkspace.get(agent)!, agent);
    return [...groups.values()].flat();
  }

  const visiting = new Set<string>();
  function childrenOfAgent(agent: string): TreeNode[] {
    if (visiting.has(agent)) return [];
    visiting.add(agent);
    const nodes: TreeNode[] = [
      ...groupByWorkspace(childAgents.get(agent) ?? []).map(agentNode),
      ...(emptyCreated.get(agent) ?? []).map(workspaceNode),
    ];
    visiting.delete(agent);
    return nodes;
  }

  function workspaceNode(workspace: string): TreeNode {
    return workspaceRows(workspace)[0];
  }

  /** The workspace's first root agent carries the workspace; any others sit beside it. */
  function workspaceRows(workspace: string): TreeNode[] {
    const [first, ...rest] = rootAgentsOf.get(workspace) ?? [];
    if (first === undefined) return [{ kind: "workspace", key: workspace, agentKey: null, children: [] }];
    return [
      { kind: "workspace", key: workspace, agentKey: first, children: childrenOfAgent(first) },
      ...rest.map(agentNode),
    ];
  }

  // Top level: workspaces holding a root agent, or holding nothing and claimed by no agent.
  // A workspace whose agents all have parents elsewhere appears only through those agents.
  const byProject = new Map<string, string[]>();
  for (const workspace of workspaces) {
    if (placedUnderAgent.has(workspace)) continue;
    const hasAgents = agentCount.has(workspace);
    if (hasAgents && !rootAgentsOf.has(workspace)) continue;
    const project = input.workspaceProject.get(workspace);
    if (project) push(byProject, project, workspace);
  }
  const blocks = new Map<string, { roots: TreeNode[]; pointers: TreePointer[]; idle: TreeNode[] }>();
  const blockOf = (project: string) => {
    let block = blocks.get(project);
    if (!block) blocks.set(project, (block = { roots: [], pointers: [], idle: [] }));
    return block;
  };
  for (const [project, keys] of byProject) {
    const block = blockOf(project);
    for (const key of keys) {
      if (agentCount.has(key)) block.roots.push(...workspaceRows(key));
      else block.idle.push(workspaceNode(key));
    }
  }
  // Pointers: per root row, this project's agents found anywhere under it, when it lives elsewhere.
  for (const rootProject of byProject.keys()) {
    for (const root of blocks.get(rootProject)!.roots) {
      const found = new Map<string, string[]>();
      const walk = (nodes: readonly TreeNode[]) => {
        for (const n of nodes) {
          if (n.kind === "agent") {
            const project = projectOfAgent(n.key);
            if (project && project !== rootProject) push(found, project, n.key);
          }
          walk(n.children);
        }
      };
      walk(root.kind === "agent" ? [root] : root.children);
      for (const [project, agents] of found) {
        blockOf(project).pointers.push({
          key: `pointer:${root.key}`,
          rootProject,
          rootKey: root.key,
          rootAgent: root.kind === "workspace" ? root.agentKey : root.key,
          agents,
        });
      }
    }
  }
  return [...blocks].map(([projectKey, block]) => ({ projectKey, ...block }));
}

function push(map: Map<string, string[]>, key: string, value: string) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** How a row's worktree color bar meets its neighbours on screen; see `checkoutLanes`. */
export interface Lane {
  /** The bar runs on into the row above: same checkout there. */
  readonly joinAbove: boolean;
  /** The bar runs on into the row below: same checkout there. */
  readonly joinBelow: boolean;
}

/**
 * Walks a project's rows in the order they are drawn, with optional visibility overrides for
 * collapsed rows, and tells each row how its checkout relates to the rows drawn above and below
 * it. Consecutive rows in one checkout form a run: one bar from top to bottom, the badge on its first
 * row. Runs only follow what is on screen, so a row after a parent's last child continues that child.
 */
export function checkoutLanes(
  roots: readonly TreeNode[],
  collapsed: ReadonlySet<string>,
  checkout: (key: string) => string | null,
  visibleChildren?: (node: TreeNode, open: boolean) => readonly TreeNode[],
): Map<string, Lane> {
  const order: string[] = [];
  const walk = (nodes: readonly TreeNode[]) => {
    for (const node of nodes) {
      order.push(node.key);
      const open = !collapsed.has(node.key);
      walk(visibleChildren ? visibleChildren(node, open) : open ? node.children : []);
    }
  };
  walk(roots);
  const lanes = new Map<string, Lane>();
  const keys = order.map(checkout);
  order.forEach((key, i) => {
    const own = keys[i];
    const above = i > 0 ? keys[i - 1] : null;
    const below = i < order.length - 1 ? keys[i + 1] : null;
    lanes.set(key, {
      joinAbove: own !== null && own === above,
      joinBelow: own !== null && own === below,
    });
  });
  return lanes;
}

/** One branch among a row's nested sessions, and how many of them work on it. */
export interface BranchCount {
  readonly key: string;
  readonly count: number;
}

/**
 * For each row, the branches its nested sessions (children, grandchildren, collapsed or not) work
 * on, most used first (ties keep the order they are drawn in). A row gets an entry only when some
 * nested session is on a branch other than the row's own, so a parent and children all in one
 * checkout say nothing: the color bar already shows that. Sessions with no known branch are left out.
 */
export function branchesBelow(
  roots: readonly TreeNode[],
  branchOf: (key: string) => string | null,
): Map<string, BranchCount[]> {
  const result = new Map<string, BranchCount[]>();
  // Returns the subtree's branches in drawn order, each with its count (the node itself included).
  const walk = (node: TreeNode): Map<string, number> => {
    const below = new Map<string, number>();
    for (const child of node.children) {
      for (const [key, n] of walk(child)) below.set(key, (below.get(key) ?? 0) + n);
    }
    const own = branchOf(node.key);
    if ([...below.keys()].some((key) => key !== own)) {
      const order = [...below.keys()];
      result.set(
        node.key,
        [...below]
          .map(([key, count]) => ({ key, count }))
          .sort((a, b) => b.count - a.count || order.indexOf(a.key) - order.indexOf(b.key)),
      );
    }
    const all = new Map<string, number>();
    if (own !== null) all.set(own, 1);
    for (const [key, n] of below) all.set(key, (all.get(key) ?? 0) + n);
    return all;
  };
  for (const root of roots) walk(root);
  return result;
}

/** A project as `worktreeProjectAliases` needs it: its key, host and root folder. */
export interface ProjectRoot {
  readonly key: string;
  readonly hostId: string;
  readonly rootPath: string;
}

/**
 * Projects Paseo opened on a linked Git worktree (a folder an agent made with `git worktree add`
 * and then worked in), each mapped to the project of that worktree's main checkout on the same
 * host. The sidebar draws such a project's sessions inside the main project, so one repository is
 * one block and parentage inside it nests. `mainCheckoutOf` gives a folder's main checkout, or
 * null when it is not a Git worktree or is not known yet. A project whose main checkout has no
 * project of its own, or that is the main checkout, keeps its own block.
 */
export function worktreeProjectAliases(
  projects: readonly ProjectRoot[],
  mainCheckoutOf: (hostId: string, rootPath: string) => string | null,
): Map<string, string> {
  const at = (hostId: string, path: string) => `${hostId}\u0000${trimSlash(path)}`;
  const byRoot = new Map<string, string>();
  for (const p of projects) if (!byRoot.has(at(p.hostId, p.rootPath))) byRoot.set(at(p.hostId, p.rootPath), p.key);
  const aliases = new Map<string, string>();
  for (const p of projects) {
    const main = mainCheckoutOf(p.hostId, p.rootPath);
    if (!main || trimSlash(main) === trimSlash(p.rootPath)) continue;
    const target = byRoot.get(at(p.hostId, main));
    if (target && target !== p.key) aliases.set(p.key, target);
  }
  return aliases;
}

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/u, "") : path;
}

/**
 * Puts rows pinned within their level first among their siblings, at every depth. `pins` gives
 * each pinned key its pin order. With `keepOrder` (manual sorting) pinned rows keep the order they
 * already have among themselves, so dragging them still works; otherwise the oldest pin goes first.
 * Returns the same arrays when no pin applies.
 */
export function hoistLevelPins(
  nodes: readonly TreeNode[],
  pins: ReadonlyMap<string, number>,
  keepOrder: boolean,
): readonly TreeNode[] {
  if (pins.size === 0) return nodes;
  let changed = false;
  const withChildren = nodes.map((node) => {
    const children = hoistLevelPins(node.children, pins, keepOrder);
    if (children === node.children) return node;
    changed = true;
    return { ...node, children };
  });
  const pinned = withChildren.filter((node) => pins.has(node.key));
  if (pinned.length === 0) return changed ? withChildren : nodes;
  if (!keepOrder) pinned.sort((a, b) => pins.get(a.key)! - pins.get(b.key)!);
  const rest = withChildren.filter((node) => !pins.has(node.key));
  const result = [...pinned, ...rest];
  return changed || result.some((node, i) => node !== nodes[i]) ? result : nodes;
}

export interface TopPinnedNode {
  readonly agentKey: string;
  readonly node: TreeNode;
  readonly projectKey: string;
}

/** The agent key a tree node represents: an agent row's own key, or a workspace row's carrier agent. */
export function nodeAgentKey(node: TreeNode): string | null {
  return node.kind === "agent" ? node.key : node.agentKey;
}

/**
 * Extracts top-pinned chat nodes (and their unpinned subtrees) out of project trees so they render
 * once in the top pinned section instead of repeating in their original groups.
 * Returned `pinned` entries follow display order (newest pin first, reversed from `topPins`).
 */
export function extractTopPinnedNodes(
  blocks: readonly ProjectTree[],
  topPins: readonly string[],
): { readonly pinned: TopPinnedNode[]; readonly blocks: ProjectTree[] } {
  if (topPins.length === 0) return { pinned: [], blocks: [...blocks] };
  const pinSet = new Set(topPins);
  const byAgent = new Map<string, TopPinnedNode>();
  const extractedAgents = new Set<string>();

  const collectAllAgents = (node: TreeNode) => {
    const key = nodeAgentKey(node);
    if (key !== null) extractedAgents.add(key);
    for (const child of node.children) collectAllAgents(child);
  };

  const pruneNodes = (nodes: readonly TreeNode[], projectKey: string): readonly TreeNode[] => {
    let changed = false;
    const out: TreeNode[] = [];
    for (const node of nodes) {
      const remainingChildren = node.children.length > 0 ? pruneNodes(node.children, projectKey) : node.children;
      const nextNode = remainingChildren === node.children ? node : { ...node, children: remainingChildren };
      if (nextNode !== node) changed = true;
      const agentKey = nodeAgentKey(nextNode);
      if (agentKey !== null && pinSet.has(agentKey) && !byAgent.has(agentKey)) {
        byAgent.set(agentKey, { agentKey, node: nextNode, projectKey });
        collectAllAgents(nextNode);
        changed = true;
      } else {
        out.push(nextNode);
      }
    }
    return changed ? out : nodes;
  };

  const pruned = blocks.map((block) => {
    const roots = pruneNodes(block.roots, block.projectKey);
    const idle = block.idle ? pruneNodes(block.idle, block.projectKey) : undefined;
    if (roots === block.roots && idle === block.idle) return block;
    return { ...block, roots, ...(idle !== undefined ? { idle } : null) };
  });

  const nextBlocks = extractedAgents.size === 0
    ? pruned
    : pruned.map((block) => {
        if (!block.pointers || block.pointers.length === 0) return block;
        const pointers = block.pointers
          .map((pointer) => {
            const agents = pointer.agents.filter((a) => !extractedAgents.has(a));
            if (agents.length === pointer.agents.length) return pointer;
            return agents.length > 0 ? { ...pointer, agents } : null;
          })
          .filter((pointer): pointer is TreePointer => pointer !== null);
        if (pointers.length === block.pointers.length && pointers.every((p, i) => p === block.pointers![i])) return block;
        return { ...block, pointers: pointers.length > 0 ? pointers : undefined };
      });

  const pinned: TopPinnedNode[] = [];
  for (let i = topPins.length - 1; i >= 0; i--) {
    const entry = byAgent.get(topPins[i]);
    if (entry) pinned.push(entry);
  }
  return { pinned, blocks: nextBlocks };
}
