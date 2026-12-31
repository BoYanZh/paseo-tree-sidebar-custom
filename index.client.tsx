import type { PluginClientContext, PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { BackgroundWorkPanel } from "./client/background-work-panel";
import { NestedSidebar } from "./client/nested-sidebar";
import { sidebarText } from "./client/sidebar-strings";
import { SidebarSettingsScreen } from "./client/sidebar/settings-screen";
import {
  OpenPanelContext,
  WorkspaceLayoutContext,
  extractOpenPanel,
  extractWorkspaceLayout,
  registerSubagentHost,
} from "./client/workspace-layout";
import { projectWorktrees } from "./shared/project-rpc";
import { registerWorktreeBadge } from "./client/worktree-badge-item";

export default function contribute(client: PluginClientContext) {
  const workspaceLayout = extractWorkspaceLayout(client);
  const openPanel = extractOpenPanel(client);
  const Sidebar =
    workspaceLayout || openPanel
      ? function TreeSidebarWithLayout(props: PluginSidebarViewProps) {
          return (
            <WorkspaceLayoutContext.Provider value={workspaceLayout}>
              <OpenPanelContext.Provider value={openPanel}>
                <NestedSidebar {...props} />
              </OpenPanelContext.Provider>
            </WorkspaceLayoutContext.Provider>
          );
        }
      : NestedSidebar;
  const removeSidebar = client.addSidebarView({
    id: "tree-sidebar",
    title: "Tree Sidebar Custom",
    description: sidebarText.message("viewDescription"),
    Component: Sidebar,
  });
  const removeSettings = client.addSettingsScreen({
    id: "tree-sidebar-settings",
    title: "Tree Sidebar Custom",
    icon: "SlidersHorizontal",
    Component: SidebarSettingsScreen,
  });
  const removeBackgroundWorkPanel = client.addAgentPanel({
    id: "background-work",
    title: sidebarText.message("backgroundWorkPanelTitle"),
    icon: "Terminal",
    Component: BackgroundWorkPanel,
  });
  // Paseo's own sidebar rows get the worktree badge too; a toggle in its Show menu.
  const removeWorktreeBadge = registerWorktreeBadge(client);
  const unregister = workspaceLayout && typeof client.rpc === "function"
    ? registerSubagentHost(workspaceLayout, client.rpc(projectWorktrees, { cwds: [] }))
    : undefined;
  return () => {
    unregister?.();
    void removeSidebar();
    void removeSettings();
    void removeBackgroundWorkPanel();
    removeWorktreeBadge();
  };
}
