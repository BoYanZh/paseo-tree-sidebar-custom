import { Fragment, useRef, useState } from "react";
import { Modal as Overlay, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useTranslation, type PluginHostSummary } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { CHECK_MODES, ROW_FIELDS, showHostInRow } from "../../shared/row-display";
import { SIDEBAR_GROUPINGS, type SidebarSettings } from "../../shared/sidebar-settings";
import { HOST_ICON_LUCIDE, hostColorForeground, resolveHostAppearance } from "../../shared/host-appearance";
import { toggleHostFilter } from "../../shared/host-filter";
import type { Palette } from "../look";
import { extText } from "./ext-strings";
import { rowDisplayText } from "./row-display-strings";

type Page = "preferences" | "grouping" | "hostFilter" | "show" | "checks" | "worktree" | "layout";
type Anchor = { x: number; y: number; width: number; height: number };
const GROUPING_ICONS = { status: "CircleDashed", project: "Folder", host: "Server" } as const;
const EDGE = 8;

// Use the measured natural height to move the whole panel up when needed, not to crop it.
function menuPosition(anchor: Anchor, viewportWidth: number, viewportHeight: number, panelHeight: number) {
  const width = Math.max(0, Math.min(232, viewportWidth - EDGE * 2));
  const below = anchor.y + anchor.height + 4;
  const above = anchor.y - 4 - panelHeight;
  const top = below + panelHeight <= viewportHeight - EDGE ? below : above >= EDGE ? above : viewportHeight - EDGE - panelHeight;
  return {
    width,
    left: Math.max(EDGE, Math.min(anchor.x + anchor.width - width, viewportWidth - width - EDGE)),
    top: Math.max(EDGE, top),
  };
}

export function WorkspaceDisplayMenu({ settings, hosts, hostFilter, compact, disabled, patch, p }: {
  settings: SidebarSettings;
  hosts: readonly PluginHostSummary[];
  hostFilter: ReadonlySet<string>;
  compact: boolean;
  disabled: boolean;
  patch<K extends keyof SidebarSettings>(key: K, value: SidebarSettings[K]): Promise<boolean>;
  p: Palette;
}) {
  const { t } = useTranslation(rowDisplayText);
  const { t: te } = useTranslation(extText);
  const [page, setPage] = useState<Page | null>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [panelHeight, setPanelHeight] = useState(0);
  const trigger = useRef<View>(null);
  const { width, height } = useWindowDimensions();
  const display = settings.rowDisplay;
  const supportsHostFilter = hosts.length > 1;
  const filtering = hostFilter.size > 0;
  const close = () => { setPage(null); setAnchor(null); setPanelHeight(0); };
  const open = () => {
    if (page) { close(); return; }
    trigger.current?.measureInWindow((x, y, width, height) => {
      if (width <= 0 || height <= 0) return;
      setAnchor({ x, y, width, height });
      setPage("preferences");
    });
  };

  const menuRow = ({ label, accessibilityLabel, icon, iconColor = p.muted, checked, radio, next, value, onPress, saving = disabled }: {
    label: string;
    accessibilityLabel?: string;
    icon?: string;
    iconColor?: string;
    checked?: boolean;
    radio?: boolean;
    next?: Page;
    value?: string;
    onPress?(): void;
    saving?: boolean;
  }) => (
    <Pressable
      accessibilityRole={checked === undefined ? "button" : radio ? "radio" : "checkbox"}
      accessibilityLabel={accessibilityLabel ?? (value ? `${label}: ${value}` : label)}
      accessibilityState={{ checked, disabled: saving }}
      disabled={saving}
      onPress={next ? () => setPage(next) : onPress}
      style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
        flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 30,
        paddingHorizontal: 8, paddingVertical: 5, borderRadius: 5, opacity: saving ? 0.6 : 1,
        backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
      })}
    >
      {icon ? <Icon name={icon} size={14} color={iconColor} /> : null}
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, fontSize: 13 }}>{label}</Text>
      {value ? <Text style={{ color: p.muted, fontSize: 12 }}>{value}</Text> : null}
      {checked ? <Icon name="Check" size={14} color={p.foreground} /> : null}
      {next ? <Icon name="ChevronRight" size={14} color={p.muted} /> : null}
    </Pressable>
  );
  const divider = <View style={{ height: 1, backgroundColor: p.guide, marginVertical: 4, marginHorizontal: 4 }} />;
  const back = page === "grouping" || page === "show" || page === "hostFilter" ? "preferences" : "show";
  const rows = page === "preferences" ? (
    <>
      {menuRow({ label: t("grouping"), value: t(settings.grouping), next: "grouping", saving: false })}
      {menuRow({ label: t("show"), next: "show", saving: false })}
      {supportsHostFilter || filtering ? <>
        {divider}
        {menuRow({ label: t("hostFilter"), icon: "Filter", value: filtering ? t("selectedHosts", { n: hostFilter.size }) : undefined, next: "hostFilter", saving: false })}
      </> : null}
    </>
  ) : page === "hostFilter" ? (
    <>
      {menuRow({ label: t("allHosts"), icon: "Globe", checked: !filtering, onPress: () => { void patch("hostFilters", []); } })}
      {hosts.map((host) => {
        const { serverId, label } = host;
        const appearance = resolveHostAppearance(settings.hostAppearance, serverId);
        return <Fragment key={serverId}>{menuRow({
          label: label?.trim() || serverId,
          icon: HOST_ICON_LUCIDE[appearance.icon],
          iconColor: hostColorForeground(appearance.color, p.dark ? "dark" : "light") ?? p.muted,
          checked: hostFilter.has(serverId),
          onPress: () => { void patch("hostFilters", toggleHostFilter(hostFilter, serverId)); },
        })}</Fragment>;
      })}
    </>
  ) : page === "grouping" ? SIDEBAR_GROUPINGS.map((mode) => (
    <Fragment key={mode}>{menuRow({
      label: t(mode), icon: GROUPING_ICONS[mode], checked: settings.grouping === mode, radio: true,
      onPress: () => { if (settings.grouping !== mode) void patch("grouping", mode); },
    })}</Fragment>
  )) : page === "show" ? (
    <>
      {ROW_FIELDS.map(([key, icon]) => {
        const checked = key === "host" ? showHostInRow(display, settings.grouping) : display[key];
        return <Fragment key={key}>{menuRow({ label: t(key), icon, checked, onPress: () => { void patch("rowDisplay", { ...display, [key]: !checked }); } })}</Fragment>;
      })}
      {menuRow({ label: t("checks"), icon: "CircleCheck", next: "checks", saving: false })}
      {menuRow({ label: t("worktree"), icon: "FolderGit2", next: "worktree", saving: false })}
      {divider}
      {([["diff", "FileDiff"], ["activity", "Clock"]] as const).map(([key, icon]) => (
        <Fragment key={key}>{menuRow({
          label: t(key), icon, checked: display.trailing === key,
          onPress: () => { void patch("rowDisplay", { ...display, trailing: display.trailing === key ? "none" : key }); },
        })}</Fragment>
      ))}
      {divider}
      {menuRow({ label: t("layout"), icon: "Rows2", next: "layout", saving: false })}
    </>
  ) : page === "checks" ? CHECK_MODES.map((mode) => (
    <Fragment key={mode}>{menuRow({ label: t(mode), checked: display.checks === mode, radio: true, onPress: () => { void patch("rowDisplay", { ...display, checks: mode }); } })}</Fragment>
  )) : page === "worktree" ? (["full", "icon", "hidden"] as const).map((mode) => (
    <Fragment key={mode}>{menuRow({ label: t(mode), checked: settings.worktreeBadgeMode === mode, radio: true, onPress: () => { void patch("worktreeBadgeMode", mode); } })}</Fragment>
  )) : page === "layout" ? ([["two-line", "rowLayoutTwoLine"], ["single", "rowLayoutSingle"], ["quiet", "rowLayoutQuiet"]] as const).map(([mode, label]) => (
    <Fragment key={mode}>{menuRow({ label: te(label), checked: settings.rowLayout === mode, radio: true, onPress: () => { void patch("rowLayout", mode); } })}</Fragment>
  )) : null;
  const content = page && page !== "preferences" ? (
    <>
      {menuRow({ label: t(page), accessibilityLabel: t("backTo", { page: t(back) }), icon: "ChevronLeft", onPress: () => setPage(back), saving: false })}
      {divider}
      {rows}
    </>
  ) : rows;

  return (
    <View style={{ paddingLeft: 8, paddingRight: 2, flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 30 }}>
      <Text accessibilityRole="header" style={{ color: p.muted, fontSize: 12, fontWeight: "600" }}>{t("workspaces")}</Text>
      <View ref={trigger} collapsable={false} testID="tree-sidebar-display-anchor">
        <Pressable
          testID="tree-sidebar-row-display"
          accessibilityRole="button"
          accessibilityLabel={t("preferences")}
          accessibilityState={{ expanded: page !== null }}
          onPress={open}
          hitSlop={4}
          style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
            width: 26, height: 26, alignItems: "center", justifyContent: "center", borderRadius: 5,
            backgroundColor: pressed ? p.pressed : hovered || page ? p.hover : "transparent",
          })}
        >
          <Icon name="Settings2" size={14} color={filtering ? p.accent : p.muted} />
        </Pressable>
      </View>
      {page && anchor ? (
        <Overlay transparent visible animationType="none" onRequestClose={close}>
          <View style={{ flex: 1 }}>
            <Pressable accessibilityRole="button" accessibilityLabel={t("closeMenu")} onPress={close} style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }} />
            <View
              testID="tree-sidebar-display-panel"
              onLayout={(event) => setPanelHeight(event.nativeEvent.layout.height)}
              style={{
                position: "absolute", ...menuPosition(anchor, width, height, panelHeight), padding: 4,
                borderWidth: 1, borderColor: p.guide, borderRadius: 8, backgroundColor: p.background,
                boxShadow: "0 6px 18px rgba(0, 0, 0, 0.24)",
              }}
            >
              {content}
            </View>
          </View>
        </Overlay>
      ) : null}
    </View>
  );
}
