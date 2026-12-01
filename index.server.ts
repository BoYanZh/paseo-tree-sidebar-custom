import type { PluginServerContext } from "@getpaseo/plugin/server";
import { sidebarSettings } from "./shared/sidebar-settings";
import { registerChat } from "./server/chat";
import { registerAgent } from "./server/agent";
import { registerProject } from "./server/project";
import { registerProjectOrder } from "./server/project-order";
import { registerRetitle } from "./server/retitle";
import { registerTitleFollow } from "./server/title-follow";
import { registerSidebarState } from "./server/sidebar-state";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(sidebarSettings);
  registerChat(server);
  const stopAgent = registerAgent(server);
  registerProject(server);
  registerProjectOrder(server);
  registerRetitle(server);
  const stopTitleFollow = registerTitleFollow(server);
  registerSidebarState(server);
  return () => {
    stopTitleFollow();
    void stopAgent();
  };
}
