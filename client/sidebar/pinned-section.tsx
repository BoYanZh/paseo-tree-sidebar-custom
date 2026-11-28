import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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
import { agentPinnedAt, legacyOnlyPin } from "../../shared/agent-rpc";
import { moveLegacyPin, setAgentPinned } from "../agent-pin";
import type { SidebarGeometry, SidebarSettings } from "../../shared/sidebar-settings";
import { selectionColors, type Palette } from "../look";
import { ProviderMark, StatusMark, agentBucket, isAgentTurnActive, mostUrgent } from "../marks";
import { openInPanes } from "../panes/drop-bus";
import { sidebarText } from "../sidebar-strings";
import { ContextMenuArea, type ContextMenuItem } from "./context-menu";
import { extText } from "./ext-strings";
import { runAiRetitle, useRetitleAvailable } from "../retitle";

const NEVER = () => false;

const visiblePinned = (w: PluginWorkspaceSnapshot, chatDir: string | null) =>
  !w.background && !w.archivingAt && w.projectRootPath !== chatDir && w.pinnedAt !== null;

export const PinnedSection = memo(function PinnedSection({
  view,
  chatDir,
  p,
  g,
  settings,
  resolveRootAgent,
  hasPendingPermission,
  onOpenContextMenu,
  renderTreeRow,
}: {
  view: PluginSidebarViewProps;
  chatDir: string | null;
  p: Palette;
  g: SidebarGeometry;
  settings: SidebarSettings;
  resolveRootAgent(workspaceKey: string): AgentRef | null;
  hasPendingPermission(ref: AgentRef): boolean;
  onOpenContextMenu(title: string, x: number, y: number, items: readonly ContextMenuItem[]): void;
  /** The tree's own row for this key, with the rows under it; null when the tree does not draw it
   *  (a hidden project, a session outside the tree), which falls back to a plain pinned row. */
  renderTreeRow?(nodeKey: string): ReactNode | null;
}) {
  const show = settings.showPinnedSection;
  const wherePinned = useCallback(
    (w: PluginWorkspaceSnapshot) => visiblePinned(w, chatDir),
    [chatDir],
  );
  const pinnedRefs = useWorkspaces({
    where: show ? wherePinned : NEVER,
    orderBy: ["pinnedAt", "desc"],
  });
  // Agents pinned by this sidebar, newest pin first.
  const pinnedAgentGroups = useAgents({
    where: show ? isPinnedAgent : NEVER,
    groupBy: (a) => agentPinnedAt(a.metadata) ?? "",
  });
  const pinnedAgents = [...pinnedAgentGroups]
    .sort((a, b) => String(b.key).localeCompare(String(a.key)))
    .flatMap((group) => group.items);
  const pinnedAgentKeys = new Set(pinnedAgents.map((ref) => ref.key));
  useMoveLegacyPins();
  // A workspace pinned before pins moved to agents, unless its row's agent is pinned itself.
  const legacy = pinnedRefs.filter((ref) => {
    const root = resolveRootAgent(ref.key);
    return !root || !pinnedAgentKeys.has(root.key);
  });

  if (!show || (legacy.length === 0 && pinnedAgents.length === 0)) return null;

  return (
    <View
      style={{
        paddingBottom: 6,
        marginBottom: Math.max(4, g.projectBlockGap - 2),
        borderBottomWidth: 1,
        borderBottomColor: p.guide,
      }}
    >
      {pinnedAgents.map((ref) => (
        <PinnedAgentRow
          key={ref.key}
          renderTreeRow={renderTreeRow}
          agentRef={ref}
          resolveRootAgent={resolveRootAgent}
          view={view}
          p={p}
          g={g}
          settings={settings}
          hasPendingPermission={hasPendingPermission}
          onOpenContextMenu={onOpenContextMenu}
        />
      ))}
      {legacy.map((ref) => renderTreeRow?.(ref.key) ?? (
        <PinnedRow
          key={ref.key}
          reference={ref}
          rootRef={resolveRootAgent(ref.key)}
          view={view}
          p={p}
          g={g}
          settings={settings}
          hasPendingPermission={hasPendingPermission}
          onOpenContextMenu={onOpenContextMenu}
        />
      ))}
    </View>
  );
});

const hasLegacyOnlyPin = (a: PluginAgentSnapshot) => legacyOnlyPin(a.metadata) !== null;

/**
 * Pins saved under the Atrium-era metadata key move to the current key once, keeping their time,
 * so nothing stays saved under the old name. Runs whether or not the pinned section is shown.
 */
function useMoveLegacyPins() {
  const paseo = usePaseo();
  const groups = useAgents({ where: hasLegacyOnlyPin, groupBy: (a) => legacyOnlyPin(a.metadata) ?? "" });
  const started = useRef(new Set<string>());
  useEffect(() => {
    for (const group of groups) {
      const pinnedAt = String(group.key);
      if (!pinnedAt) continue;
      for (const ref of group.items) {
        if (started.current.has(ref.key)) continue;
        started.current.add(ref.key);
        // Left for the next render to retry; the pin still shows meanwhile.
        moveLegacyPin(paseo, ref, pinnedAt).catch(() => started.current.delete(ref.key));
      }
    }
  }, [groups, paseo]);
}

const isPinnedAgent = (a: PluginAgentSnapshot) => !a.background && agentPinnedAt(a.metadata) !== null;

type PinnedRowProps = {
  reference: WorkspaceRef;
  rootRef: AgentRef | null;
  /** Pinned on the agent (unpinning clears the agent's pin). "agent" reads as the agent's name;
   *  "carrier", the agent its workspace row stands for, reads as that row: workspace title first. */
  agentPinned?: false | "agent" | "carrier";
  view: PluginSidebarViewProps;
  p: Palette;
  g: SidebarGeometry;
  settings: SidebarSettings;
  hasPendingPermission(ref: AgentRef): boolean;
  onOpenContextMenu(title: string, x: number, y: number, items: readonly ContextMenuItem[]): void;
};

/** An agent pinned by this sidebar, drawn as a pinned row of its workspace that opens it. */
function PinnedAgentRow({
  agentRef,
  resolveRootAgent,
  renderTreeRow,
  ...rest
}: Omit<PinnedRowProps, "reference" | "rootRef" | "agentPinned"> & {
  agentRef: AgentRef;
  resolveRootAgent(workspaceKey: string): AgentRef | null;
  renderTreeRow?(nodeKey: string): ReactNode | null;
}) {
  const workspace = useAgent(agentRef, (a) => a.workspace);
  if (!workspace) return null;
  // The agent whose row carries its workspace reads as that row does: workspace title first.
  const carrier = resolveRootAgent(workspace.key)?.key === agentRef.key;
  const treeRow = renderTreeRow?.(carrier ? workspace.key : agentRef.key);
  if (treeRow) return <>{treeRow}</>;
  return <PinnedRow reference={workspace} rootRef={agentRef} agentPinned={carrier ? "carrier" : "agent"} {...rest} />;
}

const PinnedRow = memo(function PinnedRow({
  reference,
  rootRef,
  agentPinned = false,
  view,
  p,
  g,
  settings,
  hasPendingPermission,
  onOpenContextMenu,
}: PinnedRowProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const retitleAvailable = useRetitleAvailable();
  const { t: ts } = useTranslation(sidebarText);
  const [hovered, setHovered] = useState(false);

  const ws = useWorkspace(reference, (w) => ({
    label: w.title ?? w.name,
    customTitle: w.title,
    pinned: w.pinnedAt !== null,
    projectName: w.projectDisplayName,
    directory: w.directory,
    indicator: w.indicator,
  }));

  const rootAgent = useAgent(rootRef ?? reference.key, (a) => ({
    provider: a.provider,
    title: a.title,
    activeTurn: isAgentTurnActive(a.status),
    bucket: agentBucket(a, hasPendingPermission(a.ref)),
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
      : inWorkspace
    : inWorkspace && !activeAgent;
  const bucket = mostUrgent(ws.indicator, rootAgent?.bucket === "needs_input" ? "needs_input" : null);
  const sel = selectionColors(p, settings.selectionStyle);

  const openRow = () => {
    if (rootRef) view.navigation.openAgent(rootRef);
    else view.navigation.openWorkspace(reference);
  };

  const unpin = () => {
    const work: Promise<unknown>[] = [];
    if (agentPinned && rootRef) work.push(setAgentPinned(paseo, rootRef, false));
    if (!agentPinned || ws.pinned) work.push(paseo.workspaces.ref(reference).setPinned(false));
    Promise.all(work).catch(() => toast.error(te("pinFailed")));
  };

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "unpin",
        label: te("unpin"),
        icon: "PinOff",
        onPress: unpin,
      },
    ];
    if (rootRef) {
      items.push({
        id: "panes",
        label: ts("openInPanes"),
        icon: "Columns2",
        onPress: () => openInPanes({ kind: "tree-sidebar.session", agent: rootRef, title: label }),
      });
    }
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

  return (
    <ContextMenuArea
      onContextMenu={(x, y) => onOpenContextMenu(label, x, y, buildMenuItems())}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${te("pinnedTag")}: ${label}`}
        onPress={openRow}
        onLongPress={view.layout.compact ? () => onOpenContextMenu(label, 16, 16, buildMenuItems()) : undefined}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        style={({ pressed }) => ({
          minHeight: g.rowMinHeight,
          paddingVertical: g.rowPaddingY,
          paddingLeft: 10,
          paddingRight: 10,
          borderRadius: 7,
          marginBottom: g.rowGap,
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          borderWidth: active && sel.borderColor !== "transparent" ? 1 : 0,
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
        {rootRef && rootAgent?.provider ? (
          <ProviderMark provider={rootAgent.provider} p={p} />
        ) : (
          <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name="FolderGit2" size={14} color={p.muted} />
          </View>
        )}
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
        {ws.projectName ? (
          <Text numberOfLines={1} style={{ maxWidth: 84, color: p.muted, fontSize: 11, opacity: 0.78 }}>
            {ws.projectName}
          </Text>
        ) : null}
        <Icon name="Pin" size={11} color={p.muted} />
        <StatusMark bucket={bucket} p={p} />
      </Pressable>
    </ContextMenuArea>
  );
});
