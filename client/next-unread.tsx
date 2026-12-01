// "Go to next unread session" in the Command Center. Command items get no navigation, so the
// command opens a small screen with the agent in its params and the screen opens the agent (the
// approach of the next-unread plugin).
import { useEffect } from "react";
import { Text, View } from "react-native";
import { useTranslation, type PluginClientContext, type PluginScreenProps } from "@getpaseo/plugin/client";
import { nextUnread, type UnreadCandidate } from "../shared/next-unread";
import { sidebarText } from "./sidebar-strings";

const JUMP_SCREEN = "tree-sidebar-next-unread";

function JumpScreen({ params, navigation, theme }: PluginScreenProps) {
  const { t } = useTranslation(sidebarText);
  const agentId = params.agentId;
  const serverId = params.serverId;
  useEffect(() => {
    if (agentId && navigation) navigation.openAgent({ agentId, ...(serverId ? { serverId } : {}) });
  }, [agentId, serverId, navigation]);
  const text = !agentId ? t("nextUnreadNone") : navigation ? t("nextUnreadOpening") : t("nextUnreadNoNavigation");
  return (
    <View style={{ flex: 1, padding: 24, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foregroundMuted }}>{text}</Text>
    </View>
  );
}

export function registerNextUnread(client: PluginClientContext): () => void {
  const removeScreen = client.addScreen({ id: JUMP_SCREEN, title: sidebarText.message("nextUnread"), Component: JumpScreen });
  const removeItem = client.addCommandCenterItem({
    id: "tree-sidebar-next-unread",
    title: sidebarText.message("nextUnread"),
    icon: "BellDot",
    keywords: ["unread", "next", "attention", "未读", "下一个"],
    context: "global",
    async onSelect({ paseo, openScreen }) {
      const { entries } = await paseo.agents.list({ filter: { requiresAttention: true }, page: { limit: 200 } });
      const next = nextUnread(
        entries.map(({ agent }) => {
          const raw = agent as UnreadCandidate & { labels?: Record<string, string> };
          return { ...raw, subAgent: Boolean(raw.labels?.["paseo.parent-agent-id"]?.trim()) };
        }),
      );
      openScreen({ screenId: JUMP_SCREEN, params: next ? { agentId: next.id } : {} });
    },
  });
  return () => {
    void removeScreen();
    void removeItem();
  };
}
