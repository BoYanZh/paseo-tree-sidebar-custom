import type { SidebarGrouping } from "./sidebar-settings";
import type { ProjectTree, TreeNode } from "./tree";

/** Ignore deleted hosts without discarding offline hosts (which remain in the catalog). */
export function resolveHostFilter(saved: readonly string[], knownIds: readonly string[]): ReadonlySet<string> {
  if (saved.length === 0) return new Set();
  const known = new Set(knownIds);
  return new Set(saved.filter((id) => known.has(id)));
}

/** Selecting a host from All starts a selection. Unchecking the last one returns to All. */
export function toggleHostFilter(selected: ReadonlySet<string>, id: string): string[] {
  return selected.has(id) ? [...selected].filter((other) => other !== id) : [...selected, id];
}

/** Extracts the hostId from a JSON-encoded `[hostId, idOrPath]` key (projectPins, levelPins, ref keys). */
export function hostIdFromKey(key: string): string | null {
  if (!key.startsWith("[")) return null;
  try {
    const parsed: unknown = JSON.parse(key);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      parsed[0].length > 0 &&
      typeof parsed[1] === "string"
    ) {
      return parsed[0];
    }
  } catch {
    return null;
  }
  return null;
}

/** Collects the unique host IDs referenced by a list of `[hostId, ...]` keys. */
export function hostsFromKeys(keys: readonly string[]): ReadonlySet<string> {
  const hosts = new Set<string>();
  for (const key of keys) {
    const hostId = hostIdFromKey(key);
    if (hostId) hosts.add(hostId);
  }
  return hosts;
}

export interface HostFilterLinkOptions {
  grouping: SidebarGrouping;
  includesHost: (hostId: string) => boolean;
  hostOfAgent: (agentKey: string) => string | null;
  agentWorkspace: ReadonlyMap<string, string>;
  workspaceProject: ReadonlyMap<string, string>;
  agentParent: ReadonlyMap<string, string | null>;
  isProjectPinned: (projectKey: string) => boolean;
  isLevelPinned: (nodeKey: string) => boolean;
}

function isAgentInPinnedSubtree(agentKey: string, options: HostFilterLinkOptions): boolean {
  const seen = new Set<string>();
  let cur: string | null | undefined = agentKey;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (options.isLevelPinned(cur)) return true;
    const ws = options.agentWorkspace.get(cur);
    if (ws) {
      if (options.isLevelPinned(ws)) return true;
      if (options.grouping === "project") {
        const project = options.workspaceProject.get(ws);
        if (project && options.isProjectPinned(project)) return true;
      }
    }
    cur = options.agentParent.get(cur);
  }
  return false;
}

/**
 * Whether an agent stays visible when a host filter is active: either its host is included,
 * or it sits inside a level-pinned subtree or (in Project grouping) a pinned project.
 */
export function isAgentKeptByHostFilter(agentKey: string, options: HostFilterLinkOptions): boolean {
  if (isAgentInPinnedSubtree(agentKey, options)) return true;
  const hostId = options.hostOfAgent(agentKey);
  return hostId !== null && options.includesHost(hostId);
}

/**
 * Whether an empty workspace created by `parentAgentKey` stays visible when a host filter is active.
 */
export function isWorkspaceKeptByHostFilter(
  workspaceKey: string,
  hostId: string | null,
  parentAgentKey: string,
  options: HostFilterLinkOptions,
): boolean {
  if (hostId !== null && options.includesHost(hostId)) return true;
  if (options.isLevelPinned(workspaceKey)) return true;
  if (options.grouping === "project") {
    const project = options.workspaceProject.get(workspaceKey);
    if (project && options.isProjectPinned(project)) return true;
  }
  return isAgentInPinnedSubtree(parentAgentKey, options);
}

export interface FilterBlocksByHostOptions {
  grouping: SidebarGrouping;
  includesHost: (hostId: string) => boolean;
  hostOfProject: (projectKey: string) => string | null;
  hostOfNode?: (nodeKey: string) => string | null;
  isProjectPinned: (projectKey: string) => boolean;
  isLevelPinned: (nodeKey: string) => boolean;
}

/**
 * Filters project blocks against the active host filter while keeping:
 * - Pinned projects (in Project grouping) completely intact.
 * - Level-pinned sessions (workspace or agent) together with their full descendant subtrees.
 *   When a nested child is level-pinned under a filtered-out unpinned ancestor, the pinned
 *   branch is promoted cleanly to the root of its project block.
 */
export function filterBlocksByHost(
  blocks: readonly ProjectTree[],
  options: FilterBlocksByHostOptions,
): ProjectTree[] {
  const { grouping, includesHost, hostOfProject, isProjectPinned, isLevelPinned } = options;
  const hostOfNode = options.hostOfNode ?? hostIdFromKey;

  const filterNodes = (nodes: readonly TreeNode[], projectIncluded: boolean): readonly TreeNode[] => {
    let changed = false;
    const out: TreeNode[] = [];
    for (const node of nodes) {
      if (isLevelPinned(node.key)) {
        out.push(node);
        continue;
      }
      const nodeHost = hostOfNode(node.key);
      const nodeIncluded = nodeHost !== null ? includesHost(nodeHost) : projectIncluded;
      if (nodeIncluded) {
        const children = filterNodes(node.children, projectIncluded);
        if (children === node.children) {
          out.push(node);
        } else {
          changed = true;
          out.push({ ...node, children });
        }
      } else {
        changed = true;
        out.push(...filterNodes(node.children, projectIncluded));
      }
    }
    return changed ? out : nodes;
  };

  const result: ProjectTree[] = [];
  for (const block of blocks) {
    const projectHost = hostOfProject(block.projectKey);
    const projectIncluded = projectHost !== null && includesHost(projectHost);
    const keepWholeProject = grouping === "project" && isProjectPinned(block.projectKey);

    if (keepWholeProject) {
      result.push(block);
      continue;
    }

    const roots = filterNodes(block.roots, projectIncluded);
    const idle = block.idle ? filterNodes(block.idle, projectIncluded) : undefined;

    if (projectIncluded) {
      if (roots === block.roots && idle === block.idle) {
        result.push(block);
      } else {
        result.push({
          ...block,
          roots,
          ...(idle !== undefined ? { idle } : {}),
        });
      }
      continue;
    }

    if (roots.length === 0 && (idle?.length ?? 0) === 0) continue;
    result.push({
      projectKey: block.projectKey,
      roots,
      ...(idle && idle.length > 0 ? { idle } : {}),
    });
  }
  return result;
}
