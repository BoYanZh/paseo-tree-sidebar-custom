import { useMemo } from "react";
import { Text } from "react-native";
import { useAgents, useTranslation } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { compareUnread, unreadRank, type UnreadCandidate } from "../../shared/next-unread";
import { sidebarText } from "../sidebar-strings";
import type { Ctx } from "./context";
import { Glyph, Row, titleStyle } from "./row";

const candidate = (a: PluginAgentSnapshot): UnreadCandidate => ({
  id: a.id,
  requiresAttention: a.requiresAttention,
  attentionReason: a.attentionReason,
  status: a.status,
  lastActivityAt: a.lastActivityAt,
  subAgent: a.parentAgent !== null,
});
const waiting = (a: PluginAgentSnapshot) => !a.background && unreadRank(candidate(a)) !== null;
const order = (a: PluginAgentSnapshot, b: PluginAgentSnapshot) => compareUnread(candidate(a), candidate(b));

/**
 * "Next unread (n)" at the top of the tree, only while something waits on you: opens the most
 * urgent session, the one waiting longest first, other than the one already open.
 */
export function NextUnreadRow({ ctx }: { ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const refs = useAgents({ where: waiting, orderBy: order });
  const current = ctx.view.active.agent?.key ?? null;
  const next = useMemo(() => refs.find((ref) => ref.key !== current) ?? null, [refs, current]);
  if (!next) return null;
  const others = refs.filter((ref) => ref.key !== current).length;
  const label = t("nextUnreadRow", { n: others });
  return (
    <Row depth={0} active={false} label={label} onPress={() => ctx.view.navigation.openAgent(next)} ctx={ctx}>
      {(hovered) => (
        <>
          <Glyph name="BellDot" ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? ctx.p.foreground : ctx.p.accent }}>
            {label}
          </Text>
        </>
      )}
    </Row>
  );
}
