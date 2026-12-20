import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useAgent,
  useAgents,
  usePaseo,
  useTranslation,
  useWorkspace,
  useWorkspaces,
  type AgentRef,
  type PluginSidebarViewProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import type { SidebarGeometry, SidebarSettings } from "../../shared/sidebar-settings";
import type { TopPinnedNode } from "../../shared/tree";
import { selectionColors, type Palette } from "../look";
import { ProviderMark, StatusMark, agentBucket } from "../marks";
import { ContextMenuArea, type ContextMenuItem } from "./context-menu";
import { extText } from "./ext-strings";
import { runAiRetitle, useRetitleAvailable } from "../retitle";
import { EMPTY_LAST_TRAIL, TOP_PINS, type Ctx } from "../tree/context";
import { CardLine, CardTitle, RowCard, useRowCard } from "../tree/hover-card";
import { Node } from "../tree/node";
import { HoverButton } from "../tree/row";
import { RowHostBadges, WorkspaceRowDetails, WorkspaceTrailing } from "../tree/row-details";
import { ROW_TRAILING_GAP, ROW_TRAILING_INSET } from "../tree/trailing-layout";
import { sessionDetailLine, sessionRowFrame } from "../tree/session-layout";
import { effectiveChatActivityAt, emptyWorkspaceActivityAt, type ActivityFreezeMap } from "../../shared/sidebar-logic";

const NEVER = () => false;

const visiblePinned = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt && w.pinnedAt !== null;

export const PinnedSection = memo(function PinnedSection({
  view,
  p,
  g,
  ctx,
  pinnedNodes,
  settings,
  includesHost,
  resolveRootAgent,
  hasPendingPermission,
  agentWorkspaces,
  onOpenContextMenu,
  topPins,
  setTopPinned,
  activityFreezes,
}: {
  view: PluginSidebarViewProps;
  p: Palette;
  g: SidebarGeometry;
  ctx?: Ctx;
  pinnedNodes?: readonly TopPinnedNode[];
  settings: SidebarSettings;
  includesHost(hostId: string): boolean;
  resolveRootAgent(workspaceKey: string): AgentRef | null;
  hasPendingPermission(ref: AgentRef): boolean;
  agentWorkspaces: ReadonlyMap<string, string>;
  onOpenContextMenu(title: string, x: number, y: number, items: readonly ContextMenuItem[], details?: ReactNode): void;
  /** Agent ref keys pinned here, oldest pin first (saved in the sidebar state). */
  topPins: readonly string[];
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
  activityFreezes?: ActivityFreezeMap;
}) {
  const { t } = useTranslation(extText);
  const show = settings.showPinnedSection;
  const pinnedRefs = useWorkspaces({
    where: show ? visiblePinned : NEVER,
    orderBy: ["pinnedAt", "desc"],
  });
  // Agents pinned by this sidebar, newest pin first; a pin whose agent is gone shows nothing.
  // Shortcuts intentionally stay visible across hosts even when Filter by host is active.
  const pinOrder = useMemo(() => new Map(topPins.map((key, i) => [key, i] as const)), [topPins]);
  const wherePinnedAgent = useCallback(
    (a: PluginAgentSnapshot) => !a.background && pinOrder.has(a.ref.key),
    [pinOrder],
  );
  const pinnedAgents = [...useAgents({ where: show ? wherePinnedAgent : NEVER })].sort(
    (a, b) => (pinOrder.get(b.key) ?? 0) - (pinOrder.get(a.key) ?? 0),
  );
  const extractedNodes = ctx && pinnedNodes ? pinnedNodes : [];
  const extractedAgentKeys = new Set(extractedNodes.map((entry) => entry.agentKey));
  const fallbackPinnedAgents = pinnedAgents.filter((ref) => !extractedAgentKeys.has(ref.key));
  const pinnedAgentKeys = new Set([...extractedAgentKeys, ...pinnedAgents.map((ref) => ref.key)]);
  // A workspace pinned before pins moved to agents, unless its row's agent is pinned itself.
  const legacy = pinnedRefs.filter((ref) => {
    const root = resolveRootAgent(ref.key);
    return !root || !pinnedAgentKeys.has(root.key);
  });

  if (!show || (extractedNodes.length === 0 && legacy.length === 0 && fallbackPinnedAgents.length === 0)) return null;

  return (
    <View
      style={{
        paddingBottom: g.sectionHeaderGap,
        borderBottomWidth: 1,
        borderBottomColor: p.guide,
      }}
      testID="tree-sidebar-pinned"
    >
      <Text accessibilityRole="header" style={{ color: p.muted, fontSize: 12, fontWeight: "600", marginBottom: g.sectionHeaderGap, paddingHorizontal: 8 }}>
        {t("pinnedTag")}
      </Text>
      {ctx
        ? extractedNodes.map((entry, i) => (
            <Node
              key={entry.node.key}
              node={entry.node}
              group={TOP_PINS}
              depth={0}
              place={null}
              trailContinues={EMPTY_LAST_TRAIL.continues}
              trailLast={i === extractedNodes.length - 1}
              ctx={ctx}
            />
          ))
        : null}
      {fallbackPinnedAgents.map((ref) => (
        <PinnedAgentRow
          key={ref.key}
          agentRef={ref}
          outsideHostFilter={!includesHost(ref.hostId)}
          resolveRootAgent={resolveRootAgent}
          view={view}
          p={p}
          g={g}
          settings={settings}
          hasPendingPermission={hasPendingPermission}
          agentWorkspaces={agentWorkspaces}
          onOpenContextMenu={onOpenContextMenu}
          setTopPinned={setTopPinned}
          activityFreezes={activityFreezes}
        />
      ))}
      {legacy.map((ref) => (
        <PinnedRow
          key={ref.key}
          reference={ref}
          rootRef={resolveRootAgent(ref.key)}
          outsideHostFilter={!includesHost(ref.hostId)}
          view={view}
          p={p}
          g={g}
          settings={settings}
          hasPendingPermission={hasPendingPermission}
          agentWorkspaces={agentWorkspaces}
          onOpenContextMenu={onOpenContextMenu}
          setTopPinned={setTopPinned}
          activityFreezes={activityFreezes}
        />
      ))}
    </View>
  );
});

type PinnedRowProps = {
  reference: WorkspaceRef;
  rootRef: AgentRef | null;
  /** Pinned on the agent (unpinning clears the agent's pin). "agent" reads as the agent's name;
   *  "carrier", the agent its workspace row stands for, reads as that row: workspace title first. */
  agentPinned?: false | "agent" | "carrier";
  /** True when Filter by host excludes this shortcut's host, so the row always names its host. */
  outsideHostFilter?: boolean;
  view: PluginSidebarViewProps;
  p: Palette;
  g: SidebarGeometry;
  settings: SidebarSettings;
  hasPendingPermission(ref: AgentRef): boolean;
  agentWorkspaces: ReadonlyMap<string, string>;
  onOpenContextMenu(title: string, x: number, y: number, items: readonly ContextMenuItem[], details?: ReactNode): void;
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
  activityFreezes?: ActivityFreezeMap;
};

/** An agent pinned by this sidebar, drawn as a pinned row of its workspace that opens it. */
function PinnedAgentRow({
  agentRef,
  resolveRootAgent,
  ...rest
}: Omit<PinnedRowProps, "reference" | "rootRef" | "agentPinned"> & {
  agentRef: AgentRef;
  resolveRootAgent(workspaceKey: string): AgentRef | null;
}) {
  const workspace = useAgent(agentRef, (a) => a.workspace);
  if (!workspace) return null;
  // The agent whose row carries its workspace reads as that row does: workspace title first.
  const carrier = resolveRootAgent(workspace.key)?.key === agentRef.key;
  return <PinnedRow reference={workspace} rootRef={agentRef} agentPinned={carrier ? "carrier" : "agent"} {...rest} />;
}

const PinnedRow = memo(function PinnedRow({
  reference,
  rootRef,
  agentPinned = false,
  outsideHostFilter = false,
  view,
  p,
  g,
  settings,
  hasPendingPermission,
  agentWorkspaces,
  onOpenContextMenu,
  setTopPinned,
  activityFreezes,
}: PinnedRowProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const retitleAvailable = useRetitleAvailable();
  const [hovered, setHovered] = useState(false);
  const details = useRowCard(!view.layout.compact && settings.rowLayout !== "single");

  const ws = useWorkspace(reference, (w) => ({
    label: w.title ?? w.name,
    customTitle: w.title,
    pinned: w.pinnedAt !== null,
    projectName: w.projectDisplayName,
    labels: w.labels,
    branch: w.branch,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
    directory: w.directory,
    activityAt: !rootRef && settings.rowDisplay.trailing === "activity" ? emptyWorkspaceActivityAt(w) : null,
  }));

  const rootAgent = useAgent(rootRef ?? reference.key, (a) => ({
    provider: a.provider,
    title: a.title,
    activityAt: settings.rowDisplay.trailing === "activity" ? effectiveChatActivityAt(rootRef?.key ?? reference.key, a, activityFreezes) : null,
    bucket: agentBucket(a, hasPendingPermission(a.ref), agentWorkspaces),
  }));

  if (!ws) return null;
  const label =
    agentPinned === "agent"
      ? (rootAgent?.title ?? ws.label)
      : agentPinned === "carrier"
        ? (ws.customTitle ?? rootAgent?.title ?? ws.label)
        : ws.label;

  const activeAgent = view.active.agent?.key ?? null;
  const inWorkspace = view.active.workspace?.key === reference.key;
  const active = rootRef
    ? activeAgent
      ? activeAgent === rootRef.key
      : agentPinned !== "agent" && inWorkspace
    : inWorkspace && !activeAgent;
  const bucket = rootAgent?.bucket ?? "done";
  const sel = selectionColors(p, settings.selectionStyle);
  const borderWidth = active && sel.borderColor !== "transparent" ? 1 : 0;
  const layout = settings.rowLayout;
  const facts = layout === "quiet" ? null : <WorkspaceRowDetails
    settings={settings} p={p} fields={{ reference, project: ws.projectName, branch: ws.branch, labels: ws.labels }}
  />;
  const diff = ws.additions === null || ws.deletions === null ? null : { additions: ws.additions, deletions: ws.deletions };
  const mark =
    rootRef && rootAgent?.provider ? (
      <ProviderMark provider={rootAgent.provider} p={p} />
    ) : (
      <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
        <Icon name="FolderGit2" size={14} color={p.muted} />
      </View>
    );

  const openRow = () => {
    if (rootRef) view.navigation.openAgent(rootRef);
    else view.navigation.openWorkspace(reference);
  };

  const unpin = () => {
    const work: Promise<unknown>[] = [];
    if (agentPinned && rootRef) setTopPinned([rootRef.key], false);
    if (!agentPinned || (agentPinned === "carrier" && ws.pinned)) work.push(paseo.workspaces.ref(reference).setPinned(false));
    Promise.all(work).catch(() => toast.error(te("pinFailed")));
  };

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "unpin",
        label: te("unpin"),
        icon: "BookmarkMinus",
        onPress: unpin,
      },
    ];
    if (retitleAvailable(reference.hostId)) {
      items.push({
        id: "ai-retitle",
        label: te("aiRetitle"),
        icon: "Sparkles",
        onPress: () => runAiRetitle(paseo, reference, rootRef?.id, toast, te),
      });
    }
    items.push(
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: true,
        onPress: () => {
          copyText(ws.directory).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          const text = rootRef ? `${label} (${rootRef.id})` : `${label} (${reference.id})`;
          copyText(text).then(() => toast.show(te("copiedRef"))).catch(() => toast.error(te("copyFailed")));
        },
      },
    );
    return items;
  };

  const detailLines = (
    <>
      {ws.projectName ? <CardLine icon="Box" p={p}>{ws.projectName}</CardLine> : null}
      <CardLine icon="Folder" p={p}>{ws.directory}</CardLine>
    </>
  );

  return (
    <ContextMenuArea
      onContextMenu={(x, y) => onOpenContextMenu(label, x, y, buildMenuItems(), detailLines)}
    >
      <Pressable
        ref={details.ref}
        accessibilityRole="button"
        accessibilityLabel={`${te("pinnedTag")}: ${label}`}
        onPress={openRow}
        onLongPress={view.layout.compact ? () => onOpenContextMenu(label, 16, 16, buildMenuItems(), detailLines) : undefined}
        onPressIn={details.close}
        onPointerEnter={() => {
          setHovered(true);
          details.open();
        }}
        onPointerLeave={() => {
          setHovered(false);
          details.close();
        }}
        style={({ pressed }) => ({
          ...sessionRowFrame(g, layout === "two-line", borderWidth),
          paddingLeft: 10 - borderWidth,
          paddingRight: ROW_TRAILING_INSET - borderWidth,
          borderRadius: 7,
          marginBottom: g.rowGap,
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 7,
          borderWidth,
          borderColor: active ? sel.borderColor : "transparent",
          backgroundColor: active
            ? sel.backgroundColor
            : pressed
              ? p.pressed
              : hovered
                ? p.hover
                : "transparent",
        })}
      >
        {active && sel.barColor ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 2,
              top: 5,
              bottom: 5,
              width: 3,
              borderRadius: 2,
              backgroundColor: sel.barColor,
            }}
          />
        ) : null}
        {mark}
        <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
          <View style={{ height: g.titleLine, flexDirection: "row", alignItems: "center", gap: ROW_TRAILING_GAP }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text
                numberOfLines={1}
                style={{
                  color: p.foreground,
                  fontSize: g.titleFontSize,
                  lineHeight: g.titleLine,
                  fontWeight: active && settings.boldActiveTitle ? "600" : "400",
                  opacity: hovered || active ? 1 : 0.82,
                }}
              >
                {label}
              </Text>
            </View>
            {layout === "single" ? facts : null}
            {hovered && !view.layout.compact ? (
              <HoverButton icon="BookmarkMinus" label={te("unpin")} onPress={unpin} ctx={{ p, g }} />
            ) : <Icon name="Bookmark" size={11} color={p.muted} />}
            <StatusMark bucket={bucket} p={p} />
            <RowHostBadges settings={settings} p={p} hostId={reference.hostId}
              outsideHostFilter={outsideHostFilter} detailHostId={reference.hostId} />
            <WorkspaceTrailing settings={settings} p={p} diff={diff} activityAt={rootAgent?.activityAt ?? ws.activityAt} />
          </View>
          {layout === "two-line" ? <View style={sessionDetailLine}>{facts}</View> : null}
        </View>
      </Pressable>
      {details.anchor ? (
        <RowCard anchor={details.anchor} p={p}>
          <CardTitle mark={mark} title={label} p={p} />
          {ws.projectName ? <CardLine icon="Box" p={p}>{ws.projectName}</CardLine> : null}
          <CardLine icon="Folder" p={p}>{ws.directory}</CardLine>
        </RowCard>
      ) : null}
    </ContextMenuArea>
  );
});
