import { Fragment, useRef, useState } from "react";
import { Modal as Overlay, Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { CHECK_MODES, ROW_FIELDS, showHostInRow } from "../../shared/row-display";
import { SIDEBAR_GROUPINGS, type SidebarSettings } from "../../shared/sidebar-settings";
import type { Palette } from "../look";
import { extText } from "./ext-strings";
import { rowDisplayText } from "./row-display-strings";

type Page = "preferences" | "grouping" | "show" | "checks" | "worktree" | "layout";
type Anchor = { x: number; y: number; width: number; height: number };
const GROUPING_ICONS = { status: "CircleDashed", project: "Folder", host: "Server" } as const;
const EDGE = 8;
const MAX_MENU_HEIGHT = 380;

// In the same viewport coordinate space as measureInWindow. Keep the right edge lined up
// with the trigger; a near-bottom trigger can open above, with its options still scrollable.
function menuPosition(anchor: Anchor, viewportWidth: number, viewportHeight: number) {
  const width = Math.min(232, viewportWidth - EDGE * 2);
  const below = anchor.y + anchor.height + 4;
  const roomBelow = viewportHeight - below - EDGE;
  const roomAbove = anchor.y - 4 - EDGE;
  return {
    width,
    left: Math.max(EDGE, Math.min(anchor.x + anchor.width - width, viewportWidth - width - EDGE)),
    ...(roomBelow >= MAX_MENU_HEIGHT || roomBelow >= roomAbove
      ? { top: below, maxHeight: Math.min(roomBelow, MAX_MENU_HEIGHT) }
      : { bottom: viewportHeight - anchor.y + 4, maxHeight: Math.min(roomAbove, MAX_MENU_HEIGHT) }),
  };
}

export function WorkspaceDisplayMenu({ settings, compact, disabled, patch, p }: {
  settings: SidebarSettings;
  compact: boolean;
  disabled: boolean;
  patch<K extends keyof SidebarSettings>(key: K, value: SidebarSettings[K]): Promise<boolean>;
  p: Palette;
}) {
  const { t } = useTranslation(rowDisplayText);
  const { t: te } = useTranslation(extText);
  const [page, setPage] = useState<Page | null>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const trigger = useRef<View>(null);
  const { width, height } = useWindowDimensions();
  const anchored = Platform.OS === "web" && !compact;
  const display = settings.rowDisplay;
  const close = () => { setPage(null); setAnchor(null); };
  const open = () => {
    if (page) { close(); return; }
    if (!anchored) { setPage("preferences"); return; }
    trigger.current?.measureInWindow((x, y, width, height) => {
      if (width <= 0 || height <= 0) return;
      setAnchor({ x, y, width, height });
      setPage("preferences");
    });
  };

  const menuRow = ({ label, accessibilityLabel, icon, checked, radio, next, value, onPress, saving = disabled }: {
    label: string;
    accessibilityLabel?: string;
    icon?: string;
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
        flexDirection: "row", alignItems: "center", gap: 8, minHeight: anchored ? 30 : 44,
        paddingHorizontal: 8, paddingVertical: 5, borderRadius: 5, opacity: saving ? 0.6 : 1,
        backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
      })}
    >
      {icon ? <Icon name={icon} size={14} color={p.muted} /> : null}
      <Text style={{ flex: 1, color: p.foreground, fontSize: 13 }}>{label}</Text>
      {value ? <Text style={{ color: p.muted, fontSize: 12 }}>{value}</Text> : null}
      {checked ? <Icon name="Check" size={14} color={p.foreground} /> : null}
      {next ? <Icon name="ChevronRight" size={14} color={p.muted} /> : null}
    </Pressable>
  );
  const divider = <View style={{ height: 1, backgroundColor: p.guide, marginVertical: 4, marginHorizontal: 4 }} />;
  const back = page === "grouping" || page === "show" ? "preferences" : "show";
  const rows = page === "preferences" ? (
    <>
      {menuRow({ label: t("grouping"), value: t(settings.grouping), next: "grouping", saving: false })}
      {menuRow({ label: t("show"), next: "show", saving: false })}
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
          <Icon name="Settings2" size={14} color={p.muted} />
        </Pressable>
      </View>
      {page && (anchored ? anchor && (
        <Overlay transparent visible animationType="none" onRequestClose={close}>
          <View style={{ flex: 1 }}>
            <Pressable accessibilityRole="button" accessibilityLabel={t("closeMenu")} onPress={close} style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }} />
            <ScrollView
              key={page}
              keyboardShouldPersistTaps="handled"
              style={{
                position: "absolute", ...menuPosition(anchor, width, height),
                borderWidth: 1, borderColor: p.guide, borderRadius: 8, backgroundColor: p.background,
                boxShadow: "0 6px 18px rgba(0, 0, 0, 0.24)",
              }}
              contentContainerStyle={{ padding: 4 }}
            >
              {content}
            </ScrollView>
          </View>
        </Overlay>
      ) : (
        <Modal open title={t(page)} onOpenChange={(next) => { if (!next) close(); }}>
          <Modal.Content contentContainerStyle={{ padding: 8, gap: 0 }}>{content}</Modal.Content>
        </Modal>
      ))}
    </View>
  );
}
