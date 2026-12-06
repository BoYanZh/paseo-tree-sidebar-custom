import assert from "node:assert/strict";
import { test } from "node:test";
import { extText } from "../client/sidebar/ext-strings.ts";
import * as sidebarSettings from "../shared/sidebar-settings.ts";
import * as sidebarSelection from "../shared/sidebar-selection.ts";
import { findAll, loadClient, typeName } from "./helpers/client-sandbox.ts";

const row = loadClient("client/tree/row.tsx", [], { modules: { "../../shared/sidebar-settings": sidebarSettings } });
const { chatPinActions } = loadClient("client/tree/session-rows.tsx", ["chatPinActions"], { modules: { "./row": row } });
const named = (tree: unknown, name: string) => findAll(tree, (el) => typeName(el) === name);
const labels = extText.resources.en;

test("chat hover never offers level pin or manual rename, even with legacy preferences or an active pin", () => {
  for (const level of [false, true]) for (const shortcut of [false, true]) {
    const pressed: string[] = [];
    const ctx = {
      g: { titleLine: 20 }, p: { accent: "accent", muted: "muted" },
      isLevelPinned: () => level, toggleLevelPin: (key: string) => pressed.push(key),
      settings: { hoverActions: ["shortcut", "level-pin", "rename"] }, guard: (fn: unknown) => fn,
    };
    const pins = chatPinActions("chat", shortcut, () => pressed.push("bookmark"), ctx, (k: keyof typeof labels) => labels[k]);
    const items = [...pins, { id: "rename", label: "Rename", icon: "Pencil", onPress: () => pressed.push("rename") }];
    const buttons = named(row.HoverActions({ items, ctx }), "HoverButton");
    assert.deepEqual(Array.from(pins, (item: { icon: string }) => item.icon), [level ? "PinOff" : "Pin", shortcut ? "BookmarkMinus" : "Bookmark"]);
    assert.deepEqual(buttons.map(({ props }) => props.hoverIcon ?? props.icon), [shortcut ? "BookmarkMinus" : "Bookmark"]);
    pins[0].onPress(); // Pin/unpin remains available in the menu.
    buttons[0].props.onPress();
    assert.deepEqual(pressed, ["chat", "bookmark"]);
    const activeMarks = [...(level ? ["Pin"] : []), ...(shortcut ? ["Bookmark"] : [])];
    assert.deepEqual(named(row.PinMark({ shortcut, level, ctx }), "Icon").map(({ props }) => props.name), activeMarks);
    const disabledHover = row.HoverActions({ items, ctx: { ...ctx, settings: { hoverActions: [] } } });
    assert.deepEqual(named(disabledHover, "HoverButton").map(({ props }) => props.icon), shortcut ? ["Bookmark"] : []);
  }
});

test("batch menu and toolbar name shortcuts, not pins, in both languages", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    const strings = extText.resources[locale];
    const { useBatchController, BatchActionBar } = loadClient("client/sidebar/batch-actions.tsx", [], { modules: {
      "../../shared/sidebar-selection": sidebarSelection,
      "@getpaseo/plugin/client": { usePaseo: () => ({}), useTranslation: () => ({
        t: (k: keyof typeof labels, { n = 0 } = {}) => {
          const text = strings[k];
          assert.ok(typeof text === "string", `Missing ${locale} translation for ${k}`);
          return text.replace("{{n}}", String(n));
        },
      }) },
      "@getpaseo/plugin/client/ui": { useToast: () => ({}) },
      "../retitle": { useRetitleAvailable: () => () => false },
    } });
    for (const pinned of [false, true]) {
      const controller = useBatchController({ selectedItems: [{ agentRef: { key: "chat" }, workspaceRef: null, pinned }], clearSelection() {}, setTopPinned() {} });
      const menu = controller.buildBatchMenuItems().find((item: { id: string }) => item.id === "batch-shortcut");
      const bar = BatchActionBar({ count: 1, totalVisible: 1, controller, p: {} });
      const button = named(bar, "BarActionButton").find(({ props }) => props.onPress === menu.onPress);
      const icon = pinned ? "BookmarkMinus" : "Bookmark";
      assert.equal(menu.icon, icon);
      assert.equal(button?.props.icon, icon);
      const label = locale === "en" ? pinned ? "Remove from shortcuts" : "Add to shortcuts" : pinned ? "从快捷入口移除" : "添加到快捷入口";
      assert.equal(button.props.label, label);
      assert.ok(menu.label.includes(label) && menu.label.includes("1"));
    }
  }
});

test("settings preview shows a flat shortcut and keeps the original nested chat when shortcuts are hidden", () => {
  const { LivePreview } = loadClient("client/sidebar/live-preview.tsx", [], { modules: {
    "../../shared/sidebar-settings": sidebarSettings,
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
  } });
  for (const grouping of sidebarSettings.SIDEBAR_GROUPINGS) for (const showPinnedSection of [false, true]) {
    const settings = sidebarSettings.sidebarSettingsSchema.parse({ grouping, showPinnedSection, pinnedLeaveProject: true });
    assert.ok(!("pinnedLeaveProject" in settings));
    const tree = LivePreview({ p: {}, settings });
    const rows = named(tree, "PreviewRowView").filter(({ props }) => props.row.shortcut);
    assert.deepEqual(rows.map(({ props }) => props.row.depth), showPinnedSection ? [0, 2] : [2]);
    assert.equal(new Set(rows.map(({ props }) => props.row.label)).size, 1);
    assert.ok(rows.every(({ props }) => !props.row.capsule));
  }
});
