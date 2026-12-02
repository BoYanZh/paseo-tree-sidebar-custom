import assert from "node:assert/strict";
import { test } from "node:test";
import * as sidebarSettings from "../shared/sidebar-settings.ts";
import * as sidebarLogic from "../shared/sidebar-logic.ts";
import { shortCount } from "../shared/sidebar-logic.ts";
import { computeGeometry, DEFAULT_SIDEBAR_SETTINGS, type SidebarSettings } from "../shared/sidebar-settings.ts";
import { findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const { PreviewRowView } = loadClient<Any>("client/sidebar/live-preview.tsx", ["PreviewRowView"], {
  modules: {
    "../../shared/sidebar-settings": sidebarSettings,
    "../../shared/sidebar-logic": sidebarLogic,
    "../tree/row": { HOVER_ICON: {}, SUB_LINE: 16, SubLine: "SubLine" },
    "../look": { selectionColors: () => ({ backgroundColor: "bg", borderColor: "transparent", barColor: null }) },
    "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark" },
    "@getpaseo/plugin/client/ui": { Icon: "Icon" },
  },
});

const p = { muted: "m", foreground: "f", accent: "a", success: "s", danger: "d", hover: "h", guide: "g", worktrees: ["w"] };

function render(settings: Partial<SidebarSettings>, row: Record<string, unknown>) {
  const full = { ...DEFAULT_SIDEBAR_SETTINGS, ...settings };
  const tree = PreviewRowView({ row: { key: "r", depth: 0, label: "Title", provider: "claude", status: "done", ...row }, settings: full, g: computeGeometry(full), p });
  return { tree, sub: findAll(tree, (el) => typeName(el) === "SubLine") };
}

test("row layout: minimal is the default and leaves details for the hover card", () => {
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.rowLayout, "quiet");
  const { tree, sub } = render({}, { chip: "api", badge: true, diff: { additions: 3, deletions: 1 } });
  assert.equal(sub.length, 0);
  assert.equal(textOf(tree), "Title");
});

test("row layout: single keeps details on the title line, exact", () => {
  const { sub, tree } = render({ rowLayout: "single" }, { chip: "api", diff: { additions: 1234, deletions: 1 } });
  assert.equal(sub.length, 0);
  assert.match(textOf(tree), /Titleapi\+1234 -1/);
});

test("row layout: two lines draws a quiet second line only for rows with details", () => {
  assert.equal(render({ rowLayout: "two-line" }, {}).sub.length, 0);
  // A hidden badge leaves nothing to show below the title; an icon-only one stays beside it.
  assert.equal(render({ rowLayout: "two-line", worktreeBadgeMode: "hidden" }, { badge: true }).sub.length, 0);
  assert.equal(render({ rowLayout: "two-line", worktreeBadgeMode: "icon" }, { badge: true }).sub.length, 0);
  assert.equal(render({ rowLayout: "two-line", worktreeBadgeMode: "full" }, { badge: true }).sub.length, 1);

  const { sub } = render({ rowLayout: "two-line" }, { chip: "api", diff: { additions: 575358, deletions: 1 } });
  assert.equal(sub.length, 1);
  assert.equal(textOf(sub[0].props.left), "api");
  assert.equal(textOf(sub[0].props.right), "+575k -1");
});

test("row layout: running work and fold groups stay on one line in every layout", () => {
  for (const rowLayout of ["quiet", "two-line"] as const) {
    const { sub, tree } = render({ rowLayout }, { provider: undefined, icon: "SquareTerminal", chip: "x", diff: { additions: 1, deletions: 0 } });
    assert.equal(sub.length, 0);
    assert.match(textOf(tree), /Titlex\+1 -0/);
  }
});

test("shortCount cuts a count to four characters without rounding up", () => {
  assert.deepEqual(
    [0, 387, 999, 1000, 1250, 9999, 10_500, 575_358, 999_999, 1_000_000, 1_349_000, 27_000_000].map(shortCount),
    ["0", "387", "999", "1k", "1.2k", "9.9k", "10k", "575k", "999k", "1M", "1.3M", "27M"],
  );
});
