// Work an agent runs inside its own session (provider sub-agents, shells, monitors, heartbeats), drawn under its row.
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { StatusMark } from "../marks";
import { stopBackgroundWork, useAgentSubagents, useBackgroundWork, useSeedSubagents } from "../running-items";
import {
  entryDetail,
  entryIcon,
  entryLabel,
  isWaitingEntry,
  runningEntries,
  type RunningEntry,
} from "../../shared/running-items";
import { type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { type Ctx } from "./context";
import { Row } from "./row";

/** Saved fold state of a row's running work, apart from the row's; the pinned copy keeps its own. */
export function runningFoldKeys(nodeKey: string, pinned: boolean) {
  const base = `${pinned ? "pin:" : ""}run:${nodeKey}`;
  return { opened: `${base}:open`, closed: `${base}:closed` };
}

export const NO_RUNNING: RunningEntry[] = [];

/** What a session row shows under it: its provider sub-agents and live background work. */
export function useRunning(ref: AgentRef | null, ctx: Ctx): RunningEntry[] {
  const enabled = ctx.settings.showRunningItems;
  const count = ref && ctx.backgroundWorkAgentKeys.has(ref.key) ? 1 : 0;
  const background = useBackgroundWork(ref, count, enabled);
  useSeedSubagents(ref, ctx.subagents, enabled);
  const subagents = useAgentSubagents(ctx.subagents, ref);
  return useMemo(
    () => (enabled && ref ? runningEntries(subagents, background) : NO_RUNNING),
    [enabled, ref, subagents, background],
  );
}

export function RunningRow({ entry, parent, depth, ctx }: { entry: RunningEntry; parent: AgentRef; depth: number; ctx: Ctx }) {
  const { t } = useTranslation(extText);
  const toast = useToast();
  const [stopping, setStopping] = useState(false);
  const { p, g } = ctx;
  const label = entryLabel(entry);
  const detail = entryDetail(entry);
  const failed = entry.type === "subagent" && entry.subagent.status === "failed";
  const stoppable = entry.type === "background" && entry.item.canStop === true;
  const stop = () => {
    if (entry.type !== "background" || !stoppable || stopping) return;
    setStopping(true);
    stopBackgroundWork(parent, entry.item)
      .catch(() => toast.error(t("runningStopFailed")))
      .finally(() => setStopping(false));
  };
  const menu = (): ContextMenuItem[] => [
    ...(entry.type === "background"
      ? [{
          id: "stop",
          label: t("runningStop"),
          icon: "Square",
          danger: true,
          disabled: !stoppable || stopping,
          disabledReason: !stoppable ? t("runningStopUnsupported") : undefined,
          onPress: stop,
        }]
      : []),
    {
      id: "open-parent",
      label: t("runningOpenParent"),
      icon: "ArrowUpRight",
      separatorBefore: entry.type === "background",
      onPress: () => ctx.view.navigation.openAgent(parent),
    },
    {
      id: "copy-title",
      label: t("runningCopyTitle"),
      icon: "Copy",
      onPress: () => {
        copyText(label).then(() => toast.show(t("copiedRef"))).catch(() => toast.error(t("copyFailed")));
      },
    },
  ];
  return (
    <Row
      depth={depth}
      active={false}
      label={label}
      onPress={() => ctx.view.navigation.openAgent(parent)}
      onLongPress={() => ctx.openContextMenu(label, 16, 16, menu())}
      onContextMenu={(x, y) => ctx.openContextMenu(label, x, y, menu())}
      ctx={ctx}
    >
      {(hovered) => (
        <>
          <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name={entryIcon(entry)} size={13} color={failed ? p.danger : p.muted} />
          </View>
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <Text
              numberOfLines={1}
              style={{ flexShrink: 1, color: failed ? p.danger : p.muted, fontSize: g.titleFontSize - 1, lineHeight: g.titleLine }}
            >
              {label}
              {failed ? <Text> · {t("runningFailed")}</Text> : null}
              {detail ? <Text style={{ fontSize: 11 }}> · {detail}</Text> : null}
            </Text>
            <View style={{ flex: 1 }} />
            {hovered && stoppable ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("runningStop")}
                hitSlop={6}
                disabled={stopping}
                onPress={(e) => {
                  e.stopPropagation();
                  ctx.guard(stop)();
                }}
                style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center", opacity: stopping ? 0.4 : 1 }}
              >
                <Icon name="Square" size={11} color={p.danger} />
              </Pressable>
            ) : failed ? null : (
              // A heartbeat between runs waits; only work that is doing something spins.
              <StatusMark bucket={isWaitingEntry(entry) ? "done" : "running"} p={p} />
            )}
          </View>
        </>
      )}
    </Row>
  );
}

export function RunningMoreRow({ hidden, depth, onPress, ctx }: { hidden: number; depth: number; onPress(): void; ctx: Ctx }) {
  const { t } = useTranslation(extText);
  const label = t("runningMore", { n: hidden });
  return (
    <Row depth={depth} active={false} label={label} onPress={onPress} ctx={ctx}>
      {() => (
        <>
          <View style={{ width: 16, height: ctx.g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name="Ellipsis" size={13} color={ctx.p.muted} />
          </View>
          <Text numberOfLines={1} style={{ flex: 1, color: ctx.p.muted, fontSize: 11, lineHeight: ctx.g.titleLine }}>
            {label}
          </Text>
        </>
      )}
    </Row>
  );
}
