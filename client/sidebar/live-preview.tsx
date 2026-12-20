// The settings screen's live preview: a small made-up sidebar drawn with the same marks, capsule,
// pins and hover buttons as the tree, following every setting that changes how the tree looks.
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { showHostInRow } from "../../shared/row-display";
import { HOVER_ACTIONS, computeGeometry, type SidebarGeometry, type SidebarSettings } from "../../shared/sidebar-settings";
import { hoverButtonWidth, statusSlotWidth, selectionColors, type Bucket, type Palette } from "../look";
import { ProviderMark, StatusMark } from "../marks";
import { ProjectPinDivider } from "../tree/project";
import { HOVER_ICON, PinMark } from "../tree/row";
import { HostBadge, RowFacts, WorkspaceTrailing } from "../tree/row-details";
import { ROW_TRAILING_GAP, ROW_TRAILING_INSET, rowTrailingSlot } from "../tree/trailing-layout";
import { sessionDetailLine, sessionRowFrame } from "../tree/session-layout";
import { chatText } from "../chat-strings";
import { sidebarText } from "../sidebar-strings";
import { extText } from "./ext-strings";
import { rowDisplayText } from "./row-display-strings";

interface Capsule {
  readonly busy?: number;
  readonly needs?: number;
  readonly total: number;
  readonly open: boolean;
}

interface PreviewRow {
  readonly key: string;
  readonly depth: number;
  readonly label: string;
  /** A provider logo, or a plain icon for running work and fold groups. */
  readonly provider?: string;
  readonly icon?: string;
  readonly active?: boolean;
  readonly hovered?: boolean;
  readonly muted?: boolean;
  readonly status?: Bucket;
  readonly capsule?: Capsule;
  readonly badge?: boolean;
  readonly levelPin?: boolean;
  readonly shortcut?: boolean;
  readonly chip?: string;
  readonly detail?: string;
  readonly sample?: boolean;
  readonly diff?: { readonly additions: number; readonly deletions: number };
}

export function LivePreview({ settings, p }: { settings: SidebarSettings; p: Palette }) {
  const { t } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const { t: tc } = useTranslation(chatText);
  const { t: td } = useTranslation(rowDisplayText);
  const projectSections = settings.grouping === "project";
  const g = computeGeometry(settings, projectSections);
  const shortcutGeometry = computeGeometry(settings, false);
  const folded = settings.defaultCollapseSubagents;

  // Bookmarked chats move into the top section while it is shown, and stay nested when hidden.
  const bookmarkedChat: PreviewRow = { key: "deep", depth: 2, label: t("previewDeep"), provider: "codex", shortcut: true, status: "running" };
  const project: PreviewRow[] = [
    {
      key: "parent",
      depth: 0,
      label: t("previewParent"),
      provider: "claude",
      status: "running",
      chip: t("previewProject"),
      sample: true,
      diff: { additions: 142, deletions: 38 },
      capsule: { busy: 1, total: settings.showRunningItems ? 3 : 2, open: true },
    },
    { key: "active", depth: 1, label: t("previewActive"), provider: "claude", active: true, badge: true, levelPin: true, status: "done" },
    ...(settings.showPinnedSection ? [] : [bookmarkedChat]),
    ...(settings.showRunningItems
      ? [{ key: "shell", depth: 2, label: "npm test", icon: "SquareTerminal", muted: true, detail: "2m" } satisfies PreviewRow]
      : []),
    { key: "hover", depth: 0, label: t("previewHover"), provider: "codex", hovered: true, status: "done" },
    {
      key: "folded",
      depth: 0,
      label: t("previewFolded"),
      provider: "claude",
      status: "needs_input",
      capsule: { needs: 1, total: 2, open: !folded },
    },
    ...(!folded
      ? [
          { key: "folded-a", depth: 1, label: t("previewWaiting"), provider: "claude", status: "needs_input" } satisfies PreviewRow,
          { key: "folded-b", depth: 1, label: t("previewFinished"), provider: "codex", status: "attention" } satisfies PreviewRow,
        ]
      : []),
    // Empty workspaces always fold here; quiet sessions too when the setting covers every project.
    { key: "inactive", depth: 0, label: ts("inactiveGroup", { n: settings.olderSessions === "all" ? 4 : 1 }), icon: "ChevronRight", muted: true },
  ];
  const general: PreviewRow[] = [
    { key: "chat", depth: 0, label: t("previewChat"), provider: "claude", status: "done" },
    ...(settings.olderSessions !== "off"
      ? [{ key: "chat-older", depth: 0, label: ts("inactiveGroup", { n: 6 }), icon: "ChevronRight", muted: true } satisfies PreviewRow]
      : []),
  ];

  const renderRows = (rows: PreviewRow[]) => rows.map((row) => <PreviewRowView key={row.key} row={row} settings={settings} g={g} p={p} />);
  const hostSections = settings.grouping === "host";
  // The same three sample trees: move each root with its descendants, not individual rows.
  const byStatus: { key: "needsInput" | "running" | "done"; rows: PreviewRow[] }[] = [
    { key: "needsInput", rows: project.filter((row) => row.key.startsWith("folded")) },
    { key: "running", rows: project.filter((row) => ["parent", "active", "deep", "shell"].includes(row.key)) },
    { key: "done", rows: [...project.filter((row) => row.key === "hover"), ...(settings.showGeneral ? general.slice(0, 1) : [])] },
  ];

  return (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: p.guide,
        backgroundColor: p.background,
        padding: 10,
      }}
    >
      <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600", marginBottom: 6 }}>{t("previewHeading")}</Text>
      <View testID="tree-sidebar-preview-sections" style={{ rowGap: g.sectionGap }}>
        {settings.showPinnedSection ? (
          <View style={{ paddingBottom: g.sectionHeaderGap, borderBottomWidth: 1, borderBottomColor: p.guide }}>
            <Text accessibilityRole="header" style={{ color: p.muted, fontSize: 12, fontWeight: "600", marginBottom: g.sectionHeaderGap, paddingHorizontal: 8 }}>{t("pinnedTag")}</Text>
            <PreviewRowView row={{ ...bookmarkedChat, depth: 0 }} settings={settings} g={shortcutGeometry} p={p} guides={false} />
          </View>
        ) : null}
        {projectSections ? (
          <>
            <View>
              <ProjectHeader label={t("previewProject")} host={t("previewHost")} pinned settings={settings} g={g} p={p} />
              {renderRows(project)}
            </View>
            {settings.showGeneral ? (
              <>
                <ProjectPinDivider color={p.guide} />
                <View>
                  <ProjectHeader label={tc("title")} host={t("previewHost")} settings={settings} g={g} p={p} />
                  {renderRows(general)}
                </View>
              </>
            ) : null}
          </>
        ) : hostSections ? (
          <View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingLeft: 8, paddingRight: 6, minHeight: Math.max(32, g.rowMinHeight), marginBottom: g.sectionHeaderGap }}>
              <Icon name="Server" size={15} color={p.muted} />
              <Text style={{ flex: 1, color: p.foreground, fontSize: Math.max(15, g.titleFontSize + 2), fontWeight: "700", letterSpacing: 0.2 }}>{t("previewHost")}</Text>
              <Icon name="Plus" size={15} color={p.muted} />
            </View>
            {renderRows(byStatus.flatMap((group) => group.rows))}
          </View>
        ) : byStatus.map(({ key, rows }) => (
          <View key={key}>
            <Text style={{ color: p.muted, fontSize: 12, fontWeight: "600", marginBottom: g.sectionHeaderGap, paddingHorizontal: 8 }}>{td(key)}</Text>
            {renderRows(rows)}
          </View>
        ))}
      </View>
    </View>
  );
}

function ProjectHeader({ label, host, pinned, settings, g, p }: { label: string; host: string; pinned?: boolean; settings: SidebarSettings; g: SidebarGeometry; p: Palette }) {
  const { locale } = useTranslation(rowDisplayText);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: ROW_TRAILING_GAP,
        paddingLeft: 8,
        paddingRight: ROW_TRAILING_INSET,
        height: g.projectHeaderHeight,
        marginBottom: g.sectionHeaderGap,
      }}
    >
      <Icon name="ChevronDown" size={14} color={p.muted} />
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.muted, fontSize: g.titleFontSize, fontWeight: "600" }}>
        {label}
      </Text>
      {pinned ? <Icon name="Pin" size={12} color={p.accent} /> : null}
      <HostBadge settings={settings} p={p} hostId="preview" host={host} />
      <View style={{ ...rowTrailingSlot(settings, locale), alignItems: "flex-end" }}>
        <Icon name="Plus" size={14} color={p.muted} />
      </View>
    </View>
  );
}

function PreviewRowView({
  row,
  settings,
  g,
  p,
  guides = true,
}: {
  row: PreviewRow;
  settings: SidebarSettings;
  g: SidebarGeometry;
  p: Palette;
  guides?: boolean;
}) {
  const sel = selectionColors(p, settings.selectionStyle);
  const active = row.active === true;
  const borderWidth = active && sel.borderColor !== "transparent" ? 1 : 0;
  const firstGuide = settings.grouping === "project" ? 0 : 1;
  const left = g.slotX(row.depth);
  const title = (
    <Text
      numberOfLines={1}
      style={{
        flex: 1,
        minWidth: 0,
        color: row.muted ? p.muted : p.foreground,
        fontSize: row.muted ? g.titleFontSize - 1 : g.titleFontSize,
        lineHeight: g.titleLine,
        fontWeight: active && settings.boldActiveTitle ? "600" : "400",
        opacity: active || row.hovered ? 1 : row.muted ? 1 : 0.85,
      }}
    >
      {row.label}
      {row.detail ? <Text style={{ fontSize: 11 }}> · {row.detail}</Text> : null}
    </Text>
  );
  const layout = row.provider === undefined ? "single" : settings.rowLayout;
  const iconBadge = row.badge && settings.worktreeBadgeMode === "icon" ? <WorktreeBadge mode="icon" p={p} /> : null;
  const fullBadge = row.badge && settings.worktreeBadgeMode === "full" ? <WorktreeBadge mode="full" p={p} /> : null;
  const facts = row.provider && layout !== "quiet" ? (
    <RowFacts
      settings={settings} p={p}
      fields={{ branch: row.badge ? "feat/ui" : row.sample ? "main" : null, project: row.chip ?? null, labels: row.sample ? ["frontend"] : [] }}
      worktree={fullBadge}
      details={row.sample ? { changeRequest: { number: 42, url: "", state: "open" }, checks: "passed", service: { name: "web", unhealthy: false } } : undefined}
    />
  ) : null;
  const trailing = row.provider ? (
    <WorkspaceTrailing settings={settings} p={p} diff={row.diff ?? null} activityAt={row.sample ? new Date(Date.now() - 5 * 60_000).toISOString() : null} />
  ) : null;
  const pins = (row.shortcut || row.levelPin) && <PinMark shortcut={!!row.shortcut} level={!!row.levelPin} ctx={{ p, g }} />;
  const archiveVisible = row.hovered && settings.hoverActions.includes("archive");
  const snug = row.provider !== undefined;
  const status = row.status && (!archiveVisible || row.status === "running" || row.status === "needs_input")
    ? <StatusMark bucket={row.status} p={p} snug={snug} /> : null;
  return (
    <View
      style={{
        ...sessionRowFrame(g, layout === "two-line", borderWidth),
        paddingLeft: left - borderWidth,
        paddingRight: ROW_TRAILING_INSET - borderWidth,
        marginBottom: g.rowGap,
        borderRadius: 7,
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 7,
        borderWidth,
        borderColor: sel.borderColor,
        backgroundColor: active ? sel.backgroundColor : row.hovered ? p.hover : "transparent",
      }}
    >
      {active && sel.barColor ? (
        <View style={{ position: "absolute", left: 2, top: 4, bottom: 4, width: 3, borderRadius: 2, backgroundColor: sel.barColor }} />
      ) : null}
      {guides
        ? Array.from({ length: row.depth + 1 - firstGuide }, (_, i) => {
            const column = i + firstGuide;
            return <View key={column} style={{ position: "absolute", left: g.connectorX(column) - borderWidth - 0.5, top: -2 - borderWidth, bottom: -2 - borderWidth, width: 1, backgroundColor: p.guide }} />;
          })
        : null}
      {row.provider ? (
        <ProviderMark provider={row.provider} p={p} />
      ) : (
        <View style={{ width: 16, alignItems: "center" }}>
          <Icon name={row.icon ?? "Dot"} size={13} color={p.muted} />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
        <View style={{ height: g.titleLine, flexDirection: "row", alignItems: "center", gap: ROW_TRAILING_GAP }}>
          {title}
          {pins}
          {layout !== "quiet" ? iconBadge : null}
          {layout === "single" ? facts : null}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {row.capsule ? <PreviewCapsule capsule={row.capsule} p={p} /> : null}
            {row.hovered ? <HoverButtons settings={settings} g={g} p={p}
              archiveWidth={row.status ? statusSlotWidth(row.status, snug) : undefined} shortcutInPlace={!!row.shortcut} /> : null}
            {status}
          </View>
          {row.provider && row.sample && layout !== "quiet" && showHostInRow(settings.rowDisplay, settings.grouping)
            ? <HostBadge settings={settings} p={p} hostId="preview" host="LAPTOP" /> : null}
          {trailing}
        </View>
        {layout === "two-line" ? <View style={sessionDetailLine}>{facts}</View> : null}
      </View>
    </View>
  );
}

function WorktreeBadge({ mode, p }: { mode: SidebarSettings["worktreeBadgeMode"]; p: Palette }): ReactNode {
  if (mode === "hidden") return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Icon name="FolderGit2" size={12} color={p.worktrees[0]} />
      {mode === "full" ? <Text style={{ color: p.worktrees[0], fontSize: 11 }}>feat/ui</Text> : null}
    </View>
  );
}

function HoverButtons({ settings, g, p, archiveWidth, shortcutInPlace = false }: {
  settings: SidebarSettings; g: SidebarGeometry; p: Palette; archiveWidth?: number; shortcutInPlace?: boolean;
}) {
  const ids = HOVER_ACTIONS.filter((id) => settings.hoverActions.includes(id) && !(id === "shortcut" && shortcutInPlace));
  return (
    <>
      {ids.map((id) => (
        <View key={id} style={{ width: id === "archive" && archiveWidth !== undefined ? archiveWidth : hoverButtonWidth(HOVER_ICON[id]),
          flexShrink: 0, overflow: "visible", height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
          <View style={{ width: 13, height: 13, flexShrink: 0 }}><Icon name={HOVER_ICON[id]} size={13} color={p.muted} /></View>
        </View>
      ))}
    </>
  );
}

/** The tree's capsule (see `RowCapsule`), without its press. */
function PreviewCapsule({ capsule, p }: { capsule: Capsule; p: Palette }) {
  const needs = capsule.needs ?? 0;
  const busy = capsule.busy ?? 0;
  const tone = !capsule.open && needs > 0;
  const muted = tone ? p.warning : p.muted;
  const lead = needs > 0 ? { n: needs, color: p.warning } : busy > 0 ? { n: busy, color: p.running } : null;
  const num = { fontSize: 11, lineHeight: 14, fontVariant: ["tabular-nums" as const] };
  return (
    <View
      style={{
        height: 20,
        paddingLeft: 7,
        paddingRight: 5,
        borderRadius: 10,
        backgroundColor: tone ? p.warningTint : p.hover,
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
      }}
    >
      {lead ? (
        <>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: lead.color }} />
          <Text style={{ ...num, color: lead.color, fontWeight: "600" }}>{lead.n}</Text>
          <Text style={{ ...num, color: p.muted, opacity: 0.55 }}>/</Text>
        </>
      ) : null}
      <Text style={{ ...num, color: lead ? p.muted : muted, fontWeight: lead ? "500" : "600" }}>{capsule.total}</Text>
      <Icon name={capsule.open ? "ChevronDown" : "ChevronRight"} size={11} color={muted} />
    </View>
  );
}
