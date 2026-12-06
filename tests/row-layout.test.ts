import assert from "node:assert/strict";
import { test } from "node:test";
import * as rowDisplay from "../shared/row-display.ts";
import * as hostAppearance from "../shared/host-appearance.ts";
import * as sidebarSettings from "../shared/sidebar-settings.ts";
import * as sidebarLogic from "../shared/sidebar-logic.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";

const { computeGeometry, DEFAULT_SIDEBAR_SETTINGS, sidebarSettingsSchema } = sidebarSettings;
const p = { muted: "m", foreground: "f", accent: "a", success: "s", danger: "d", hover: "h", guide: "g", worktrees: ["w"] };
const translations = { useTranslation: () => ({ t: (key: string, args?: { host?: string }) => args?.host ? `${key}: ${args.host}` : key, locale: "en" }) };
const modules = {
  "../../shared/row-display": rowDisplay,
  "../../shared/host-appearance": hostAppearance,
  "../../shared/sidebar-settings": sidebarSettings,
  "../../shared/sidebar-logic": sidebarLogic,
  "@getpaseo/plugin/client": { ...translations, useHosts: () => [{ serverId: "mac", label: "Mac" }, { serverId: "devbox", label: "Devbox" }] },
  "@getpaseo/plugin/client/ui": { Icon: "Icon", useToast: () => ({ error() {} }) },
};

const { PreviewRowView } = loadClient("client/sidebar/live-preview.tsx", ["PreviewRowView"], {
  modules: {
    ...modules,
    "../tree/row": { HOVER_ICON: {} },
    "../tree/row-details": { RowFacts: "RowFacts", WorkspaceTrailing: "WorkspaceTrailing" },
    "../look": { selectionColors: () => ({ backgroundColor: "bg", borderColor: "transparent", barColor: null }) },
    "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark" },
  },
});

function preview(layout: sidebarSettings.RowLayout, row: Record<string, unknown> = {}) {
  const settings = { ...DEFAULT_SIDEBAR_SETTINGS, rowLayout: layout };
  return PreviewRowView({ row: { key: "r", depth: 0, label: "Title", provider: "claude", status: "done", chip: "api", ...row }, settings, g: computeGeometry(settings), p });
}

const named = (tree: unknown, name: string) => findAll(tree, (el) => typeName(el) === name);

test("new and legacy default layouts show details; new explicit Minimal stays Minimal", () => {
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.rowLayout, "two-line");
  assert.equal(sidebarSettingsSchema.parse({ rowLayout: "quiet" }).rowLayout, "two-line");
  assert.equal(sidebarSettingsSchema.parse({ rowLayout: "single" }).rowLayout, "single");
  assert.equal(sidebarSettingsSchema.parse({ rowLayout: "quiet", rowDisplay: { branch: false } }).rowLayout, "quiet");
  const minimal = preview("quiet", { sample: true });
  assert.equal(named(minimal, "RowFacts").length, 0);
  assert.equal(named(minimal, "WorkspaceTrailing").length, 0);
  assert.equal(textOf(minimal), "Title");
});

test("two-line preview uses the same row facts as the tree, beneath the title", () => {
  const below = named(preview("two-line", { badge: true, sample: true }), "RowFacts")[0];
  assert.equal(below.props.fields.project, "api");
  assert.equal(below.props.fields.branch, "feat/ui");
  assert.equal(below.props.details.changeRequest.number, 42);
  assert.ok(below.props.worktree);
  const titleLine = findAll(preview("single"), (el) => Array.isArray(el.props.children) && el.props.children.some((c: { type?: string } | undefined) => c?.type === "RowFacts"));
  assert.ok(titleLine.some((el) => textOf(el).includes("Title")));
  assert.equal(named(preview("two-line", { provider: undefined }), "RowFacts").length, 0);
});

const { CrossHostBadge, RowFacts, WorkspaceTrailing } = loadClient("client/tree/row-details.tsx", [], { modules });

test("cross-host badge names the execution host or the delegating host according to the grouping", () => {
  const props = {
    settings: { ...DEFAULT_SIDEBAR_SETTINGS, rowLayout: "quiet" }, p,
    hostId: "mac", parentHostId: "devbox",
  };
  for (const grouping of ["status", "project"]) {
    const badge = CrossHostBadge({ ...props, settings: { ...props.settings, grouping } });
    assert.equal(named(badge, "Fact")[0].props.label, "Mac");
  }
  const host = CrossHostBadge({ ...props, settings: { ...props.settings, grouping: "host" } });
  assert.equal(named(host, "Fact")[0].props.label, "delegatedBy: Devbox");
  assert.equal(CrossHostBadge({ ...props, parentHostId: "mac" }), null);
  assert.equal(CrossHostBadge({ ...props, parentHostId: null }), null);
});
const sample = {
  p,
  fields: { hostId: "h", project: "api", branch: "feat/ui", labels: ["frontend"] },
  host: "LAPTOP",
  details: { activityAt: null, changeRequest: { number: 42, url: "https://example.org/pull/42", state: "open" }, checks: "failed", service: { name: "web", unhealthy: true } },
};

test("row facts are independently selectable, and checks support icon-only", () => {
  const settings = { ...DEFAULT_SIDEBAR_SETTINGS, rowDisplay: { ...rowDisplay.DEFAULT_ROW_DISPLAY, branch: false, host: false, checks: "icon" } };
  const facts = named(RowFacts({ settings, ...sample }), "Fact");
  assert.deepEqual(facts.map((el) => el.props.label), ["api", "#42", "failed", "web", "frontend"]);
  assert.equal(facts.find((el) => el.props.label === "failed")?.props.iconOnly, true);
  assert.equal(facts.find((el) => el.props.label === "web")?.props.color, p.danger);
  const badge = { type: "badge", props: {} };
  const withBadge = RowFacts({ ...sample, settings: DEFAULT_SIDEBAR_SETTINGS, worktree: badge });
  assert.equal(named(withBadge, "badge").length, 1);
  assert.equal(named(withBadge, "Fact").some((el) => el.props.label === "feat/ui"), false);
});

test("Host grouping suppresses the default host fact but honors an explicit row choice", () => {
  const labels = (settings: sidebarSettings.SidebarSettings) => named(RowFacts({ settings, ...sample }), "Fact").map((el) => el.props.label);
  const host = { ...DEFAULT_SIDEBAR_SETTINGS, grouping: "host" as const };
  assert.ok(labels(DEFAULT_SIDEBAR_SETTINGS).includes("LAPTOP"));
  assert.ok(!labels(host).includes("LAPTOP"));
  assert.ok(labels({ ...host, rowDisplay: { ...host.rowDisplay, host: true } }).includes("LAPTOP"));
});

test("the trailing slot displays diff stats or activity, not both", () => {
  const props = { p, activityAt: "2026-12-05T12:00:00Z", diff: { additions: 575358, deletions: 1 } };
  const diff = WorkspaceTrailing({ ...props, settings: { ...DEFAULT_SIDEBAR_SETTINGS, rowDisplay: { ...rowDisplay.DEFAULT_ROW_DISPLAY, trailing: "diff" } } });
  assert.equal(textOf(diff), "+575k −1");
  assert.equal(typeName(WorkspaceTrailing({ ...props, settings: DEFAULT_SIDEBAR_SETTINGS })), "Activity");
});

test("desktop display menu anchors to the sliders and keeps controls on separate pages", () => {
  const runtime = createReact();
  const { WorkspaceDisplayMenu } = loadClient("client/sidebar/row-display-menu.tsx", [], {
    react: runtime.react,
    modules: {
      ...modules,
      "react-native": { Modal: "Overlay", Platform: { OS: "web" }, Pressable: "Pressable", ScrollView: "ScrollView", Text: "Text", View: "View", useWindowDimensions: () => ({ width: 900, height: 720 }) },
      "@getpaseo/plugin/client/ui": { Icon: "Icon", Modal: Object.assign(() => null, { Content: "ModalContent" }) },
    },
  });
  const saves: { key: string; value: unknown }[] = [];
  const props = { settings: DEFAULT_SIDEBAR_SETTINGS, compact: false, disabled: false, p, patch: (key: string, value: unknown) => { saves.push({ key, value }); return Promise.resolve(true); } };
  const displayed = runtime.mount(WorkspaceDisplayMenu, props);
  const item = (label: string) => named(displayed.tree(), "Pressable").find((el) => el.props.accessibilityLabel === label);
  const press = (label: string) => {
    const control = item(label);
    assert.ok(control, label);
    control.props.onPress();
  };
  const anchor = findAll(displayed.tree(), (el) => el.props.testID === "tree-sidebar-display-anchor")[0];
  anchor.props.ref.current = { measureInWindow: (callback: Function) => callback(248, 64, 26, 26) };
  assert.equal(textOf(displayed.tree()), "workspaces");
  press("preferences");
  assert.equal(named(displayed.tree(), "ModalContent").length, 0);
  const panel = named(displayed.tree(), "ScrollView")[0];
  assert.equal(panel.props.style.left + panel.props.style.width, 274);
  assert.equal(panel.props.style.top, 94);
  assert.equal(item("branch"), undefined);
  press("grouping: status");
  assert.equal(item("status")?.props.accessibilityState.checked, true);
  press("host");
  displayed.update({ ...props, settings: { ...props.settings, grouping: "host" } });
  press("backTo");
  assert.ok(item("grouping: host"));
  press("show");
  assert.equal(item("host")?.props.accessibilityState.checked, false);
  press("host");
  press("checks");
  press("icon");
  press("backTo");
  press("diff");
  assert.deepEqual(plain(saves.map(({ key, value }) => [key, value])), [
    ["grouping", "host"],
    ["rowDisplay", { ...rowDisplay.DEFAULT_ROW_DISPLAY, host: true }],
    ["rowDisplay", { ...rowDisplay.DEFAULT_ROW_DISPLAY, checks: "icon" }],
    ["rowDisplay", { ...rowDisplay.DEFAULT_ROW_DISPLAY, trailing: "diff" }],
  ]);
  press("closeMenu");
  assert.equal(named(displayed.tree(), "Overlay").length, 0);

  displayed.update({ ...props, compact: true });
  press("preferences");
  assert.equal(named(displayed.tree(), "Overlay").length, 0);
  assert.equal(named(displayed.tree(), "ModalContent").length, 1);
  press("show");
  assert.ok(item("branch"));
});
