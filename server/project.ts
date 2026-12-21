import type { PluginServerContext } from "@getpaseo/plugin/server";
import { deleteProject, hideProject, unhideProject, projectWorktrees, projectHostIdSchema, removeProject, renameProject, type WorktreeInfo } from "../shared/project-rpc";
import { createLocalDaemonPool, type LocalDaemonPool } from "./core/local-daemon.ts";
import { ownHostId } from "./core/host-id.ts";
import { setProjectHidden } from "./project-order";
import { getWorktreeInfo } from "./core/worktree.ts";

const DELETE_TIMEOUT_MS = 60_000;
const RENAME_TIMEOUT_MS = 15_000;

export function registerProject(
  server: PluginServerContext,
  daemon: LocalDaemonPool = createLocalDaemonPool(),
) {
  server.handle(renameProject, async ({ projectId, hostId, customName }, context) => {
    const own = await ownHostId(context?.paseo);
    if (!own || own !== hostId) throw new Error("Only projects on this plugin's own host can be renamed.");
    const normalized = customName?.trim() || null;
    const renamed = await daemon.onHost(
      hostId,
      (client) => client.renameProject(projectId, normalized),
      RENAME_TIMEOUT_MS,
    );
    if (renamed === null) throw new Error("Only projects on this plugin's own host can be renamed.");
    return { ok: true as const, customName: renamed.customName };
  });

  server.handle(deleteProject, async ({ projectId, hostId }, context) => {
    const own = await ownHostId(context?.paseo);
    if (!own || own !== hostId) throw new Error("Only projects on this plugin's own host can be removed.");
    const removed = await daemon.onHost(
      hostId,
      (client) => client.removeProject(projectId),
      DELETE_TIMEOUT_MS,
    );
    if (removed === null) throw new Error("Only projects on this plugin's own host can be removed.");
    const removedWorkspaces = Array.isArray(removed.removedWorkspaceIds) ? removed.removedWorkspaceIds.length : 0;
    return { ok: true as const, removedWorkspaces, hiddenProjects: await setProjectHidden(hostId, projectId, false) };
  });

  server.handle(projectWorktrees, async ({ cwds, fresh }, context) => {
    // Looked up alongside the folders, not before them; cached once found.
    const hostId = ownHostId(context?.paseo);
    const directories = [...new Set(cwds)];
    const entries: Array<readonly [string, WorktreeInfo]> = [];
    // Keep a sidebar full of cold entries from starting every Git subprocess at once.
    const concurrency = 16;
    for (let offset = 0; offset < directories.length; offset += concurrency) {
      const batch = directories.slice(offset, offset + concurrency);
      const found = await Promise.all(batch.map(async (cwd) => [cwd, await getWorktreeInfo(cwd, { fresh })] as const));
      entries.push(...found);
    }
    return { hostId: await hostId, worktrees: Object.fromEntries(entries) };
  });

  for (const [rpc, hidden] of [[hideProject, true], [unhideProject, false], [removeProject, true]] as const) {
    server.handle(rpc, async ({ projectId, hostId }) => {
      const projectHost = projectHostIdSchema.safeParse(hostId);
      if (!projectHost.success) {
        throw new Error("Project target host is required and must be 1–256 characters without whitespace.");
      }
      // Like order keys, visibility may name any project host. Only this RPC daemon's
      // sidebar preference file changes; no connection to the project's host is needed.
      return { ok: true as const, hiddenProjects: await setProjectHidden(projectHost.data, projectId, hidden) };
    });
  }
}
