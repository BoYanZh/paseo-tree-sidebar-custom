// A project block: its header and menu, its rows, pointer rows and the folded groups at its end.
import { Fragment, memo, useContext, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, useHosts, useProject, useTranslation, useWorkspace, type ProjectRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { ProjectTree, TreeNode, TreePointer } from "../../shared/tree";
import {
  DEFAULT_HOST_COLOR,
  DEFAULT_HOST_ICON,
  HOST_ICON_LUCIDE,
  hostColorForeground,
  type ResolvedHostAppearance,
} from "../../shared/host-appearance";
import { worktreeKey } from "../../shared/project-rpc";
import { projectSessionRows } from "../../shared/sidebar-logic";
import { runningSubtasks } from "../../shared/sidebar-perf";
import { worktreeBadge } from "../look";
import { ProviderMark, StatusMark, agentBucket } from "../marks";
import { CardDiff, CardLine, CardTitle } from "./hover-card";
import { CardBranch, CardProject, CardTerminals } from "./session-rows";
import { chatText } from "../chat-strings";
import { DeleteProjectModal, HideProjectModal, useDeleteProject, useHideProject } from "../hide-project";
import { ProjectIconModal, useProjectIcon } from "../project-icon";
import { MoveButton } from "../project-order";
import { RenameModal, renameFallback, useProjectRename } from "../rename";
import { useOpenNewTerminal } from "../session-actions";
import { sidebarText } from "../sidebar-strings";
import { useKeyed } from "../keyed-store";
import { ContextMenuArea, type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { workspaceCustomTitle } from "../workspace-naming";
import {
  EMPTY_LAST_TRAIL,
  TrailContext,
  DragTargetContext,
  type Ctx,
  NO_POINTERS,
  IDLE_CONTINUES,
  EMPTY_MID_TRAIL,
} from "./context";
import { ProjectName, DragItem, FoldCapsule, Row, titleStyle, Glyph, useDragSource } from "./row";
import { ArchiveButton } from "../archive";
import { DetachModal, useDetach } from "../detach";
import { NewChildChatModal, useNewChildChat } from "../new-child-chat";
import { Node } from "./node";
import { HostBadge } from "./row-details";
import { PROJECT_ACTION_SIZE, ROW_TRAILING_GAP, ROW_TRAILING_INSET, rowTrailingSlot } from "./trailing-layout";

/** The head of one host's section, shown when more than one host is configured. */
export const HostHeader = memo(function HostHeader({ hostId, ctx, expanded, disabled, onToggle, move, menu, onNewWorkspace, appearance, onEditAppearance }: {
  hostId: string;
  ctx: Ctx;
  expanded: boolean;
  disabled: boolean;
  onToggle(hostId: string): void;
  move?: { canMoveUp: boolean; canMoveDown: boolean; onMove(hostId: string, direction: -1 | 1): void };
  menu?: {
    canMoveUp: boolean;
    canMoveDown: boolean;
    onMove(hostId: string, direction: -1 | 1): void;
    onStartReorder(): void;
  };
  onNewWorkspace?: () => void;
  appearance?: ResolvedHostAppearance;
  onEditAppearance?: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const { t } = useTranslation(sidebarText);
  const host = useHosts().find((h) => h.serverId === hostId);
  const status = host?.status;
  const label = ctx.hostLabel(hostId) || host?.label || hostId;
  const { p, g } = ctx;
  const hostFontSize = Math.max(15, g.titleFontSize + 2);
  const iconName = HOST_ICON_LUCIDE[appearance?.icon ?? DEFAULT_HOST_ICON];
  const iconColor =
    hostColorForeground(appearance?.color ?? DEFAULT_HOST_COLOR, p.dark ? "dark" : "light") ??
    (hovered ? p.foreground : p.muted);
  const buildMenuItems = (): ContextMenuItem[] => [
    ...(onNewWorkspace
      ? [{
          id: "new-workspace",
          label: t("newWorkspaceIn", { name: label }),
          icon: "Plus",
          onPress: onNewWorkspace,
        }]
      : []),
    ...(onEditAppearance
      ? [{
          id: "host-appearance",
          label: t("customizeHostAppearance"),
          icon: "Palette",
          onPress: onEditAppearance,
        }]
      : []),
    ...(menu
      ? [
          {
            id: "move-host-up",
            label: t("moveUp"),
            icon: "ArrowUp",
            separatorBefore: Boolean(onNewWorkspace || onEditAppearance),
            disabled: !menu.canMoveUp,
            onPress: () => menu.onMove(hostId, -1),
          },
          {
            id: "move-host-down",
            label: t("moveDown"),
            icon: "ArrowDown",
            disabled: !menu.canMoveDown,
            onPress: () => menu.onMove(hostId, 1),
          },
          {
            id: "reorder-hosts",
            label: t("reorderHosts"),
            icon: "ArrowUpDown",
            onPress: menu.onStartReorder,
          },
        ]
      : []),
  ];
  const hasMenu = !move && (Boolean(menu) || Boolean(onNewWorkspace) || Boolean(onEditAppearance));
  return (
    <ContextMenuArea
      onContextMenu={hasMenu ? (x, y) => ctx.openContextMenu(label, x, y, buildMenuItems()) : undefined}
    >
      <View
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingLeft: 8,
          paddingRight: 6,
          minHeight: Math.max(32, g.rowMinHeight),
          borderRadius: 7,
          backgroundColor: hovered ? p.hover : "transparent",
          opacity: status === "online" ? 1 : 0.6,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ expanded, disabled }}
          disabled={disabled}
          onPress={() => onToggle(hostId)}
          onLongPress={ctx.compact && hasMenu ? () => ctx.openContextMenu(label, 16, 16, buildMenuItems()) : undefined}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 7, minHeight: Math.max(32, g.rowMinHeight) }}
        >
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={15} color={hovered ? p.foreground : p.muted} />
          <Icon name={iconName} size={15} color={iconColor} />
          <Text numberOfLines={1} selectable={false} style={{ flex: 1, color: p.foreground, fontSize: hostFontSize, fontWeight: "700", letterSpacing: 0.2 }}>
            {label}
          </Text>
        </Pressable>
        {move ? (
          <>
            <MoveButton up disabled={!move.canMoveUp} onPress={() => move.onMove(hostId, -1)} p={p} label={t("moveHostUp", { host: label })} />
            <MoveButton up={false} disabled={!move.canMoveDown} onPress={() => move.onMove(hostId, 1)} p={p} label={t("moveHostDown", { host: label })} />
          </>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("newWorkspaceIn", { name: label })}
            accessibilityState={{ disabled: !onNewWorkspace }}
            disabled={!onNewWorkspace}
            hitSlop={6}
            onPress={onNewWorkspace ? ctx.guard(onNewWorkspace) : undefined}
            style={({ pressed }) => ({
              width: 24,
              height: 24,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              opacity: onNewWorkspace ? 1 : 0.35,
              backgroundColor: pressed ? p.pressed : "transparent",
            })}
          >
            <Icon name="Plus" size={15} color={hovered ? p.foreground : p.muted} />
          </Pressable>
        )}
      </View>
    </ContextMenuArea>
  );
});

const EMPTY_NODE_KEYS: readonly string[] = [];

/** Keep the existing touch target on compact layouts. */
function projectHeaderHeight(ctx: Ctx): number {
  return ctx.compact ? ctx.g.rowMinHeight : ctx.g.projectHeaderHeight;
}

export function ProjectPinDivider({ color }: { color: string }) {
  return <View accessible={false} pointerEvents="none" style={{ height: 1, backgroundColor: color }} />;
}

export function ProjectList({ projects, ctx }: { projects: readonly ProjectTree[]; ctx: Ctx }) {
  // These are the visible projects, already ordered with all project pins first.
  const firstUnpinned = projects.findIndex(({ projectKey }) => !ctx.isProjectPinned(projectKey));
  return projects.map((project, i) => (
    <Fragment key={project.projectKey}>
      {i > 0 && i === firstUnpinned ? <ProjectPinDivider color={ctx.p.guide} /> : null}
      <ProjectBlock project={project} ctx={ctx} />
    </Fragment>
  ));
}

function collectParentKeys(nodes: readonly TreeNode[]): string[] {
  const keys: string[] = [];
  const walk = (node: TreeNode) => {
    if (node.children.length === 0) return;
    keys.push(node.key);
    for (const child of node.children) walk(child);
  };
  for (const node of nodes) walk(node);
  return keys;
}

/** A project: its header, then its rows on the indented rail; an empty project offers a new chat. */
export const ProjectBlock = memo(function ProjectBlock({ project, ctx }: { project: ProjectTree; ctx: Ctx }) {
  const ref = ctx.projectRefs.get(project.projectKey);
  // While reordering only the headers show, so the whole list fits and moves read clearly.
  const open = !ctx.reordering && ctx.isProjectOpen(project.projectKey);
  const { p, g } = ctx;
  const headerHeight = projectHeaderHeight(ctx);
  const { t } = useTranslation(sidebarText);
  const pointers = !ctx.reordering && open ? (project.pointers ?? NO_POINTERS) : NO_POINTERS;
  const chat = ctx.isChatProject(project.projectKey);
  const empty = project.roots.length === 0 && (project.pointers?.length ?? 0) === 0;
  const { roots: visibleRoots, inactive } = projectSessionRows(project, {
    open,
    chat,
    activePath: ctx.activePath,
    keepActiveVisible: !ctx.reordering && ctx.settings.keepActiveVisibleWhenCollapsed,
    isOlderRoot: ctx.isOlderRoot,
    isLevelPinned: ctx.isLevelPinned,
  });
  // The key the idle-workspaces group used, so a group someone opened stays open.
  const inactiveKey = `idle:${project.projectKey}`;
  const inactiveOpen = ctx.isGroupOpen(inactiveKey);
  const parentNodeKeys = useMemo(() => collectParentKeys(project.roots), [project.roots]);
  const archiveInactive = () => {
    // The rows register what archiving them takes only once drawn.
    if (!inactiveOpen) ctx.toggleGroup(inactiveKey);
    ctx.archiveRows(inactive.map((node) => node.key));
  };
  const hasVisibleBody = visibleRoots.length > 0 || pointers.length > 0 || inactive.length > 0 || (open && empty);
  const projectsGroup = ctx.projectsGroup(project.projectKey);
  const target = useMemo(() => ({ group: projectsGroup, key: project.projectKey }), [projectsGroup, project.projectKey]);
  const hasReorderPeers = (ctx.projectIndex.get(project.projectKey)?.last ?? 0) > 0;
  const group = ctx.rootGroup(project.projectKey);
  if (!ref) return null;
  return (
    <DragItem target={target} inset={0} ctx={ctx}>
      <DragTargetContext.Provider value={hasReorderPeers ? target : null}>
        <ProjectRow
          reference={ref}
          open={open}
          hasVisibleBody={hasVisibleBody}
          parentNodeKeys={parentNodeKeys}
          inactiveCount={inactive.length}
          onArchiveInactive={inactive.length > 0 ? archiveInactive : undefined}
          ctx={ctx}
        />
      </DragTargetContext.Provider>
      {hasVisibleBody ? (
        // The project's line leaves its chevron and runs down to the first row.
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: g.x0 - 0.5,
            // From just under the chevron (centred in the header) to the first row's top.
            top: headerHeight / 2 + 8,
            height: Math.max(0, headerHeight / 2 - 8 + g.sectionHeaderGap + 2),
            width: 1,
            backgroundColor: p.guide,
          }}
        />
      ) : null}
      {open && empty ? (
        <TrailContext.Provider value={EMPTY_LAST_TRAIL}>
          <StartChatRow reference={ref} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {visibleRoots.map((node, i) => (
        <Node
          key={node.key}
          node={node}
          group={group}
          depth={0}
          place={null}
          trailContinues={EMPTY_LAST_TRAIL.continues}
          trailLast={i === visibleRoots.length - 1 && pointers.length === 0 && inactive.length === 0}
          ctx={ctx}
        />
      ))}
      {pointers.map((pointer, i) => (
        <TrailContext.Provider key={pointer.key} value={i === pointers.length - 1 && inactive.length === 0 ? EMPTY_LAST_TRAIL : EMPTY_MID_TRAIL}>
          <PointerRow pointer={pointer} projectKey={project.projectKey} ctx={ctx} />
        </TrailContext.Provider>
      ))}
      {inactive.length > 0 ? (
        <TrailContext.Provider value={EMPTY_LAST_TRAIL}>
          <FoldGroupRow
            label={t("inactiveGroup", { n: inactive.length })}
            open={inactiveOpen}
            onPress={() => ctx.toggleGroup(inactiveKey)}
            onArchiveAll={() => {
              // The rows register what archiving them takes only once drawn.
              if (!inactiveOpen) ctx.toggleGroup(inactiveKey);
              ctx.archiveRows(inactive.map((node) => node.key));
            }}
            ctx={ctx}
          />
        </TrailContext.Provider>
      ) : null}
      {inactive.length > 0 && inactiveOpen
        ? inactive.map((node, i) => (
            <Node
              key={node.key}
              node={node}
              group={inactiveKey}
              inactive
              depth={1}
              place={null}
              trailContinues={IDLE_CONTINUES}
              trailLast={i === inactive.length - 1}
              ctx={ctx}
            />
          ))
        : null}
    </DragItem>
  );
});

function markReadItem(unread: readonly string[], ctx: Ctx, t: (key: "markReadBelow", options: { n: number }) => string): ContextMenuItem[] {
  return unread.length === 0
    ? []
    : [{ id: "mark-read", label: t("markReadBelow", { n: unread.length }), icon: "CheckCheck", onPress: () => ctx.markRead(unread) }];
}

/** The project's "Inactive" group, closed by default: quiet sessions and empty workspaces. Its
 *  archive button (on hover, or the menu) archives the whole group after the batch dialog. */
export function FoldGroupRow({
  label,
  open,
  onPress,
  onArchiveAll,
  ctx,
}: {
  label: string;
  open: boolean;
  onPress(): void;
  onArchiveAll?: () => void;
  ctx: Ctx;
}) {
  const { p } = ctx;
  const { t } = useTranslation(sidebarText);
  const menu = (): ContextMenuItem[] =>
    onArchiveAll ? [{ id: "archive-all", label: t("inactiveArchiveAll"), icon: "Archive", danger: true, onPress: onArchiveAll }] : [];
  const usable = onArchiveAll && !ctx.reordering;
  return (
    <Row
      depth={0}
      active={false}
      label={label}
      onPress={onPress}
      onLongPress={usable ? () => ctx.openContextMenu(label, 16, 16, menu()) : undefined}
      onContextMenu={usable ? (x, y) => ctx.openContextMenu(label, x, y, menu()) : undefined}
      ctx={ctx}
    >
      {(hovered) => (
        <>
          <Glyph name={open ? "ChevronDown" : "ChevronRight"} ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
            {label}
          </Text>
          {usable && hovered ? <ArchiveButton onPress={ctx.guard(onArchiveAll)} label={t("inactiveArchiveAll")} p={p} /> : null}
        </>
      )}
    </Row>
  );
}

/**
 * Stands in a project for its sessions that sit under another project's row (they follow the
 * session that started them). Pressing it opens a sole session or toggles the list for several.
 * The chevron always toggles the list; the context menu can still jump to the parent row.
 */
export function PointerRow({ pointer, projectKey, ctx }: { pointer: TreePointer; projectKey: string; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  const rootRef = pointer.rootAgent ? ctx.agentRefs.get(pointer.rootAgent) : undefined;
  const agentLabel = useAgent(rootRef ?? pointer.rootAgent ?? "", (a) => a.title ?? a.provider) ?? "";
  // Named as its row shows it: a workspace row reads its workspace title first.
  const rootWorkspace = ctx.workspaceRefs.get(pointer.rootKey);
  const workspaceTitle = useWorkspace(rootWorkspace ?? "", (w) => workspaceCustomTitle(w)) ?? null;
  const rootLabel = workspaceTitle || agentLabel;
  const projectRef = ctx.projectRefs.get(pointer.rootProject);
  const singleRef = pointer.agents.length === 1 ? ctx.agentRefs.get(pointer.agents[0]) : undefined;
  const listKey = `${pointer.key}\u0000${projectKey}`;
  const open = ctx.isGroupOpen(listKey);
  const label = singleRef
    ? t("pointerOpen", { root: rootLabel })
    : open ? t("pointerHide") : t("pointerRow", { n: pointer.agents.length, root: rootLabel });
  const openMenu = (x: number, y: number) => ctx.openContextMenu(label, x, y, [
    {
      id: "jump-parent",
      label: t("pointerJumpToParent"),
      icon: "CornerUpRight",
      onPress: () => ctx.reveal(pointer.rootProject, pointer.rootKey),
    },
  ]);
  const trail = useContext(TrailContext);
  return (
    <>
      <Row
        depth={0}
        active={false}
        label={label}
        onPress={() => singleRef ? ctx.view.navigation.openAgent(singleRef) : ctx.toggleGroup(listKey)}
        onLongPress={() => openMenu(16, 16)}
        onContextMenu={openMenu}
        ctx={ctx}
      >
        {(hovered) => (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              accessibilityLabel={t(open ? "pointerHide" : "pointerShow")}
              hitSlop={6}
              onPress={(e) => {
                e.stopPropagation();
                ctx.guard(() => ctx.toggleGroup(listKey))();
              }}
            >
              <Glyph name={open ? "ChevronDown" : "CornerUpRight"} ctx={ctx} />
            </Pressable>
            <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
              {t("pointerCount", { n: pointer.agents.length })}
              {projectRef ? <ProjectName reference={projectRef} /> : null}
              {rootLabel ? ` · ${rootLabel}` : ""}
            </Text>
          </>
        )}
      </Row>
      {open
        ? pointer.agents.map((agentKey, i) => (
            <TrailContext.Provider
              key={agentKey}
              value={{ continues: [...trail.continues, !trail.last], last: i === pointer.agents.length - 1 }}
            >
              <PointedAgentRow
                agentKey={agentKey}
                rootProject={pointer.rootProject}
                rootKey={pointer.rootKey}
                ctx={ctx}
              />
            </TrailContext.Provider>
          ))
        : null}
    </>
  );
}

/** One session a pointer row lists: opens it, which also shows it under its root. */
export function PointedAgentRow({
  agentKey,
  rootProject,
  rootKey,
  ctx,
}: {
  agentKey: string;
  rootProject: string;
  rootKey: string;
  ctx: Ctx;
}) {
  const { p } = ctx;
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const reference = ctx.agentRefs.get(agentKey);
  const agent = useAgent(reference ?? agentKey, (a) => ({
    title: a.title,
    provider: a.provider,
    status: a.status,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    parentAgent: a.parentAgent,
    workspace: a.workspace,
    model: a.model,
    cwd: a.cwd,
  }));
  const detach = useDetach(reference ?? null, agent?.parentAgent?.key ?? null);
  const newChild = useNewChildChat(reference && agent ? { parent: reference, workspace: agent.workspace, provider: agent.provider, model: agent.model } : null,
    true, ctx.view.navigation.openAgent);
  const wsKey = ctx.agentWorkspace.get(agentKey) ?? null;
  const wsRef = wsKey ? (ctx.workspaceRefs.get(wsKey) ?? null) : null;
  const ws = useWorkspace(wsRef ?? wsKey ?? agentKey, (w) => ({
    branch: w.branch,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  const worktree = useKeyed(ctx.worktrees, reference && agent ? worktreeKey(reference.hostId, agent.cwd) : "") ?? null;
  const badge = worktreeBadge(worktree);
  const title = agent?.title || agent?.provider || agentKey;
  const active = ctx.view.active.agent?.key === agentKey;
  const diff = wsKey && ws && ws.additions !== null && ws.deletions !== null ? { additions: ws.additions, deletions: ws.deletions } : null;

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "jump-parent",
        label: t("pointerJumpToParent"),
        icon: "CornerUpRight",
        onPress: () => ctx.reveal(rootProject, rootKey),
      },
    ];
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
    const unread = ctx.unreadUnder(agentKey);
    if (unread.length > 0) {
      items.push({
        id: "mark-read",
        label: unread.length === 1 ? t("markRead") : t("markReadBelow", { n: unread.length }),
        icon: "CheckCheck",
        onPress: () => ctx.markRead(unread),
      });
    }
    if (agent) {
      items.push({
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: true,
        onPress: () => {
          copyText(agent.cwd).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      });
    }
    if (reference) {
      items.push({
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        separatorBefore: !agent,
        onPress: () => {
          copyText(`${title} (${reference.id})`).then(() => toast.show(te("copiedRef"))).catch(() => toast.error(te("copyFailed")));
        },
      });
    }
    return items;
  };

  const detailLines = agent ? (
    <>
      <CardProject projectKey={rootProject} ctx={ctx} />
      <CardBranch worktree={worktree} badge={badge} fallback={wsKey ? ws?.branch : null} p={p} />
      <CardLine icon="Folder" p={p}>{agent.cwd}</CardLine>
      {diff ? <CardDiff additions={diff.additions} deletions={diff.deletions} p={p} /> : null}
      <CardTerminals workspaceKey={wsKey} ctx={ctx} />
    </>
  ) : undefined;

  return (
    <>
    <DetachModal state={detach} title={title} p={p} />
    <NewChildChatModal state={newChild} title={title} p={p} />
    <Row
      depth={1}
      active={active}
      label={title}
      onPress={() => (reference ? ctx.view.navigation.openAgent(reference) : undefined)}
      onLongPress={() => ctx.openContextMenu(title, 16, 16, buildMenuItems(), detailLines)}
      onContextMenu={(x, y) => ctx.openContextMenu(title, x, y, buildMenuItems(), detailLines)}
      card={
        agent
          ? () => (
              <>
                <CardTitle mark={<ProviderMark provider={agent.provider} hostId={reference?.hostId} p={p} />} title={title} p={p} />
                {detailLines}
              </>
            )
          : undefined
      }
      ctx={ctx}
    >
      {(hovered) => (
        <>
          {agent ? <ProviderMark provider={agent.provider} hostId={reference?.hostId} p={p} /> : null}
          <Text numberOfLines={1} style={titleStyle(ctx, hovered, active)}>
            {title}
          </Text>
          {agent && reference ? <StatusMark bucket={agentBucket(agent, ctx.hasPendingPermission(reference), ctx.statusAgentWorkspaces)} p={p} /> : null}
        </>
      )}
    </Row>
    </>
  );
}

/** The one row of a project with no sessions: opens Paseo's new workspace screen for it. */
export function StartChatRow({ reference, ctx }: { reference: ProjectRef; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const { p } = ctx;
  return (
    <Row depth={0} active={false} label={t("startChat")} onPress={() => ctx.view.navigation.openProject(reference)} ctx={ctx}>
      {(hovered) => (
        <>
          <Glyph name="SquarePen" ctx={ctx} />
          <Text numberOfLines={1} style={{ ...titleStyle(ctx, hovered), color: hovered ? p.foreground : p.muted }}>
            {t("startChat")}
          </Text>
        </>
      )}
    </Row>
  );
}

/** Project header: a chevron where Paseo draws the project tile, then the muted name. The
 *  project's connector line starts under the chevron. */
export const ProjectRow = memo(function ProjectRow({
  reference,
  open,
  hasVisibleBody,
  parentNodeKeys = EMPTY_NODE_KEYS,
  inactiveCount = 0,
  onArchiveInactive,
  ctx,
}: {
  reference: ProjectRef;
  open: boolean;
  hasVisibleBody: boolean;
  parentNodeKeys?: readonly string[];
  inactiveCount?: number;
  onArchiveInactive?: () => void;
  ctx: Ctx;
}) {
  const toast = useToast();
  const { t, locale } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const { t: tc } = useTranslation(chatText);
  const project = useProject(reference, (pr) => ({ displayName: pr.displayName, rootPath: pr.rootPath }));
  const chat = ctx.isChatProject(reference.key);
  const displayName = chat ? tc("title") : project?.displayName;
  const host = ctx.hostLabel(reference.hostId);
  // Menus and the hide dialog name the host too, so the right one of two same-named projects is meant.
  const name = displayName && host ? `${displayName} · ${host}` : displayName;
  const [hovered, setHovered] = useState(false);
  const [actionHovered, setActionHovered] = useState(false);
  const hide = useHideProject(reference);
  const removal = useDeleteProject(reference);
  const rename = useProjectRename(chat ? null : reference, project?.displayName ?? null);
  const projectIcon = useProjectIcon(chat ? null : reference);
  const newTerminal = useOpenNewTerminal(ctx.view.navigation.openTerminal);
  const pinned = ctx.isProjectPinned(reference.key);
  const { index, last } = ctx.projectIndex.get(reference.key) ?? { index: 0, last: 0 };
  const dragTarget = useContext(DragTargetContext);
  const dragSource = useDragSource(dragTarget, ctx);
  const projectSummary = useKeyed(ctx.projectSummary, reference.key);
  const foldedSummary = !open && !ctx.reordering ? projectSummary : undefined;
  // Folded over the workspace that is open right now: the header is the only place left to show it.
  const activeKey = ctx.view.active.workspace?.key ?? null;
  const holdsActive = !open && activeKey !== null && ctx.workspaceProject.get(activeKey) === reference.key;
  const { p, g } = ctx;
  if (!name || !project) return null;

  const canOpenTerminal = newTerminal.canOpen(reference.hostId);
  const buildMenuItems = (): ContextMenuItem[] => [
    {
      id: "new-session",
      label: chat ? tc("newChat") : te("newSession"),
      icon: "SquarePen",
      onPress: () => ctx.view.navigation.openProject(reference),
    },
    {
      id: "new-terminal",
      label: t("newTerminal"),
      icon: "SquareTerminal",
      disabled: !canOpenTerminal,
      disabledReason: canOpenTerminal ? undefined : t("newTerminalOtherHost"),
      onPress: () => newTerminal.open({ hostId: reference.hostId, cwd: project.rootPath }),
    },
    {
      id: "toggle-project",
      label: open ? te("collapse") : te("expand"),
      icon: open ? "ChevronUp" : "ChevronDown",
      onPress: () => ctx.toggleProject(reference.key),
    },
    ...(parentNodeKeys.length > 0
      ? [
          {
            id: "expand-all-children",
            label: t("expandAllInProject"),
            icon: "ChevronsDown",
            onPress: () => {
              if (!open) ctx.toggleProject(reference.key);
              ctx.setNodesOpen(parentNodeKeys, true);
            },
          },
          {
            id: "collapse-all-children",
            label: t("collapseAllInProject"),
            icon: "ChevronsUp",
            onPress: () => ctx.setNodesOpen(parentNodeKeys, false),
          },
        ]
      : []),
    {
      id: "pin-project",
      label: te(pinned ? "unpinProject" : "pinProject"),
      icon: pinned ? "PinOff" : "Pin",
      onPress: () => ctx.toggleProjectPin(reference.key),
    },
    ...(chat
      ? []
      : [
          {
            id: "rename-project",
            label: t("renameProject"),
            icon: "Pencil",
            disabled: !rename.available,
            disabledReason: rename.available ? undefined : t("renameProjectOtherHost"),
            onPress: rename.begin,
          },
          {
            id: "set-project-icon",
            label: t("setProjectIcon"),
            icon: "Image",
            disabled: !projectIcon.available,
            disabledReason: projectIcon.available ? undefined : t("projectIconOtherHost"),
            onPress: projectIcon.begin,
          },
        ]),
    ...markReadItem(ctx.unreadInProject(reference.key), ctx, t),
    {
      id: "copy-path",
      label: te("copyPath"),
      icon: "Folder",
      separatorBefore: true,
      onPress: () => {
        copyText(project.rootPath).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
      },
    },
    {
      id: "move-to-top",
      label: t("moveToTop"),
      icon: "ArrowUpToLine",
      separatorBefore: true,
      disabled: index === 0,
      onPress: () => ctx.moveProjectToEdge(reference.key, "top"),
    },
    {
      id: "move-up",
      label: t("moveUp"),
      icon: "ArrowUp",
      disabled: index === 0,
      onPress: () => ctx.moveProject(reference.key, -1),
    },
    {
      id: "move-down",
      label: t("moveDown"),
      icon: "ArrowDown",
      disabled: index >= last,
      onPress: () => ctx.moveProject(reference.key, 1),
    },
    {
      id: "move-to-bottom",
      label: t("moveToBottom"),
      icon: "ArrowDownToLine",
      disabled: index >= last,
      onPress: () => ctx.moveProjectToEdge(reference.key, "bottom"),
    },
    ...(onArchiveInactive && inactiveCount > 0
      ? [
          {
            id: "archive-inactive",
            label: t("archiveInactiveInProject", { n: inactiveCount }),
            icon: "Archive",
            separatorBefore: true,
            danger: true,
            onPress: onArchiveInactive,
          },
        ]
      : []),
    {
      id: "hide",
      label: t("hide"),
      icon: "EyeOff",
      separatorBefore: !(onArchiveInactive && inactiveCount > 0),
      onPress: hide.begin,
    },
    // General's folder holds every free chat; removing it from Paseo would archive them all.
    ...(chat
      ? []
      : [
          {
            id: "remove-project",
            label: t("removeFromPaseo"),
            icon: "Trash2",
            danger: true,
            disabled: !removal.available,
            disabledReason: removal.available ? undefined : t("removeProjectOtherHost"),
            onPress: removal.begin,
          },
        ]),
  ];

  const headerHeight = projectHeaderHeight(ctx);
  const actionTop = Math.round((headerHeight - PROJECT_ACTION_SIZE) / 2);
  const actionIconSize = 14;
  const trailingSlot = rowTrailingSlot(ctx.settings, locale);

  return (
    <>
    <HideProjectModal name={name} state={hide} p={p} />
    <DeleteProjectModal
      name={name}
      state={removal}
      inProject={(workspaceKey) => ctx.workspaceProject.get(workspaceKey) === reference.key}
      p={p}
    />
    {chat ? null : <ProjectIconModal name={name} state={projectIcon} p={p} />}
    {chat ? null : (
      <RenameModal
        state={rename}
        title={t("renameProject")}
        fallback={renameFallback(null, project.rootPath)}
        p={p}
      />
    )}
    <ContextMenuArea
      onContextMenu={!ctx.reordering ? (x, y) => ctx.openContextMenu(name, x, y, buildMenuItems()) : undefined}
    >
    {/* Track hover on the whole header, including the new workspace button. */}
    <View
      {...dragSource}
      style={{ marginBottom: hasVisibleBody ? g.sectionHeaderGap : 0 }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open, selected: holdsActive }}
        accessibilityLabel={name}
        accessibilityHint={foldedSummary?.totalCount ? te("projectCapsuleLabel", {
          n: foldedSummary.totalCount,
          running: runningSubtasks(foldedSummary),
          waiting: foldedSummary.needsCount,
          failed: foldedSummary.failedCount,
          finished: foldedSummary.attentionCount,
        }) : undefined}
        onPress={ctx.guard(() => (ctx.reordering ? undefined : ctx.toggleProject(reference.key)))}
        onLongPress={ctx.compact && !ctx.reordering ? () => ctx.openContextMenu(name, 16, 16, buildMenuItems()) : undefined}
        style={({ pressed }) => ({
          height: headerHeight,
          paddingVertical: 0,
          paddingLeft: 8,
          paddingRight: ctx.reordering ? 64 : ROW_TRAILING_INSET + trailingSlot.width + ROW_TRAILING_GAP,
          borderRadius: 7,
          flexDirection: "row",
          alignItems: "center",
          gap: ROW_TRAILING_GAP,
          backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
        })}
      >
        <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center" }}>
          <Icon
            name={ctx.reordering ? "GripVertical" : open ? "ChevronDown" : "ChevronRight"}
            size={14}
            color={hovered ? p.foreground : p.muted}
          />
        </View>
        {/* Not selectable, so dragging the header never selects its name. */}
        <Text
          numberOfLines={1}
          selectable={false}
          style={{
            flex: 1,
            minWidth: 0,
            color: holdsActive ? p.foreground : p.muted,
            fontSize: g.titleFontSize,
            fontWeight: "600",
            textAlign: "left",
          }}
        >
          {displayName}
        </Text>
        {pinned ? <Icon name="Pin" size={12} color={p.accent} /> : null}
        {foldedSummary ? (
          <FoldCapsule
            total={foldedSummary.totalCount}
            delegated={runningSubtasks(foldedSummary)}
            busy={foldedSummary.runningCount}
            needs={foldedSummary.needsCount}
            failed={foldedSummary.failedCount}
            attention={foldedSummary.attentionCount}
            ctx={ctx}
          />
        ) : null}
        <HostBadge settings={ctx.settings} p={p} hostId={reference.hostId} host={host} />
      </Pressable>
      {ctx.reordering ? (
        <View style={{ position: "absolute", right: 6, top: actionTop, flexDirection: "row", gap: 2 }}>
          <MoveButton up disabled={index === 0} onPress={() => ctx.moveProject(reference.key, -1)} p={p} />
          <MoveButton up={false} disabled={index >= last} onPress={() => ctx.moveProject(reference.key, 1)} p={p} />
        </View>
      ) : (
        <View pointerEvents="box-none" style={{ position: "absolute", right: ROW_TRAILING_INSET, top: actionTop, ...trailingSlot, alignItems: "flex-end" }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={chat ? tc("newChat") : t("newWorkspaceIn", { name })}
            hitSlop={6}
            onHoverIn={() => setActionHovered(true)}
            onHoverOut={() => setActionHovered(false)}
            onPress={ctx.guard(() => ctx.view.navigation.openProject(reference))}
            style={({ pressed }) => ({
              width: PROJECT_ACTION_SIZE,
              height: PROJECT_ACTION_SIZE,
              // Keep the glyph aligned with the trailing column while centering its highlight.
              marginRight: (actionIconSize - PROJECT_ACTION_SIZE) / 2,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed || actionHovered ? p.pressed : "transparent",
            })}
          >
            <Icon name="Plus" size={actionIconSize} color={p.muted} />
          </Pressable>
        </View>
      )}
    </View>
    </ContextMenuArea>
    </>
  );
});
