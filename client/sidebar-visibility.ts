// Which projects Tree Sidebar shows, and where hidden ones keep their place (U-1). Pure: no
// React or react-native, so tests import it directly.
import { legacyRoot } from "../shared/project-order";
import { hiddenProjectKey, type HiddenProject } from "../shared/project-rpc";
import type { ProjectTree, TreeNode } from "../shared/tree";

/** Split explicitly pinned branches out of the main tree. Pinning both a parent and a child
 *  gives each its own top-level pinned row, without repeating the child's branch. */
export function partitionPinnedRows(
  blocks: readonly ProjectTree[],
  agentPins: ReadonlySet<string>,
  workspacePins: ReadonlySet<string>,
  move: boolean,
): { blocks: readonly (ProjectTree & { readonly movedOut?: number })[]; pinned: ReadonlyMap<string, TreeNode> } {
  const pinned = new Map<string, TreeNode>();
  if (agentPins.size === 0 && workspacePins.size === 0) return { blocks, pinned };

  const withoutPins = (nodes: readonly TreeNode[]): readonly TreeNode[] => {
    const rest: TreeNode[] = [];
    let changed = false;
    for (const node of nodes) {
      const children = node.children.length > 0 ? withoutPins(node.children) : node.children;
      const row = children === node.children ? node : { ...node, children };
      const agent = node.kind === "workspace" ? node.agentKey : node.key;
      if ((agent !== null && agentPins.has(agent)) || (node.kind === "workspace" && workspacePins.has(node.key))) {
        pinned.set(node.key, row);
        changed = true;
      } else {
        rest.push(row);
        changed ||= row !== node;
      }
    }
    return changed ? rest : nodes;
  };
  const remaining = blocks.map((block) => {
    const roots = withoutPins(block.roots);
    const idle = block.idle && withoutPins(block.idle);
    if (roots === block.roots && idle === block.idle) return block;
    const movedOut = block.roots.length - roots.length + (block.idle?.length ?? 0) - (idle?.length ?? 0);
    return { ...block, roots, ...(idle ? { idle } : {}), movedOut };
  });
  return { blocks: move ? remaining : blocks, pinned };
}

/** Host-scoped keys of the hidden projects: ids alone can repeat across hosts. */
export function hiddenKeySet(hidden: readonly HiddenProject[]): ReadonlySet<string> {
  return new Set(hidden.map((h) => hiddenProjectKey(h.hostId, h.projectId)));
}

/** Whether a project is hidden, by host AND id. */
export function isHiddenProject(ref: { hostId: string; id: string }, hiddenKeys: ReadonlySet<string>): boolean {
  return hiddenKeys.has(hiddenProjectKey(ref.hostId, ref.id));
}

/** The project blocks to draw: known projects that are not hidden, in the given order. */
export function visibleProjectBlocks<B extends { projectKey: string }>(
  blocks: readonly B[],
  projectRefs: ReadonlyMap<string, { hostId: string; id: string }>,
  hiddenKeys: ReadonlySet<string>,
): B[] {
  return blocks.filter((b) => {
    const ref = projectRefs.get(b.projectKey);
    return ref !== undefined && !isHiddenProject(ref, hiddenKeys);
  });
}

/** Use workspace ownership, not rendered roots: pins, nesting and folds can move the rows. */
export function filterEmptyProjectBlocks<B extends { projectKey: string }>(
  blocks: readonly B[],
  workspaceProject: ReadonlyMap<string, string>,
  isChatProject: (key: string) => boolean,
): B[] {
  const occupied = new Set(workspaceProject.values());
  return blocks.filter(({ projectKey }) => occupied.has(projectKey) || isChatProject(projectKey));
}

/**
 * Keeps hidden projects where they were in the saved order. Reordering only sees the shown
 * projects, so the order built from them (move / placeAt) would push every hidden one to the end.
 * Here each hidden key keeps its old slot and the shown keys fill the other slots in their new
 * order; anything left over follows. Keys are project root folders, as in the saved order.
 */
export function keepHiddenSlots(next: readonly string[], previous: readonly string[], hidden: ReadonlySet<string>): string[] {
  if (hidden.size === 0) return [...next];
  const rest = next.filter((key) => !hidden.has(key));
  const out: string[] = [];
  const seen = new Set<string>();
  let i = 0;
  for (const key of previous) {
    if (hidden.has(key)) {
      if (!seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    } else if (i < rest.length) {
      out.push(rest[i++]);
    }
  }
  out.push(...rest.slice(i));
  for (const key of next) {
    if (hidden.has(key) && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

/** Reorder only the given peers, leaving hidden projects, other hosts and other priorities in place. */
export function replaceProjectOrderSlots(baseline: readonly string[], peers: readonly string[]): string[] {
  const keys = new Set(peers);
  let i = 0;
  return baseline.map((key) => keys.has(key) ? peers[i++] : key);
}

/** The host an order key names (`projectOrderKey`); null for a key saved before hosts were told apart. */
export function orderKeyHost(key: string): string | null {
  if (legacyRoot(key) !== null) return null;
  const [hostId] = JSON.parse(key) as [string, string];
  return hostId;
}

/**
 * The saved order after reordering one host's section. `next` is that section's new order (the
 * shown keys first, as move / placeAt build it from `sectionSaved`); `host` is the section's host,
 * or null when the sidebar has no sections and every key is in the one list.
 *
 * Only the slots of the section's own keys are refilled, hidden ones keeping theirs
 * (`keepHiddenSlots`); every other host's keys, hidden or not, stay exactly where they were.
 * Section keys the saved order did not have yet follow at the end.
 */
export function reorderSection(
  saved: readonly string[],
  next: readonly string[],
  host: string | null,
  hidden: ReadonlySet<string>,
): string[] {
  if (host === null) return keepHiddenSlots(next, saved, hidden);
  const inSection = (key: string) => orderKeyHost(key) === host;
  const filled = keepHiddenSlots(next.filter(inSection), saved.filter(inSection), hidden);
  const out: string[] = [];
  let i = 0;
  for (const key of saved) {
    if (!inSection(key)) out.push(key);
    else if (i < filled.length) out.push(filled[i++]);
  }
  out.push(...filled.slice(i));
  return out;
}

/** The section-only part of the saved order, to build a section's `next` from (move / placeAt). */
export function sectionSaved(saved: readonly string[], host: string | null): string[] {
  return host === null ? [...saved] : saved.filter((key) => orderKeyHost(key) === host);
}

/**
 * Every project's order key where the sidebar shows it now, hidden ones included: the projects
 * the saved order itself, keys no project has now (an offline host's) staying in place, then the
 * projects it does not name yet, in their default order (`keys`), last as the sidebar puts them.
 * Reordering starts from this rather than the saved order alone, which may not name a project
 * (never saved, or added since): a hidden project it did not name would lose its slot and come
 * back last, as a new project does.
 */
export function displayedOrder(keys: readonly string[], saved: readonly string[]): string[] {
  const named = new Set(saved);
  const fresh = [...new Set(keys)].filter((key) => !named.has(key));
  return [...named, ...fresh];
}

/**
 * Moves the items whose order key is in `last` to the end, unless the saved order names them: the
 * General project sits under every project until it is moved (then its place is saved).
 */
export function unsavedLast<T>(items: readonly T[], keyOf: (item: T) => string, last: ReadonlySet<string>, saved: readonly string[]): T[] {
  if (last.size === 0) return [...items];
  const named = new Set(saved);
  const moves = (item: T) => last.has(keyOf(item)) && !named.has(keyOf(item));
  return [...items.filter((item) => !moves(item)), ...items.filter(moves)];
}
