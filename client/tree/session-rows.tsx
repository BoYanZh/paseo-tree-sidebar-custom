// The two kinds of session row: a workspace row (its first agent) and an agent row, with their menus.
import { memo, useEffect, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, usePaseo, useTranslation, useWorkspace, type TerminalRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { worktreeKey, type WorktreeInfo } from "../../shared/project-rpc";
import { type Lane, type TreeNode } from "../../shared/tree";
import { shownBranches } from "../../shared/sidebar-perf";
import { statusSlotWidth, worktreeBadge, worktreeBarColorKey, worktreeColor, type Palette, type WorktreeBadgeSpec } from "../look";
import { CardDiff, CardLine, CardTitle } from "./hover-card";
import { RowHostBadges, WorkspaceRowDetails, WorkspaceTrailing } from "./row-details";
import { ROW_TRAILING_GAP } from "./trailing-layout";
import { SESSION_DETAIL_HEIGHT, sessionDetailLine } from "./session-layout";
import { effectiveChatActivityAt, emptyWorkspaceActivityAt } from "../../shared/sidebar-logic";
import {
  ProviderMark,
  StatusMark,
  WorktreeBadge,
  WorktreeBar,
  WorktreeMark,
  agentBucket,
  isAgentTurnActive,
} from "../marks";
import { ArchiveModal, WorkspaceArchiveModal, useArchive, type ArchiveTarget } from "../archive";
import { DetachModal, useDetach } from "../detach";
import { NewChildChatModal, useNewChildChat } from "../new-child-chat";
import { RenameModal, renameFallback, useAgentRename, useCanRenameAgent, useCarrierRename, useWorkspaceRename } from "../rename";
import { runAiRetitle } from "../retitle";
import { useCancelAgent, useMarkWorkspaceUnread, useOpenNewTerminal, useReloadAgent } from "../session-actions";
import { sidebarText } from "../sidebar-strings";
import { useKeyed } from "../keyed-store";
import { type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { workspaceCustomTitle, workspaceRowLabel } from "../workspace-naming";
import { type BranchBelow, type Ctx, type RunningBadge } from "./context";
import {
  ForeignProjectChip,
  ProjectName,
  readSelectionModifiers,
  Row,
  RowCapsule,
  HoverActions,
  levelPinItem,
  PinMark,
  titleStyle,
  Glyph,
} from "./row";

const EMPTY_LABELS: readonly string[] = [];

/** A level pin reorders siblings. A shortcut is a separate link and never changes tree order. */
function chatPinActions(
  nodeKey: string, shortcut: boolean, toggleShortcut: () => void,
  ctx: Ctx, te: (key: "pinLevel" | "unpinLevel" | "pin" | "unpin") => string,
): ContextMenuItem[] {
  return [
    { ...levelPinItem(nodeKey, ctx, te), separatorBefore: true },
    {
      id: "shortcut",
      label: shortcut ? te("unpin") : te("pin"),
      icon: shortcut ? "BookmarkMinus" : "Bookmark",
      onPress: toggleShortcut,
    },
  ];
}

/** Counts of a workspace's open terminals and scripts; each opens the first of its kind. */
export function TerminalChips({ workspaceKey, height, ctx }: { workspaceKey: string; height?: number; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const entry = useKeyed(ctx.workspaceTerminals, workspaceKey);
  if (!entry) return null;
  const chip = (refs: readonly TerminalRef[], icon: string, label: string) =>
    refs.length > 0 ? (
      <Pressable
        key={icon}
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={4}
        onPress={() => ctx.view.navigation.openTerminal(refs[0])}
        style={{ flexDirection: "row", alignItems: "center", gap: 2, height: height ?? ctx.g.titleLine }}
      >
        <Icon name={icon} size={11} color={ctx.p.muted} />
        <Text style={{ fontSize: 11, color: ctx.p.muted, fontVariant: ["tabular-nums"] }}>{refs.length}</Text>
      </Pressable>
    ) : null;
  return (
    <>
      {chip(entry.scripts, "Play", t("scriptsOpen", { n: entry.scripts.length }))}
      {chip(entry.terminals, "SquareTerminal", t("terminalsOpen", { n: entry.terminals.length }))}
    </>
  );
}

export const WorkspaceRow = memo(function WorkspaceRow({
  node,
  depth,
  open,
  lane,
  runningBadge,
  inactive = false,
  ctx,
}: {
  node: Extract<TreeNode, { kind: "workspace" }>;
  depth: number;
  open: boolean;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  inactive?: boolean;
  ctx: Ctx;
}) {
  const reference = ctx.workspaceRefs.get(node.key);
  const ws = useWorkspace(reference ?? node.key, (w) => ({
    label: w.title ?? w.name,
    title: w.title,
    parentHostId: w.parentAgent?.hostId ?? null,
    customTitle: workspaceCustomTitle(w),
    branch: w.branch,
    project: w.projectDisplayName,
    labels: ctx.settings.rowDisplay.labels ? w.labels : EMPTY_LABELS,
    directory: w.directory,
    hostId: w.hostId,
    indicator: w.indicator,
    activityAt: node.agentKey === null && ctx.settings.rowDisplay.trailing === "activity" ? emptyWorkspaceActivityAt(w) : null,
    kind: w.kind,
    pinned: w.pinnedAt !== null,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const hasActiveDescendants = summary?.hasActiveDescendants ?? false;
  // The row stands for the workspace's first root agent and opens it: opening the workspace would
  // restore whichever tab was focused last, often a sub-agent's chat. With no agent it is an
  // empty-workspace row, the one kind of row that is not an agent.
  const rootAgent = node.agentKey ? ctx.agentRefs.get(node.agentKey) : undefined;
  const activeAgent = ctx.view.active.agent?.key ?? null;
  const inWorkspace = ctx.view.active.workspace?.key === node.key;
  const active = rootAgent
    ? activeAgent
      ? activeAgent === rootAgent.key
      : inWorkspace && !ctx.hasFocusedSubagentTab
    : inWorkspace && !activeAgent && !ctx.hasFocusedSubagentTab;
  const root = useAgent(rootAgent ?? node.key, (a) => ({
    provider: a.provider,
    title: a.title,
    parentHostId: a.parentAgent?.hostId ?? null,
    parentAgent: a.parentAgent,
    workspace: a.workspace,
    model: a.model,
    activeTurn: isAgentTurnActive(a.status),
    activityAt: ctx.settings.rowDisplay.trailing === "activity" ? effectiveChatActivityAt(rootAgent?.key ?? node.key, a, ctx.activityFreezes) : null,
    bucket: agentBucket(a, ctx.hasPendingPermission(a.ref), ctx.statusAgentWorkspaces),
  }));
  // One name per row: the workspace's own title when it has one (usually the better, AI-made
  // one), else the agent's name, else the name Paseo derives. Renaming here sets both.
  const label = ws
    ? workspaceRowLabel({ customTitle: ws.customTitle, name: ws.label, singleAgent: !!rootAgent, agentTitle: root?.title })
    : undefined;
  // Pinned on the agent; a workspace pinned before pins moved to agents still counts.
  const rowPinned = ws ? (rootAgent ? ctx.isTopPinned(rootAgent.key) || ws.pinned : ws.pinned) : false;
  const soleChat = useKeyed(ctx.soleArchiveChats, node.key);
  const lastChatKey = node.agentKey !== null && soleChat === node.agentKey ? node.agentKey : undefined;
  const workspaceFromPrimary = node.agentKey === null || lastChatKey !== undefined;
  const workspaceTarget = useMemo(
    () => reference && ws ? {
      kind: "workspace" as const,
      ref: reference,
      worktree: ws.kind === "worktree",
      changesUnknown: ws.additions === null || ws.deletions === null,
      hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0,
    } : null,
    [reference, ws?.kind, ws?.additions, ws?.deletions],
  );
  // Batch selection keeps its original scope. Only the single-row action promotes the last chat.
  const batchTarget: ArchiveTarget | null = useMemo(
    () => node.agentKey === null ? workspaceTarget : rootAgent ? { kind: "agent", ref: rootAgent } : null,
    [node.agentKey, rootAgent, workspaceTarget],
  );
  const target = workspaceFromPrimary ? workspaceTarget : batchTarget;
  const linkedChildCount = useKeyed(ctx.archiveChildCounts, rootAgent?.key ?? "") ?? 0;
  const activeLinkedChild = useKeyed(ctx.activeArchiveAncestors, rootAgent?.key ?? "") === true;
  const totalChildren = Math.max(summary?.totalCount ?? 0, linkedChildCount);
  const workspaceActive = useKeyed(ctx.activeArchiveWorkspaces, node.key) === true;
  const canArchiveWorkspace = !!workspaceTarget && ws?.indicator !== "running" && !workspaceActive && !root?.activeTurn && !hasActiveDescendants && !activeLinkedChild;
  const canArchiveBatch = node.agentKey !== null
    ? !!rootAgent && !!root && !root.activeTurn && !hasActiveDescendants && !activeLinkedChild
    : canArchiveWorkspace;
  const canArchive = workspaceFromPrimary ? canArchiveWorkspace && canArchiveBatch : canArchiveBatch;
  const lastChat = lastChatKey === undefined ? undefined : { key: lastChatKey, byWorkspace: ctx.soleArchiveChats };
  // Selecting an idle workspace moves it out of Inactive without adding a chat.
  const archive = useArchive(target, {
    inactive, enabled: canArchive, descendants: totalChildren, lastChat,
    emptyWorkspace: node.agentKey === null ? ctx.soleArchiveChats : undefined,
  });
  // Every chat offers an explicit workspace action, even when the primary action already
  // promotes its last chat. This separate action always confirms the workspace-wide scope.
  const explicitWorkspaceTarget = rootAgent ? workspaceTarget : null;
  const archiveWorkspace = useArchive(explicitWorkspaceTarget, { enabled: canArchiveWorkspace, descendants: 0 });
  const rename = useCarrierRename(reference ?? null, rootAgent ?? null, ws?.title ?? null);
  const renameWorkspace = useWorkspaceRename(ws ? reference ?? null : null, ws?.title ?? null);
  const detach = useDetach(rootAgent ?? null, root?.parentAgent?.key ?? null, !archive.pending && !archiveWorkspace.pending);
  const newChild = useNewChildChat(rootAgent && root ? { parent: rootAgent, workspace: root.workspace, provider: root.provider, model: root.model } : null,
    !archive.pending && !archiveWorkspace.pending, ctx.view.navigation.openAgent);
  const cancelAgentAction = useCancelAgent();
  const markUnreadAction = useMarkWorkspaceUnread();
  const reloadAgentAction = useReloadAgent();
  const newTerminal = useOpenNewTerminal(ctx.view.navigation.openTerminal);
  const canRenameRoot = useCanRenameAgent(rootAgent ?? null);
  const renameLabel = t(canRenameRoot ? "renameChatAndWorkspace" : "renameWorkspace");
  const beginRename = rename.begin;
  const togglePin = () => {
    if (!reference) return;
    const work: Promise<unknown>[] = [];
    if (rootAgent) {
      ctx.setTopPinned([rootAgent.key], !rowPinned);
      if (rowPinned && ws?.pinned) work.push(paseo.workspaces.ref(reference).setPinned(false));
    } else {
      work.push(paseo.workspaces.ref(reference).setPinned(!rowPinned));
    }
    Promise.all(work).catch(() => toast.error(te("pinFailed")));
  };
  const open_ = () =>
    rootAgent
      ? ctx.view.navigation.openAgent(rootAgent)
      : reference && ctx.view.navigation.openWorkspace(reference);
  const rowSelected = useKeyed(ctx.selectedRows, node.key) === true;
  const terminals = useKeyed(ctx.workspaceTerminals, node.key);
  const hasTerminals = !!terminals && terminals.scripts.length + terminals.terminals.length > 0;
  const worktree = useKeyed(ctx.worktrees, reference && ws ? worktreeKey(reference.hostId, ws.directory) : "") ?? null;
  const branchesBelow = useKeyed(ctx.branchesBelow, node.key) ?? null;
  const setRowDescriptor = ctx.setRowDescriptor;
  useEffect(() => {
    if (!ws || !reference || label === undefined) {
      setRowDescriptor(node.key, null);
      return;
    }
    setRowDescriptor(node.key, {
      key: node.key,
      kind: "workspace",
      label,
      workspaceRef: reference,
      agentRef: rootAgent ?? null,
      pinned: rowPinned,
      canArchive: canArchiveBatch,
      worktree: ws.kind === "worktree",
      hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0,
      descendants: totalChildren,
      inactive,
      archiveTarget: batchTarget,
      activeTurn: rootAgent ? (root?.activeTurn ?? false) : ws.indicator === "running",
      copyRefId: rootAgent ? rootAgent.id : reference.id,
    });
  }, [
    setRowDescriptor,
    inactive,
    node.key,
    rowPinned,
    ws?.kind,
    ws?.additions,
    ws?.deletions,
    ws?.indicator,
    reference,
    label,
    rootAgent,
    canArchiveBatch,
    totalChildren,
    batchTarget,
    root?.activeTurn,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!ws || !reference || label === undefined) return null;
  const { p, g, settings } = ctx;
  const parentHostId = rootAgent ? root?.parentHostId ?? null : ws.parentHostId;
  const outsideHostFilter = (settings.grouping === "status" || ctx.inPinnedSection === true) && !ctx.includesHost(reference.hostId);
  // The status mark belongs to this chat. The capsule reports activity below it.
  const bucket = root?.bucket ?? "done";
  const modal = target?.kind === "agent" ? (
    <ArchiveModal state={archive} title={label} target={target} descendants={totalChildren} danger={false} p={p} confirmHidden={!canArchive} error={!canArchive && !archive.pending ? t("archiveBecameBlocked") : undefined} />
  ) : null;
  const shownWorkspaceTarget = workspaceFromPrimary ? workspaceTarget : explicitWorkspaceTarget;
  const showPrimaryArchive = workspaceFromPrimary && !archiveWorkspace.confirming;
  const workspaceArchiveModal = shownWorkspaceTarget ? (
    <WorkspaceArchiveModal
      state={showPrimaryArchive ? archive : archiveWorkspace}
      title={ws.label}
      target={shownWorkspaceTarget}
      descendants={showPrimaryArchive ? totalChildren : 0}
      explicit={!showPrimaryArchive || lastChatKey === undefined}
      p={p}
      enabled={showPrimaryArchive ? canArchive : canArchiveWorkspace}
    />
  ) : null;
  const canRetitle = ctx.retitleAvailable(reference.hostId);
  const triggerAiRetitle = () => runAiRetitle(paseo, reference, rootAgent?.id, toast, te);
  const renameModal = (
    <RenameModal
      state={rename}
      title={renameLabel}
      fallback={renameFallback(ws.branch, ws.directory)}
      p={p}
      onAiRetitle={canRetitle ? triggerAiRetitle : undefined}
    />
  );
  const badge = worktreeBadge(worktree);
  const barColorKey = settings.worktreeBadgeMode === "hidden" ? null : worktreeBarColorKey(worktree, ws);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
  const showFullBadge = badgeMode === "full" && showBadge;
  const showIconBadge = badgeMode === "icon" || (badgeMode === "full" && !showBadge);
  const workspaceFields = {
    reference,
    branch: ws.branch ?? worktree?.branch ?? null,
    project: ws.project,
    labels: ws.labels,
  };
  const workspaceDiff = ws.additions !== null && ws.deletions !== null
    ? { additions: ws.additions, deletions: ws.deletions }
    : null;

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "select",
        label: rowSelected ? te("deselectItem") : te("selectItem"),
        icon: rowSelected ? "Square" : "CheckSquare",
        onPress: () => ctx.toggleSelectRow(node.key, true),
      },
      ...chatPinActions(node.key, rowPinned, togglePin, ctx, te),
    ];
    if (root?.parentAgent) {
      items.push({ id: "jump-parent", label: t("jumpToParentChat"), icon: "CornerUpRight", onPress: () => ctx.view.navigation.openAgent(root.parentAgent!) });
    }
    if (newChild.available) {
      items.push({ id: "new-child-chat", label: t("newChildChat"), icon: "GitFork", disabled: !newChild.enabled || newChild.pending, onPress: newChild.begin });
    }
    if (detach.available) {
      items.push({
        id: "detach",
        label: t("detach"),
        icon: "Unlink",
        disabled: !detach.enabled || detach.pending,
        onPress: detach.begin,
      });
    }
    if (rootAgent && root?.activeTurn) {
      const canStop = cancelAgentAction.canCancel(rootAgent);
      items.push({
        id: "stop-agent",
        label: t("stopAgent"),
        icon: "Square",
        disabled: !canStop,
        disabledReason: canStop ? undefined : t("stopAgentOtherHost"),
        onPress: () => cancelAgentAction.run(rootAgent),
      });
    }
    if (rootAgent) {
      items.push({
        id: "reload-agent",
        label: t("reloadAgent"),
        icon: "RefreshCw",
        onPress: () => reloadAgentAction(rootAgent),
      });
    }
    const unread = ctx.unreadUnder(node.key);
    if (unread.length > 0) {
      items.push({
        id: "mark-read",
        label: unread.length === 1 ? t("markRead") : t("markReadBelow", { n: unread.length }),
        icon: "CheckCheck",
        onPress: () => ctx.markRead(unread),
      });
    } else {
      const canUnread = markUnreadAction.canMark(reference);
      items.push({
        id: "mark-unread",
        label: t("markUnread"),
        icon: "Mail",
        disabled: !canUnread,
        disabledReason: canUnread ? undefined : t("markUnreadOtherHost"),
        onPress: () => markUnreadAction.run(reference),
      });
    }
    items.push(
      {
        id: "rename",
        label: renameLabel,
        icon: "Pencil",
        onPress: beginRename,
      },
    );
    // On remote/empty rows the existing action already changes only the workspace.
    if (canRenameRoot) {
      items.push({
        id: "rename-workspace",
        label: t("renameWorkspace"),
        icon: "Pencil",
        onPress: renameWorkspace.begin,
      });
    }

    if (canRetitle) {
      items.push({
        id: "ai-retitle",
        label: te("aiRetitle"),
        icon: "Sparkles",
        onPress: triggerAiRetitle,
      });
    }
    if (summary && summary.totalCount > 0) {
      items.push({
        id: "toggle-children",
        label: open ? te("collapseChildren", { n: summary.totalCount }) : te("expandChildren", { n: summary.totalCount }),
        icon: open ? "ChevronUp" : "ChevronDown",
        onPress: () => ctx.toggleNode(node.key, true),
      });
    }
    const canOpenTerminal = newTerminal.canOpen(reference.hostId);
    items.push(
      {
        id: "new-terminal",
        label: t("newTerminal"),
        icon: "SquareTerminal",
        separatorBefore: true,
        disabled: !canOpenTerminal,
        disabledReason: canOpenTerminal ? undefined : t("newTerminalOtherHost"),
        onPress: () => newTerminal.open({ hostId: reference.hostId, cwd: ws.directory, workspaceId: reference.id }),
      },
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        onPress: () => {
          copyText(ws.directory).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          const text = rootAgent ? `${ws.label} (${rootAgent.id})` : `${ws.label} (${reference.id})`;
          copyText(text).then(() => toast.show(te("copiedRef"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "archive",
        label: t(lastChat ? "archiveChatAndWorkspace" : workspaceFromPrimary ? "archiveWorkspace" : "archiveChat"),
        icon: "Archive",
        separatorBefore: true,
        disabled: !canArchive || archive.pending || archiveWorkspace.pending || detach.pending || newChild.pending,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: workspaceFromPrimary && workspaceTarget?.worktree,
        onPress: archive.begin,
      },
    );
    if (explicitWorkspaceTarget) {
      items.push({
        id: "archive-workspace",
        label: t("archiveWorkspace"),
        icon: "Archive",
        disabled: !canArchiveWorkspace || archive.pending || archiveWorkspace.pending || detach.pending || newChild.pending,
        disabledReason: !canArchiveWorkspace ? te("archiveBlocked") : undefined,
        danger: explicitWorkspaceTarget.worktree,
        onPress: archiveWorkspace.begin,
      });
    }
    return items;
  };

  const branchSummary = settings.rowDisplay.branch && !open && branchesBelow?.length
    ? <BranchesBelow branches={branchesBelow} ctx={ctx} /> : null;
  const detailLines = (
    <>
      <CardBranch worktree={worktree} badge={badge} fallback={ws.branch} p={p} />
      {branchSummary}
      <CardLine icon="Folder" p={p}>{ws.directory}</CardLine>
      {ws.additions !== null && ws.deletions !== null ? <CardDiff additions={ws.additions} deletions={ws.deletions} p={p} /> : null}
      <CardTerminals workspaceKey={node.key} ctx={ctx} />
    </>
  );

  return (
    <>
    {modal}
    {workspaceArchiveModal}
    <DetachModal state={detach} title={label} p={p} />
    <NewChildChatModal state={newChild} title={label} p={p} />
    {renameModal}
    <RenameModal
      state={renameWorkspace}
      title={t("renameWorkspace")}
      fallback={renameFallback(ws.branch, ws.directory)}
      p={p}
    />
    <Row
      depth={depth}
      active={active}
      hasWorktreeBar={!!barColorKey}
      selected={rowSelected}
      withDetails={settings.rowLayout === "two-line"}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      label={t("openRow", { name: label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) open_();
      }}
      onLongPress={() =>
        rowSelected
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(label, 16, 16, buildMenuItems(), detailLines)
      }
      onContextMenu={(x, y) =>
        rowSelected
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(label, x, y, buildMenuItems(), detailLines)
      }
      card={() => (
        <>
          <CardTitle
            mark={rootAgent && root?.provider ? <ProviderMark provider={root.provider} hostId={rootAgent.hostId} p={p} /> : <Glyph name="FolderGit2" ctx={ctx} />}
            title={label}
            p={p}
          />
          {detailLines}
        </>
      )}
      ctx={ctx}
    >
      {(hovered) => {
        const actions = hovered && !archive.confirming && !archiveWorkspace.confirming && !detach.confirming && !newChild.editing && !rename.editing && !renameWorkspace.editing;
        const title = (
          <Text
            numberOfLines={1}
            style={{
              ...titleStyle(ctx, hovered || active, active),
              // An empty workspace is a place, not a session: it reads quieter than the rows around it.
              ...(rootAgent || hovered || active ? null : { color: p.muted, fontStyle: "italic" as const }),
            }}
          >
            {label}
          </Text>
        );
        const menuItems = actions ? buildMenuItems() : [];
        const pins = <PinMark level={ctx.isLevelPinned(node.key)} ctx={ctx} />;
        // Only a visible archive button replaces the idle mark, not hover itself.
        const archiveVisible = settings.hoverActions.includes("archive")
          && menuItems.some((item) => item.id === "archive" && !item.disabled);
        const status = (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <RowCapsule node={node} open={open} running={runningBadge} ctx={ctx} />
            {actions ? <HoverActions items={menuItems} ctx={ctx} archiveWidth={statusSlotWidth(bucket, true)} /> : null}
            {!archiveVisible || bucket === "running" || bucket === "needs_input" ? <StatusMark bucket={bucket} p={p} snug /> : null}
          </View>
        );
        const layout = settings.rowLayout;
        const iconBadge = layout !== "quiet" && worktree && badge && showIconBadge
          ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null;
        const facts = layout !== "quiet" ? (
          <WorkspaceRowDetails
            settings={settings} p={p} fields={workspaceFields}
            worktree={worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null}
            extra={hasTerminals ? <TerminalChips workspaceKey={node.key} height={SESSION_DETAIL_HEIGHT} ctx={ctx} /> : null}
          />
        ) : null;
        const trailing = <WorkspaceTrailing settings={settings} p={p} diff={workspaceDiff} activityAt={root?.activityAt ?? ws.activityAt} />;
        const body = (
          <>
            <View style={{ height: g.titleLine, flexDirection: "row", alignItems: "center", gap: ROW_TRAILING_GAP }}>
              {title}{pins}{iconBadge}
              {layout === "single" ? <>{facts}{branchSummary}</> : null}
              {status}
              <RowHostBadges settings={settings} p={p} hostId={reference.hostId} parentHostId={parentHostId}
                outsideHostFilter={outsideHostFilter} detailHostId={reference.hostId} />
              {trailing}
            </View>
            {layout === "two-line" ? <View style={sessionDetailLine}>{facts}{branchSummary}</View> : null}
          </>
        );
        return (
          <>
            {barColorKey ? <WorktreeBar colorKey={barColorKey} lane={lane} p={p} /> : null}
            {/* The harness's logo always: the capsule folds and opens the row. */}
            {rootAgent && root?.provider ? (
                  <ProviderMark provider={root.provider} hostId={rootAgent.hostId} p={ctx.p} />
                ) : (
                  <Glyph name="FolderGit2" ctx={ctx} />
                )}
            <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
              {body}
            </View>
          </>
        );
      }}
    </Row>
    </>
  );
});

export const AgentRow = memo(function AgentRow({
  node,
  depth,
  open,
  away,
  lane,
  runningBadge,
  inactive = false,
  ctx,
}: {
  node: Extract<TreeNode, { kind: "agent" }>;
  depth: number;
  open: boolean;
  /** The agent's workspace when it differs from its parent's; shown under the title. */
  away: string | null;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  inactive?: boolean;
  ctx: Ctx;
}) {
  const paseo = usePaseo();
  const reference = ctx.agentRefs.get(node.key);
  const pinned = ctx.isTopPinned(node.key);
  const agent = useAgent(reference ?? node.key, (a) => ({
    label: a.title ?? a.provider,
    title: a.title,
    provider: a.provider,
    status: a.status,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    parentAgent: a.parentAgent,
    workspace: a.workspace,
    model: a.model,
    parentHostId: a.parentAgent?.hostId ?? null,
    activityAt: ctx.settings.rowDisplay.trailing === "activity" ? effectiveChatActivityAt(node.key, a, ctx.activityFreezes) : null,
    cwd: a.cwd,
  }));
  const active = ctx.view.active.agent?.key === node.key;
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const hasActiveDescendants = summary?.hasActiveDescendants ?? false;
  const linkedChildCount = useKeyed(ctx.archiveChildCounts, node.key) ?? 0;
  const activeLinkedChild = useKeyed(ctx.activeArchiveAncestors, node.key) === true;
  const totalChildren = Math.max(summary?.totalCount ?? 0, linkedChildCount);
  const chatTarget: ArchiveTarget | null = useMemo(
    () => (reference ? { kind: "agent", ref: reference } : null),
    [reference],
  );
  const rename = useAgentRename(reference ?? null, agent?.title ?? null);
  const togglePin = () => {
    if (reference) ctx.setTopPinned([reference.key], !pinned);
  };
  const agentWsKey = ctx.agentWorkspace.get(node.key);
  const agentWsRef = agentWsKey ? (ctx.workspaceRefs.get(agentWsKey) ?? null) : null;
  const ownWorkspace = away && node.ownsWorkspace ? away : null;
  const soleChat = useKeyed(ctx.soleArchiveChats, agentWsKey ?? "");
  const lastChat = soleChat === node.key;
  // Any chat can explicitly archive its workspace, not only the displayed workspace owner.
  const agentWorkspaceFacts = useWorkspace(agentWsRef ?? "", (w) => ({
    title: w.title,
    directory: w.directory,
    hostId: w.hostId,
    label: w.title ?? w.name,
    kind: w.kind,
    indicator: w.indicator,
    branch: w.branch,
    project: w.projectDisplayName,
    labels: ctx.settings.rowDisplay.labels ? w.labels : EMPTY_LABELS,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  const renameWorkspace = useWorkspaceRename(agentWorkspaceFacts ? agentWsRef : null, agentWorkspaceFacts?.title ?? null);
  const ownWs = ownWorkspace ? agentWorkspaceFacts : null;
  const ownDiff =
    ownWs && ownWs.additions !== null && ownWs.deletions !== null
      ? { additions: ownWs.additions, deletions: ownWs.deletions }
      : null;
  const isOwnWorktree = !!agentWsRef && ownWs?.kind === "worktree";
  const ownHasChanges = ownDiff !== null && ownDiff.additions + ownDiff.deletions > 0;
  const hasArchiveWorkspace = !!agentWorkspaceFacts;
  const archiveWorktree = agentWorkspaceFacts?.kind === "worktree";
  const archiveHasChanges = (agentWorkspaceFacts?.additions ?? 0) + (agentWorkspaceFacts?.deletions ?? 0) > 0;
  const workspaceTarget = useMemo(
    () => agentWsRef && hasArchiveWorkspace ? {
      kind: "workspace" as const,
      ref: agentWsRef,
      worktree: archiveWorktree,
      changesUnknown: agentWorkspaceFacts?.additions == null || agentWorkspaceFacts.deletions === null,
      hasChanges: archiveHasChanges,
    } : null,
    [agentWsRef, hasArchiveWorkspace, archiveWorktree, archiveHasChanges, agentWorkspaceFacts?.additions, agentWorkspaceFacts?.deletions],
  );
  const workspaceActive = useKeyed(ctx.activeArchiveWorkspaces, agentWsKey ?? "") === true;
  const canArchiveChat = !!agent && !isAgentTurnActive(agent.status) && !hasActiveDescendants && !activeLinkedChild;
  const canArchiveWorkspace = !!workspaceTarget && agentWorkspaceFacts?.indicator !== "running" && !workspaceActive && canArchiveChat;
  const target = lastChat ? workspaceTarget : chatTarget;
  const canArchive = lastChat ? canArchiveWorkspace : canArchiveChat;
  const lastChatArchive = lastChat ? { key: node.key, byWorkspace: ctx.soleArchiveChats } : undefined;
  const archive = useArchive(target, { inactive, enabled: canArchive, descendants: totalChildren, lastChat: lastChatArchive });
  const explicitWorkspaceTarget = workspaceTarget;
  const archiveWorkspace = useArchive(explicitWorkspaceTarget, { enabled: canArchiveWorkspace, descendants: 0 });
  const detach = useDetach(reference ?? null, agent?.parentAgent?.key ?? null, !archive.pending && !archiveWorkspace.pending);
  const newChild = useNewChildChat(reference && agent ? { parent: reference, workspace: agent.workspace, provider: agent.provider, model: agent.model } : null,
    !archive.pending && !archiveWorkspace.pending, ctx.view.navigation.openAgent);
  const cancelAgentAction = useCancelAgent();
  const markUnreadAction = useMarkWorkspaceUnread();
  const reloadAgentAction = useReloadAgent();
  const newTerminal = useOpenNewTerminal(ctx.view.navigation.openTerminal);
  const rowSelected = useKeyed(ctx.selectedRows, node.key) === true;
  const ownTerminals = useKeyed(ctx.workspaceTerminals, ownWorkspace ?? "");
  const hasTerminals = !!ownWorkspace && !!ownTerminals && ownTerminals.scripts.length + ownTerminals.terminals.length > 0;
  const worktree = useKeyed(ctx.worktrees, reference && agent ? worktreeKey(reference.hostId, agent.cwd) : "") ?? null;
  const branchesBelow = useKeyed(ctx.branchesBelow, node.key) ?? null;
  const setRowDescriptor = ctx.setRowDescriptor;
  useEffect(() => {
    if (!agent || !reference) {
      setRowDescriptor(node.key, null);
      return;
    }
    setRowDescriptor(node.key, {
      key: node.key,
      kind: "agent",
      label: agent.label,
      workspaceRef: node.ownsWorkspace ? agentWsRef : null,
      agentRef: reference,
      pinned,
      canArchive: canArchiveChat,
      worktree: isOwnWorktree,
      hasChanges: ownHasChanges,
      descendants: totalChildren,
      inactive,
      archiveTarget: chatTarget,
      activeTurn: isAgentTurnActive(agent.status),
      copyRefId: reference.id,
    });
  }, [
    setRowDescriptor,
    inactive,
    node.key,
    node.ownsWorkspace,
    agent?.label,
    agent?.status,
    pinned,
    reference,
    agentWsRef,
    canArchiveChat,
    isOwnWorktree,
    ownHasChanges,
    totalChildren,
    chatTarget,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!agent || !reference) return null;
  const { p, g, settings } = ctx;
  const parentHostId = agent.parentHostId;
  const outsideHostFilter = (settings.grouping === "status" || ctx.inPinnedSection === true) && !ctx.includesHost(reference.hostId);
  const badge = worktreeBadge(worktree);
  const barColorKey = settings.worktreeBadgeMode === "hidden" ? null : worktreeBarColorKey(worktree, agentWorkspaceFacts, agent.cwd);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
  const showFullBadge = badgeMode === "full" && showBadge;
  const showIconBadge = badgeMode === "icon" || (badgeMode === "full" && !showBadge);
  const modal = target?.kind === "agent" ? (
    <ArchiveModal state={archive} title={agent.label} target={target} descendants={totalChildren} danger={false} p={p} confirmHidden={!canArchive} error={!canArchive && !archive.pending ? t("archiveBecameBlocked") : undefined} />
  ) : null;
  const showPrimaryWorkspaceArchive = lastChat && !archiveWorkspace.confirming;
  const workspaceArchiveModal = workspaceTarget ? (
    <WorkspaceArchiveModal
      state={showPrimaryWorkspaceArchive ? archive : archiveWorkspace}
      title={agentWorkspaceFacts?.label ?? agent.label}
      target={workspaceTarget}
      descendants={showPrimaryWorkspaceArchive ? totalChildren : 0}
      explicit={!showPrimaryWorkspaceArchive}
      p={p}
      enabled={canArchiveWorkspace}
    />
  ) : null;

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "select",
        label: rowSelected ? te("deselectItem") : te("selectItem"),
        icon: rowSelected ? "Square" : "CheckSquare",
        onPress: () => ctx.toggleSelectRow(node.key, true),
      },
      ...chatPinActions(node.key, pinned, togglePin, ctx, te),
    ];
    if (agent.parentAgent) {
      items.push({ id: "jump-parent", label: t("jumpToParentChat"), icon: "CornerUpRight", onPress: () => ctx.view.navigation.openAgent(agent.parentAgent!) });
    }
    if (newChild.available) {
      items.push({ id: "new-child-chat", label: t("newChildChat"), icon: "GitFork", disabled: !newChild.enabled || newChild.pending, onPress: newChild.begin });
    }
    if (detach.available) {
      items.push({
        id: "detach",
        label: t("detach"),
        icon: "Unlink",
        disabled: !detach.enabled || detach.pending,
        onPress: detach.begin,
      });
    }
    if (isAgentTurnActive(agent.status)) {
      const canStop = cancelAgentAction.canCancel(reference);
      items.push({
        id: "stop-agent",
        label: t("stopAgent"),
        icon: "Square",
        disabled: !canStop,
        disabledReason: canStop ? undefined : t("stopAgentOtherHost"),
        onPress: () => cancelAgentAction.run(reference),
      });
    }
    items.push({
      id: "reload-agent",
      label: t("reloadAgent"),
      icon: "RefreshCw",
      onPress: () => reloadAgentAction(reference),
    });
    const unread = ctx.unreadUnder(node.key);
    if (unread.length > 0) {
      items.push({
        id: "mark-read",
        label: unread.length === 1 ? t("markRead") : t("markReadBelow", { n: unread.length }),
        icon: "CheckCheck",
        onPress: () => ctx.markRead(unread),
      });
    } else if (agentWsRef) {
      const canUnread = markUnreadAction.canMark(agentWsRef);
      items.push({
        id: "mark-unread",
        label: t("markUnread"),
        icon: "Mail",
        disabled: !canUnread,
        disabledReason: canUnread ? undefined : t("markUnreadOtherHost"),
        onPress: () => markUnreadAction.run(agentWsRef),
      });
    }
    items.push({
      id: "rename",
      label: t("renameChat"),
      icon: "Pencil",
      disabled: !rename.available,
      disabledReason: rename.available ? undefined : t("renameOtherHost"),
      onPress: rename.begin,
    });
    if (renameWorkspace.available) {
      items.push({
        id: "rename-workspace",
        label: t("renameWorkspace"),
        icon: "Pencil",
        onPress: renameWorkspace.begin,
      });
    }
    if (agentWsRef && ctx.retitleAvailable(reference.hostId)) {
      items.push({
        id: "ai-retitle",
        label: te("aiRetitle"),
        icon: "Sparkles",
        onPress: () => runAiRetitle(paseo, agentWsRef, reference.id, toast, te),
      });
    }
    if (summary && summary.totalCount > 0) {
      items.push({
        id: "toggle-children",
        label: open ? te("collapseChildren", { n: summary.totalCount }) : te("expandChildren", { n: summary.totalCount }),
        icon: open ? "ChevronUp" : "ChevronDown",
        onPress: () => ctx.toggleNode(node.key, true),
      });
    }
    const canOpenTerminal = newTerminal.canOpen(reference.hostId);
    items.push(
      {
        id: "new-terminal",
        label: t("newTerminal"),
        icon: "SquareTerminal",
        separatorBefore: items.length > 0,
        disabled: !canOpenTerminal,
        disabledReason: canOpenTerminal ? undefined : t("newTerminalOtherHost"),
        onPress: () => newTerminal.open({
          hostId: reference.hostId,
          cwd: agent.cwd,
          workspaceId: agentWsRef?.id,
        }),
      },
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        onPress: () => {
          copyText(agent.cwd).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          copyText(`${agent.label} (${reference.id})`)
            .then(() => toast.show(te("copiedRef")))
            .catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "archive",
        label: t(lastChat ? "archiveChatAndWorkspace" : "archiveChat"),
        icon: "Archive",
        separatorBefore: true,
        disabled: !canArchive || archive.pending || archiveWorkspace.pending || detach.pending || newChild.pending,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: lastChat && workspaceTarget?.worktree,
        onPress: archive.begin,
      },
    );
    if (explicitWorkspaceTarget) {
      items.push({
        id: "archive-workspace",
        label: t("archiveWorkspace"),
        icon: "Archive",
        disabled: !canArchiveWorkspace || archive.pending || archiveWorkspace.pending || detach.pending || newChild.pending,
        disabledReason: !canArchiveWorkspace ? te("archiveBlocked") : undefined,
        danger: explicitWorkspaceTarget.worktree,
        onPress: archiveWorkspace.begin,
      });
    }
    return items;
  };

  const bucket = agentBucket(agent, ctx.hasPendingPermission(reference), ctx.statusAgentWorkspaces);
  const branchSummary = settings.rowDisplay.branch && !open && branchesBelow?.length
    ? <BranchesBelow branches={branchesBelow} ctx={ctx} /> : null;
  const detailLines = (
    <>
      <CardProject projectKey={node.foreignProject} ctx={ctx} />
      <CardBranch worktree={worktree} badge={badge} fallback={ownWs?.branch} p={p} />
      {branchSummary}
      <CardLine icon="Folder" p={p}>{agent.cwd}</CardLine>
      {ownDiff ? <CardDiff additions={ownDiff.additions} deletions={ownDiff.deletions} p={p} /> : null}
      <CardTerminals workspaceKey={ownWorkspace} ctx={ctx} />
    </>
  );

  return (
    <>
    {modal}
    {workspaceArchiveModal}
    <DetachModal state={detach} title={agent.label} p={p} />
    <NewChildChatModal state={newChild} title={agent.label} p={p} />
    <RenameModal
      state={rename}
      title={t("renameChat")}
      p={p}
      onAiRetitle={agentWsRef && ctx.retitleAvailable(reference.hostId) ? () => runAiRetitle(paseo, agentWsRef, reference.id, toast, te) : undefined}
    />
    {agentWorkspaceFacts ? (
      <RenameModal
        state={renameWorkspace}
        title={t("renameWorkspace")}
        fallback={renameFallback(agentWorkspaceFacts.branch, agentWorkspaceFacts.directory)}
        p={p}
      />
    ) : null}
    <Row
      depth={depth}
      active={active}
      hasWorktreeBar={!!barColorKey}
      selected={rowSelected}
      withDetails={settings.rowLayout === "two-line"}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      label={t("openAgentRow", { name: agent.label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) {
          ctx.view.navigation.openAgent(reference);
        }
      }}
      onLongPress={() =>
        rowSelected
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(agent.label, 16, 16, buildMenuItems(), detailLines)
      }
      onContextMenu={(x, y) =>
        rowSelected
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(agent.label, x, y, buildMenuItems(), detailLines)
      }
      card={() => (
        <>
          <CardTitle mark={<ProviderMark provider={agent.provider} hostId={reference.hostId} p={p} />} title={agent.label} p={p} />
          {detailLines}
        </>
      )}
      ctx={ctx}
    >
      {(hovered) => {
        const actions = hovered && !archive.confirming && !archiveWorkspace.confirming && !detach.confirming && !newChild.editing && !rename.editing && !renameWorkspace.editing;
        const title = (
          <Text numberOfLines={1} style={titleStyle(ctx, hovered || active, active)}>
            {agent.label}
          </Text>
        );
        const menuItems = actions ? buildMenuItems() : [];
        const pins = <PinMark level={ctx.isLevelPinned(node.key)} ctx={ctx} />;
        // Only a visible archive button replaces the idle mark, not hover itself.
        const archiveVisible = settings.hoverActions.includes("archive")
          && menuItems.some((item) => item.id === "archive" && !item.disabled);
        const status = (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <RowCapsule node={node} open={open} running={runningBadge} ctx={ctx} />
            {actions ? <HoverActions items={menuItems} ctx={ctx} archiveWidth={statusSlotWidth(bucket, true)} /> : null}
            {!archiveVisible || bucket === "running" || bucket === "needs_input" ? <StatusMark bucket={bucket} p={p} snug /> : null}
          </View>
        );
        const layout = settings.rowLayout;
        const iconBadge = layout !== "quiet" && worktree && badge && showIconBadge
          ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null;
        const fullBadge = worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null;
        const project = node.foreignProject;
        const facts = layout === "quiet" ? null : agentWorkspaceFacts && agentWsRef ? (
          <WorkspaceRowDetails
            settings={settings} p={p}
            fields={{ reference: agentWsRef, branch: worktree?.branch ?? agentWorkspaceFacts.branch, project: agentWorkspaceFacts.project, labels: agentWorkspaceFacts.labels }}
            worktree={fullBadge}
            includeRuntime={ownWorkspace !== null}
            extra={hasTerminals && ownWorkspace ? <TerminalChips workspaceKey={ownWorkspace} height={SESSION_DETAIL_HEIGHT} ctx={ctx} /> : null}
          />
        ) : fullBadge || (settings.rowDisplay.project && project) ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
            {fullBadge}
            {settings.rowDisplay.project && project ? <ForeignProjectChip projectKey={project} ctx={ctx} /> : null}
          </View>
        ) : null;
        const trailing = <WorkspaceTrailing settings={settings} p={p} diff={ownDiff} activityAt={agent.activityAt} />;
        const body = (
          <>
            <View style={{ height: g.titleLine, flexDirection: "row", alignItems: "center", gap: ROW_TRAILING_GAP }}>
              {title}{pins}{iconBadge}
              {layout === "single" ? <>{facts}{branchSummary}</> : null}
              {status}
              <RowHostBadges settings={settings} p={p} hostId={reference.hostId} parentHostId={parentHostId}
                outsideHostFilter={outsideHostFilter} detailHostId={agentWorkspaceFacts ? agentWsRef?.hostId : undefined} />
              {trailing}
            </View>
            {layout === "two-line" ? <View style={sessionDetailLine}>{facts}{branchSummary}</View> : null}
          </>
        );
        return (
          <>
            {barColorKey ? <WorktreeBar colorKey={barColorKey} lane={lane} p={p} /> : null}
            <ProviderMark provider={agent.provider} hostId={reference.hostId} p={ctx.p} />
            <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
              {body}
            </View>
          </>
        );
      }}
    </Row>
    </>
  );
});

// ── Running background work and provider sub-agents ────────────────────

/**
 * With the other row details: the branches its nested sessions work on, e.g. "● feat/x 5 · ● main 3 · +2".
 * The count of sessions is the capsule's; this line only says where they work, the two busiest
 * branches first and how many more. Shown only while the row is collapsed: expanded, the nested
 * rows show their own badges and color bars.
 */
function BranchesBelow({ branches, ctx }: { branches: readonly BranchBelow[]; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  const list = branches.map((b) => `${b.label} ${b.count}`).join(", ");
  const { shown, more } = shownBranches(branches);
  return (
    <View
      accessible
      accessibilityLabel={t("branchesBelow", { list })}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0, flexShrink: 1 }}
    >
      <View style={{ flexShrink: 0 }}>
        <Icon name="CornerDownRight" size={12} color={p.muted} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 12, lineHeight: SESSION_DETAIL_HEIGHT, color: p.muted }}>
        {shown.map((b, i) => {
          const color = b.worktreePath ? worktreeColor(p, b.worktreePath) : p.muted;
          return (
            <Text key={`${b.worktreePath ?? ""}|${b.label}`}>
              {i > 0 ? " · " : ""}
              <Text style={{ color }}>● {b.label}</Text>
              <Text style={{ fontVariant: ["tabular-nums"] }}> {b.count}</Text>
            </Text>
          );
        })}
        {more > 0 ? ` · +${more}` : null}
      </Text>
    </View>
  );
}

type GitWorktree = Extract<WorktreeInfo, { kind: "git" }>;

/** The card's branch line: the worktree badge's branch in its color, else Paseo's branch. */
export function CardBranch({ worktree, badge, fallback, p }: { worktree: GitWorktree | null; badge: WorktreeBadgeSpec | null; fallback?: string | null; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  if (worktree && badge) {
    const linked = badge.tone === "linked";
    return (
      <CardLine icon={linked ? "FolderGit2" : "GitBranch"} color={linked ? worktreeColor(p, worktree.worktreePath) : undefined} p={p}>
        {badge.detached ? t("worktreeDetached", { head: badge.label }) : badge.label}
      </CardLine>
    );
  }
  return fallback ? <CardLine icon="GitBranch" p={p}>{fallback}</CardLine> : null;
}

/** The card's project line, for rows that name a project: pinned rows and sessions in another project. */
export function CardProject({ projectKey, ctx }: { projectKey: string | null | undefined; ctx: Ctx }) {
  const reference = projectKey ? ctx.projectRefs.get(projectKey) : undefined;
  return reference ? <CardLine icon="Box" p={ctx.p}><ProjectName reference={reference} /></CardLine> : null;
}

/** The card's terminal and script counts. */
export function CardTerminals({ workspaceKey, ctx }: { workspaceKey: string | null; ctx: Ctx }) {
  const entry = useKeyed(ctx.workspaceTerminals, workspaceKey ?? "");
  if (!workspaceKey || !entry || entry.scripts.length + entry.terminals.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", gap: 10, paddingLeft: 2 }}>
      <TerminalChips workspaceKey={workspaceKey} height={17} ctx={ctx} />
    </View>
  );
}
