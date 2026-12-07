type AgentGroup = { key: string; items: readonly { key: string }[] };

/** Follow SDK parent links, not the sidebar projection. A running child can also block archiving
 *  an ancestor's workspace, even when the child belongs to another workspace or isn't drawn. */
export function archiveScope(groups: readonly AgentGroup[], active: readonly { key: string }[]) {
  const parents = new Map<string, string>();
  const workspaces = new Map<string, string>();
  const childCounts = new Map<string, number>();
  // Null marks a workspace with multiple chats, including those not drawn in the sidebar.
  const workspaceChats = new Map<string, string | null>();
  for (const group of groups) {
    const [workspace, parent] = JSON.parse(group.key) as [string, string | null];
    if (parent !== null) childCounts.set(parent, (childCounts.get(parent) ?? 0) + group.items.length);
    for (const { key } of group.items) {
      workspaces.set(key, workspace);
      workspaceChats.set(workspace, workspaceChats.has(workspace) ? null : key);
      if (parent !== null) parents.set(key, parent);
    }
  }
  const activeAncestors = new Map<string, boolean>();
  const activeWorkspaces = new Map<string, boolean>();
  for (const { key } of active) {
    const workspace = workspaces.get(key);
    if (workspace !== undefined) activeWorkspaces.set(workspace, true);
    let parent = parents.get(key);
    while (parent !== undefined && !activeAncestors.has(parent)) {
      activeAncestors.set(parent, true);
      const parentWorkspace = workspaces.get(parent);
      if (parentWorkspace !== undefined) activeWorkspaces.set(parentWorkspace, true);
      parent = parents.get(parent);
    }
  }
  return { childCounts, activeAncestors, activeWorkspaces, workspaceChats, agentWorkspaces: workspaces };
}
