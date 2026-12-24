import assert from "node:assert/strict";
import { test } from "node:test";
import * as look from "../client/look.ts";
import * as trailingLayout from "../client/tree/trailing-layout.ts";
import * as sessionLayout from "../client/tree/session-layout.ts";
import * as rowDisplay from "../shared/row-display.ts";
import * as hostAppearance from "../shared/host-appearance.ts";
import * as hostFilter from "../shared/host-filter.ts";
import * as sidebarSettings from "../shared/sidebar-settings.ts";
import * as sidebarLogic from "../shared/sidebar-logic.ts";
import * as sidebarPerf from "../shared/sidebar-perf.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";

const { computeGeometry, DEFAULT_SIDEBAR_SETTINGS, sidebarSettingsSchema } = sidebarSettings;
const p = { muted: "m", foreground: "f", accent: "a", success: "s", danger: "d", hover: "h", guide: "g", worktrees: ["w"] };
const translations = { useTranslation: () => ({ t: (key: string, args?: { host?: string }) => args?.host ? `${key}: ${args.host}` : key, locale: "en" }) };
const modules = {
  "../../shared/row-display": rowDisplay,
  "../../shared/host-appearance": hostAppearance,
  "../../shared/host-filter": hostFilter,
  "../../shared/sidebar-settings": sidebarSettings,
  "../../shared/sidebar-logic": sidebarLogic,
  "./trailing-layout": trailingLayout,
  "../tree/trailing-layout": trailingLayout,
  "./session-layout": sessionLayout,
  "../tree/session-layout": sessionLayout,
  "@getpaseo/plugin/client": { ...translations, useHosts: () => [{ serverId: "mac", label: "Mac" }, { serverId: "devbox", label: "Devbox" }] },
  "@getpaseo/plugin/client/ui": { Icon: "Icon", useToast: () => ({ error() {} }) },
};

const { LivePreview, PreviewRowView, ProjectHeader } = loadClient("client/sidebar/live-preview.tsx", ["PreviewRowView", "ProjectHeader"], {
  modules: {
    ...modules,
    "../tree/row": { HOVER_ICON: {} },
    "../tree/row-details": { HostBadge: "HostBadge", RowFacts: "RowFacts", WorkspaceTrailing: "WorkspaceTrailing" },
    "../look": { ...look, selectionColors: () => ({ backgroundColor: "bg", borderColor: "border", barColor: null }) },
    "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark" },
  },
});

function preview(layout: sidebarSettings.RowLayout, row: Record<string, unknown> = {}) {
  const settings = { ...DEFAULT_SIDEBAR_SETTINGS, rowLayout: layout };
  return PreviewRowView({ row: { key: "r", depth: 0, label: "Title", provider: "claude", status: "done", chip: "api", ...row }, settings, g: computeGeometry(settings), p });
}

const named = (tree: unknown, name: string) => findAll(tree, (el) => typeName(el) === name);

test("archive on hover shares the status icon center in the chat row and preview", () => {
  const row = loadClient("client/tree/row.tsx", [], { modules: { ...modules, "../look": look } });
  const { StatusMark } = loadClient("client/marks.tsx", [], { modules: { ...modules, "./look": look } });
  const { HoverButtons } = loadClient("client/sidebar/live-preview.tsx", ["HoverButtons"], {
    modules: { ...modules, "../look": look, "../tree/row": row },
  });
  for (const densityPreset of ["compact", "standard", "relaxed"] as const) {
    const settings = { ...DEFAULT_SIDEBAR_SETTINGS, densityPreset };
    const ctx = { settings, g: computeGeometry(settings), p, guard: (fn: unknown) => fn };
    const items = [{ id: "archive", icon: "Archive", label: "Archive", onPress() {} }];
    for (const snug of [false, true]) for (const bucket of ["done", "attention", "failed", "running", "needs_input"] as const) {
      const archiveWidth = look.statusSlotWidth(bucket, snug);
      const [action] = named(row.HoverActions({ items, ctx, archiveWidth }), "HoverButton");
      const button = row.HoverButton(action.props);
      const preview = HoverButtons({ ...ctx, archiveWidth });
      const previewSlot = named(preview, "View").find((el) => el.props.style.height === ctx.g.titleLine);
      assert.ok(previewSlot);
      const mark = StatusMark({ bucket, p, snug }).props.style;
      // These slots have the same trailing edge. Their horizontal midpoint must not jump on hover.
      for (const { style } of [button.props, previewSlot.props]) {
        assert.equal(style.width / 2, mark.width / 2, `${densityPreset}/${bucket}/${snug}: center from trailing edge`);
        assert.equal(style.height, mark.height);
        assert.equal(style.alignItems, "center");
        assert.equal(style.justifyContent, "center");
        assert.equal(style.flexShrink, 0);
        assert.equal(style.overflow, "visible", "the full-size archive glyph must not be clipped to the dot width");
      }
      assert.equal(named(button, "Icon")[0]!.props.size, 13);
      const face = named(button, "View")[0]!.props.style;
      assert.equal(face.width, 18);
      assert.equal(face.height, face.width);
      assert.equal(face.alignItems, "center");
      assert.equal(face.justifyContent, "center");
    }
  }
});

test("archive hover paints the square face, not the narrow status slot", () => {
  const runtime = createReact();
  const { HoverButton } = loadClient("client/tree/row.tsx", [], { react: runtime.react, modules });
  const button = runtime.mount(HoverButton, {
    icon: "Archive", width: 8, label: "Archive", onPress() {},
    ctx: { p: { ...p, pressed: "pressed" }, g: computeGeometry(DEFAULT_SIDEBAR_SETTINGS) },
  });
  const slot = () => named(button.tree(), "Pressable")[0]!.props;
  const face = () => named(button.tree(), "View")[0]!.props.style;
  slot().onPointerEnter();
  assert.equal(slot().style.backgroundColor, "transparent");
  assert.equal(face().backgroundColor, "pressed");
  slot().onPointerLeave();
  assert.equal(face().backgroundColor, "transparent");
});

test("preview uses the real snug archive slot and preserves pins and non-replaceable statuses", () => {
  const rowParts = loadClient("client/tree/row.tsx", [], { modules: { ...modules, "../look": look } });
  const parts = loadClient("client/sidebar/live-preview.tsx", ["PreviewRowView", "HoverButtons"], {
    modules: { ...modules, "../look": look, "../tree/row": rowParts, "../marks": { StatusMark: "StatusMark" } },
  });
  for (const bucket of ["done", "attention", "failed", "running", "needs_input"]) for (const archive of [false, true]) {
    const settings: sidebarSettings.SidebarSettings = { ...DEFAULT_SIDEBAR_SETTINGS, hoverActions: archive ? ["archive"] : [] };
    const props = { settings, p, g: computeGeometry(settings), row: {
      key: "r", label: "Title", depth: 0, provider: "claude", status: bucket, shortcut: true, levelPin: true,
      capsule: { total: 2, open: false },
    } };
    const resting = parts.PreviewRowView(props);
    const hovered = parts.PreviewRowView({ ...props, row: { ...props.row, hovered: true } });
    for (const tree of [resting, hovered]) {
      const capsule = named(tree, "PreviewCapsule")[0]!;
      const group = findAll(tree, el => el.props.children?.includes?.(capsule))[0]!;
      assert.equal(group.props.children.filter(Boolean)[0], capsule, "preview capsule precedes the status/Archive slot");
      assert.equal(group.props.style.gap, 4);
    }
    assert.equal(named(hovered, "PinMark").length, 1);
    assert.equal(named(hovered, "StatusMark").length, !archive || bucket === "running" || bucket === "needs_input" ? 1 : 0);
    if (archive) {
      const mark = named(resting, "StatusMark")[0]!;
      const actions = named(hovered, "HoverButtons")[0]!;
      assert.equal(actions.props.archiveWidth, look.statusSlotWidth(mark.props.bucket, mark.props.snug));
      assert.equal(named(parts.HoverButtons(actions.props), "Icon").length, 1, "no duplicate bookmark action");
    }
  }
});

test("snug status marks keep identical visible spacing beside a capsule", () => {
  const { StatusMark } = loadClient("client/marks.tsx", [], { modules: { ...modules, "./look": look } });
  for (const bucket of ["done", "attention", "failed", "running", "needs_input"] as const) {
    const mark = StatusMark({ bucket, p, snug: true });
    const visibleWidth = bucket === "running" || bucket === "needs_input" ? 12 : 6;
    assert.equal((mark.props.style.width - visibleWidth) / 2, 1, `${bucket}: one pixel around the visible mark`);
    assert.equal(StatusMark({ bucket, p }).props.style.width, look.STATUS_SLOT_WIDTH, "other rows keep their existing slot");
  }
});

test("project pins get one divider before the first visible unpinned project, only when both groups exist", () => {
  const { ProjectList } = loadClient("client/tree/project.tsx");
  const pins = new Set(["a", "b"]);
  const ctx = { p, isProjectPinned: (key: string) => pins.has(key) };
  function rendered(keys: string[]) {
    const tree = ProjectList({ projects: keys.map(projectKey => ({ projectKey })), ctx });
    return findAll(tree, el => ["ProjectPinDivider", "ProjectBlock"].includes(typeName(el)))
      .map(el => typeName(el) === "ProjectPinDivider" ? "|" : el.props.project.projectKey);
  }
  assert.deepEqual(rendered(["a", "b", "c", "d"]), ["a", "b", "|", "c", "d"]);
  assert.deepEqual(rendered(["b", "d"]), ["b", "|", "d"]);
  for (const visible of [[], ["a", "b"], ["c", "d"]]) assert.deepEqual(rendered(visible), visible);
  pins.clear();
  assert.deepEqual(rendered(["b", "d"]), ["b", "d"]);
});

test("preview shows the project pin divider only between its two project groups", () => {
  for (const grouping of sidebarSettings.SIDEBAR_GROUPINGS) for (const showGeneral of [false, true]) {
    const tree = LivePreview({ settings: { ...DEFAULT_SIDEBAR_SETTINGS, grouping, showGeneral }, p });
    assert.equal(named(tree, "ProjectPinDivider").length, grouping === "project" && showGeneral ? 1 : 0);
  }
});

test("Project headers use the owning host’s appearance and keep hide in the menu only", () => {
  const runtime = createReact();
  const summary: sidebarPerf.NodeDescendantSummary = {
    totalCount: 8, runningCount: 2, needsCount: 1, failedCount: 1, attentionCount: 1,
    providerRunningCount: 1, hasPendingPermission: true, hasActiveDescendants: true, urgentBelow: "needs_input",
  };
  const { FoldCapsule } = loadClient("client/tree/row.tsx", [], { modules });
  const { ProjectRow } = loadClient("client/tree/project.tsx", [], {
    react: { ...runtime.react, useContext: () => null },
    modules: {
      ...modules,
      "@getpaseo/plugin/client": { ...modules["@getpaseo/plugin/client"], useProject: () => ({ displayName: "paseo", rootPath: "/repo/paseo" }) },
      "../hide-project": { useHideProject: () => ({ begin() {} }), useDeleteProject: () => ({ available: true }) },
      "../project-icon": {
        ProjectIconModal: "ProjectIconModal",
        useProjectIcon: (ref: { hostId: string } | null) => ({ available: ref?.hostId === "mac", editing: false, pending: false, error: null, begin() {}, cancel() {}, upload() {}, reset() {} }),
      },
      "../session-actions": {
        useOpenNewTerminal: () => ({ canOpen: (hostId: string) => hostId === "mac", open() {} }),
      },
      "../rename": {
        RenameModal: "RenameModal",
        renameFallback: (_branch: string | null, dir: string) => ({ kind: "folder", name: dir.split("/").pop() ?? dir }),
        useProjectRename: (ref: { hostId: string } | null) => ({ available: ref?.hostId === "mac", editing: false, pending: false, draft: "", setDraft() {}, begin() {}, cancel() {}, save() {} }),
      },
      "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
      "../marks": { StatusMark: "StatusMark" },
      "./context": { DragTargetContext: {} },
      "./row": { useDragSource: () => ({}), FoldCapsule },
      "./row-details": { HostBadge },
      "../../shared/sidebar-perf": sidebarPerf,
      "../keyed-store": { useKeyed: () => summary },
    },
  });
  const settings = {
    ...DEFAULT_SIDEBAR_SETTINGS,
    hostAppearance: { mac: { icon: "laptop", color: "teal" } },
  };
  let menu: readonly { id: string; label: string; icon?: string; onPress(): void }[] = [];
  const pins = new Set<string>();
  const toggled: string[] = [];
  const ctx = {
    p: { ...p, dark: true, pressed: "pressed" }, g: computeGeometry(settings), settings,
    reordering: false, toggleProject: (key: string) => toggled.push(key),
    isProjectPinned: (key: string) => pins.has(key),
    toggleProjectPin: (key: string) => pins.has(key) ? pins.delete(key) : pins.add(key),
    isChatProject: () => false,
    hostLabel: (hostId: string) => new Map([["mac", "Mac"], ["devbox", "Devbox"]]).get(hostId) ?? hostId,
    projectIndex: new Map([["mac:paseo", { index: 1, last: 2 }]]), view: { active: {}, navigation: { openTerminal() {} } }, guard: (fn: unknown) => fn,
    setNodesOpen: () => {},
    moveProject: () => {},
    moveProjectToEdge: () => {},
    unreadInProject: () => [], openContextMenu: (_name: string, _x: number, _y: number, items: typeof menu) => { menu = items; },
  };
  for (const [hostId, hostLabel, icon, color] of [
    ["mac", "Mac", "Laptop", hostAppearance.hostColorForeground("teal", "dark")],
    ["devbox", "Devbox", "Server", p.muted],
  ]) {
    const props = {
      reference: { id: "paseo", key: `${hostId}:paseo`, hostId },
      open: false,
      hasVisibleBody: false,
      parentNodeKeys: ["n1", "n2"],
      inactiveCount: 2,
      onArchiveInactive: () => {},
      ctx,
    };
    const row = runtime.mount(ProjectRow, props);
    const header = findAll(row.tree(), (el) => typeof el.props.onPointerEnter === "function" && el.props.style?.marginBottom === 0)[0];
    assert.ok(header, "a collapsed project does not add empty header-to-body spacing");
    const area = named(row.tree(), "ContextMenuArea")[0];
    area.props.children.props.onPointerEnter();
    const title = named(row.tree(), "Pressable").find((el) => el.props.accessibilityLabel === `paseo · ${hostLabel}`);
    assert.ok(title);
    const titleStyle = title.props.style({ pressed: false });
    assert.equal(titleStyle.height, 24, "project headings must not reserve a full chat row's height");
    assert.equal(titleStyle.paddingVertical, 0, "the heading should not inherit chat padding");
    assert.deepEqual(named(title, "Text").map(textOf), ["paseo"]);
    const badge = named(title, "HostBadge")[0];
    assert.equal(badge.props.hostId, hostId);
    const badgeView = HostBadge(badge.props);
    const fact = named(badgeView, "Fact")[0];
    assert.equal(fact.props.label, hostLabel);
    assert.equal(fact.props.icon, icon);
    assert.equal(fact.props.color ?? p.muted, color);
    const plus = findAll(row.tree(), (el) => el.props.pointerEvents === "box-none")[0];
    const activity = WorkspaceTrailing({ settings, p, diff: null, activityAt: "2026-12-05T12:00:00Z" });
    const time = activity.type(activity.props);
    assert.equal(plus.props.style.width, time.props.style.width);
    assert.equal(plus.props.style.alignItems, "flex-end");
    assert.equal(plus.props.style.right, trailingLayout.ROW_TRAILING_INSET);
    const getAction = () => named(row.tree(), "Pressable").find((el) =>
      named(el, "Icon").some((icon) => icon.props.name === "Plus"))!;
    const actionStyle = getAction().props.style({ pressed: false });
    const plusIcon = named(getAction(), "Icon")[0];
    assert.equal(actionStyle.alignItems, "center");
    assert.equal(actionStyle.justifyContent, "center");
    assert.equal(actionStyle.marginRight + (actionStyle.width - plusIcon.props.size) / 2, 0);
    assert.equal(plus.props.style.top + actionStyle.height / 2, titleStyle.height / 2);
    assert.equal(actionStyle.backgroundColor, "transparent");
    getAction().props.onHoverIn();
    assert.equal(getAction().props.style({ pressed: false }).backgroundColor, ctx.p.pressed);
    getAction().props.onHoverOut();
    assert.equal(getAction().props.style({ pressed: false }).backgroundColor, "transparent");
    assert.equal(getAction().props.style({ pressed: true }).backgroundColor, ctx.p.pressed);
    assert.equal(titleStyle.paddingRight, plus.props.style.right + time.props.style.width + titleStyle.gap);
    assert.equal(titleStyle.gap, trailingLayout.ROW_TRAILING_GAP);
    assert.equal(title.props.children.at(-1), badge, "the Host column stays to the right of the folded capsule");
    assert.ok(!named(row.tree(), "Pressable").some((el) => el.props.accessibilityLabel === "hide"));
    assert.equal(named(row.tree(), "StatusMark").length, 0, "folded projects use a capsule, not a standalone blue ring");
    const capsule = named(title, "FoldCapsule")[0];
    assert.ok(capsule);
    assert.deepEqual(
      [capsule.props.total, capsule.props.delegated, capsule.props.busy, capsule.props.needs, capsule.props.failed, capsule.props.attention],
      [8, 3, 2, 1, 1, 1],
    );
    const renderedCapsule = FoldCapsule(capsule.props);
    assert.equal(renderedCapsule.props.style.backgroundColor, p.hover);
    assert.equal(named(renderedCapsule, "Pressable").length, 0, "the project header owns the click; no nested button");
    assert.deepEqual(named(renderedCapsule, "Icon").map((el) => el.props.name), ["ChevronRight"]);
    title.props.onPress();
    assert.equal(toggled.at(-1), props.reference.key);
    row.update({ ...props, open: true, hasVisibleBody: true });
    assert.equal(named(row.tree(), "FoldCapsule").length, 0, "expanded projects show their child rows instead");
    row.update({ ...props, ctx: { ...ctx, reordering: true } });
    assert.equal(named(row.tree(), "FoldCapsule").length, 0, "reorder actions replace the capsule");
    row.update(props);
    area.props.onContextMenu(0, 0);
    assert.ok(menu.some((item) => item.id === "hide"));
    const renameItem = menu.find((item) => item.id === "rename-project") as { id: string; label: string; icon?: string; disabled?: boolean; disabledReason?: string } | undefined;
    assert.ok(renameItem);
    assert.equal(renameItem.label, "renameProject");
    assert.equal(renameItem.icon, "Pencil");
    assert.equal(Boolean(renameItem.disabled), hostId !== "mac");
    assert.equal(renameItem.disabledReason, hostId === "mac" ? undefined : "renameProjectOtherHost");
    for (const id of ["new-terminal", "set-project-icon", "expand-all-children", "collapse-all-children", "move-to-top", "move-to-bottom", "archive-inactive"]) {
      assert.ok(menu.some((item) => item.id === id), `expected ${id} in project context menu`);
    }
    const termItem = menu.find((item) => item.id === "new-terminal") as { disabled?: boolean };
    assert.equal(Boolean(termItem.disabled), hostId !== "mac");
    const iconItem = menu.find((item) => item.id === "set-project-icon") as { disabled?: boolean };
    assert.equal(Boolean(iconItem.disabled), hostId !== "mac");
    assert.equal(named(row.tree(), "Icon").some((el) => el.props.name === "Pin"), false);
    const pin = menu.find((item) => item.id === "pin-project")!;
    assert.equal(pin.label, "pinProject");
    assert.equal(pin.icon, "Pin");
    pin.onPress();
    row.update(props);
    assert.ok(pins.has(props.reference.key));
    assert.equal(named(row.tree(), "Icon").find((el) => el.props.name === "Pin")?.props.color, p.accent);
    named(row.tree(), "ContextMenuArea")[0].props.onContextMenu(0, 0);
    const unpin = menu.find((item) => item.id === "pin-project")!;
    assert.equal(unpin.label, "unpinProject");
    assert.equal(unpin.icon, "PinOff");
    unpin.onPress();
    row.update(props);
    assert.equal(named(row.tree(), "Icon").some((el) => el.props.name === "Pin"), false);
  }
});

test("a nested chat shortcut opens that chat; removing it leaves the workspace's own shortcut alone", () => {
  const workspace = { key: "host:ws", hostId: "host", id: "ws" };
  const parent = { key: "host:parent", hostId: "host", id: "parent" };
  const child = { key: "host:child", hostId: "host", id: "child" };
  const opened: unknown[] = [];
  const removed: string[] = [];
  let menu: { id: string; icon: string; onPress(): void }[] = [];
  const runtime = createReact();
  const { PinnedAgentRow, PinnedRow } = loadClient("client/sidebar/pinned-section.tsx", ["PinnedAgentRow", "PinnedRow"], {
    react: runtime.react,
    modules: {
      ...modules,
      "@getpaseo/plugin/client": {
        ...translations,
        useAgent: (ref: typeof child, pick: Function) => pick({ ref, workspace, title: ref.id }),
        useWorkspace: (_ref: unknown, pick: Function) => pick({ name: "ws", pinnedAt: "2026-12-05", labels: [] }),
        usePaseo: () => ({ workspaces: { ref: () => ({ setPinned: () => { removed.push(workspace.key); } }) } }),
      },
      "../look": { selectionColors: () => ({ borderColor: "transparent" }) },
      "../tree/hover-card": { useRowCard: () => ({ open() {}, close() {} }) },
      "../retitle": { useRetitleAvailable: () => () => false },
      "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
    },
  });
  const shortcut = PinnedAgentRow({ agentRef: child, resolveRootAgent: () => parent, p, g: computeGeometry(DEFAULT_SIDEBAR_SETTINGS),
    settings: DEFAULT_SIDEBAR_SETTINGS, hasPendingPermission: () => false,
    view: { active: {}, layout: { compact: false }, navigation: { openAgent: (ref: unknown) => opened.push(ref) } },
    setTopPinned: (keys: string[], pinned: boolean) => { assert.equal(pinned, false); removed.push(...keys); },
    onOpenContextMenu: (_label: string, _x: number, _y: number, items: typeof menu) => { menu = items; },
  });
  const row = runtime.mount(PinnedRow, shortcut.props);
  assert.equal(named(row.tree(), "Icon").some((el) => el.props.name === "Bookmark"), false);
  const link = named(row.tree(), "Pressable")[0];
  link.props.onPress();
  assert.deepEqual(opened, [child]);
  link.props.onPointerEnter();
  assert.equal(named(row.tree(), "HoverButton").length, 0);
  const withHoverShortcut = runtime.mount(PinnedRow, {
    ...shortcut.props,
    settings: { ...DEFAULT_SIDEBAR_SETTINGS, hoverActions: ["shortcut"] },
  });
  named(withHoverShortcut.tree(), "Pressable")[0].props.onPointerEnter();
  const button = named(withHoverShortcut.tree(), "HoverButton")[0];
  assert.equal(button.props.icon, "BookmarkMinus");
  button.props.onPress();
  assert.deepEqual(removed.splice(0), [child.key]);
  row.tree().props.onContextMenu(0, 0);
  const remove = menu.find((item) => item.id === "unpin")!;
  remove.onPress();
  assert.deepEqual(removed, [child.key]);
  assert.equal(remove.icon, "BookmarkMinus");
});

test("Pinned renders one named section with the newest pins first across hosts and ignores host filter", () => {
  const refs = [{ key: "a:chat", hostId: "a" }, { key: "b:chat", hostId: "b" }];
  const { PinnedSection } = loadClient("client/sidebar/pinned-section.tsx", [], {
    modules: {
      "../tree/context": { EMPTY_LAST_TRAIL: { continues: [], last: true }, TOP_PINS: "__top_pins__" },
      "@getpaseo/plugin/client": {
        ...translations,
        useAgents: ({ where }: { where: (agent: { ref: typeof refs[number]; background: boolean }) => boolean }) => refs.filter((ref) => where({ ref, background: false })),
        useWorkspaces: ({ where }: { where: (workspace: unknown) => boolean }) => {
          const ref = { key: "b:legacy", hostId: "b" };
          return where({ ref, pinnedAt: "2026-12-05" }) ? [ref] : [];
        },
      },
    },
  });
  const props = { settings: DEFAULT_SIDEBAR_SETTINGS, p, g: computeGeometry(DEFAULT_SIDEBAR_SETTINGS), topPins: refs.map((ref) => ref.key), includesHost: () => true, resolveRootAgent: () => null };
  const section = PinnedSection(props);
  assert.equal(section.props.accessibilityLabel, "pinnedTag");
  assert.equal(named(section, "Text").find((el) => el.props.accessibilityRole === "header"), undefined);
  assert.deepEqual(named(section, "PinnedAgentRow").map((row) => [row.props.agentRef.key, row.props.outsideHostFilter]), [["b:chat", false], ["a:chat", false]]);
  assert.deepEqual(named(section, "PinnedRow").map((row) => [row.props.reference.key, row.props.outsideHostFilter]), [["b:legacy", false]]);
  const filtered = PinnedSection({ ...props, includesHost: (id: string) => id === "a" });
  assert.deepEqual(named(filtered, "PinnedAgentRow").map((row) => [row.props.agentRef.key, row.props.outsideHostFilter]), [["b:chat", true], ["a:chat", false]]);
  assert.deepEqual(named(filtered, "PinnedRow").map((row) => [row.props.reference.key, row.props.outsideHostFilter]), [["b:legacy", true]]);
  // When ctx and extracted pinnedNodes are passed, extracted chats render as full tree Nodes and are not duplicated in fallback rows.
  const extracted = PinnedSection({
    ...props,
    ctx: { g: computeGeometry(DEFAULT_SIDEBAR_SETTINGS, false) },
    pinnedNodes: [{ agentKey: "b:chat", projectKey: "p1", node: { kind: "workspace", key: "b:ws", agentKey: "b:chat", children: [] } }],
  });
  assert.deepEqual(named(extracted, "Node").map((row) => [row.props.node.key, row.props.depth, row.props.group]), [["b:ws", 0, "__top_pins__"]]);
  assert.deepEqual(named(extracted, "PinnedAgentRow").map((row) => row.props.agentRef.key), ["a:chat"]);
  assert.equal(PinnedSection({ ...props, settings: { ...props.settings, showPinnedSection: false } }), null);
});

test("PinnedRow places the host slot between status and activity and forwards the filter", () => {
  const runtime = createReact();
  const workspace = { key: "devbox:ws", hostId: "devbox", id: "ws" };
  const agent = { key: "devbox:chat", hostId: "devbox", id: "chat" };
  const { PinnedRow } = loadClient("client/sidebar/pinned-section.tsx", ["PinnedRow"], {
    react: runtime.react,
    modules: {
      ...modules,
      "@getpaseo/plugin/client": {
        ...translations,
        useAgent: (ref: typeof agent, pick: Function) => pick({ ref, workspace, title: "Remote chat" }),
        useWorkspace: (_ref: unknown, pick: Function) => pick({ name: "ws", pinnedAt: null, labels: [] }),
        usePaseo: () => ({}),
      },
      "../look": { selectionColors: () => ({ borderColor: "transparent" }) },
      "../tree/hover-card": { useRowCard: () => ({ open() {}, close() {} }) },
      "../retitle": { useRetitleAvailable: () => () => false },
      "../sidebar/context-menu": { ContextMenuArea: "ContextMenuArea" },
      "../tree/row-details": { RowHostBadges: "RowHostBadges", WorkspaceRowDetails: "WorkspaceRowDetails", WorkspaceTrailing: "WorkspaceTrailing" },
    },
  });
  const baseProps = {
    reference: workspace,
    rootRef: agent,
    agentPinned: "agent" as const,
    p,
    g: computeGeometry(DEFAULT_SIDEBAR_SETTINGS),
    settings: DEFAULT_SIDEBAR_SETTINGS,
    hasPendingPermission: () => false,
    view: { active: {}, layout: { compact: false }, navigation: {} },
    setTopPinned: () => {},
    onOpenContextMenu: () => {},
  };
  const inside = runtime.mount(PinnedRow, { ...baseProps, outsideHostFilter: false }).tree();
  assert.equal(named(inside, "RowHostBadges")[0].props.outsideHostFilter, false);
  const outside = runtime.mount(PinnedRow, { ...baseProps, outsideHostFilter: true }).tree();
  const [badges] = named(outside, "RowHostBadges");
  assert.equal(badges.props.hostId, "devbox");
  assert.equal(badges.props.detailHostId, "devbox");
  assert.equal(badges.props.outsideHostFilter, true);
  const titleLine = findAll(outside, (el) => el.props.children?.includes?.(badges))[0];
  assert.deepEqual(Array.from(titleLine.props.children.slice(-3), typeName), ["StatusMark", "RowHostBadges", "WorkspaceTrailing"]);
  assert.equal(titleLine.props.style.height, baseProps.g.titleLine);
  assert.equal(named(outside, "Pressable")[0].props.style({ pressed: false }).height, 50);
  assert.equal(findAll(outside, (el) => el.props.style === sessionLayout.sessionDetailLine).length, 1);
  const single = runtime.mount(PinnedRow, { ...baseProps, settings: { ...baseProps.settings, rowLayout: "single" } }).tree();
  assert.equal(named(single, "Pressable")[0].props.style({ pressed: false }).height, 32);
  assert.equal(findAll(single, (el) => el.props.style === sessionLayout.sessionDetailLine).length, 0);
});

test("new and legacy default layouts show details; new explicit Minimal stays Minimal", () => {
  assert.equal(DEFAULT_SIDEBAR_SETTINGS.rowLayout, "two-line");
  assert.equal(sidebarSettingsSchema.parse({ rowLayout: "quiet" }).rowLayout, "two-line");
  assert.equal(sidebarSettingsSchema.parse({ rowLayout: "single" }).rowLayout, "single");
  assert.equal(sidebarSettingsSchema.parse({ rowLayout: "quiet", rowDisplay: { branch: false } }).rowLayout, "quiet");
  const minimal = preview("quiet", { sample: true });
  assert.equal(named(minimal, "RowFacts").length, 0);
  assert.equal(named(minimal, "WorkspaceTrailing").length, 1);
  assert.equal(textOf(minimal), "Title");
});

test("all grouping previews share the same compact section and header gaps", () => {
  for (const [densityPreset, gap, headerGap] of [["compact", 2, 2], ["standard", 4, 3], ["relaxed", 6, 4]] as const) {
    for (const grouping of sidebarSettings.SIDEBAR_GROUPINGS) {
      const settings = { ...DEFAULT_SIDEBAR_SETTINGS, densityPreset, grouping, showPinnedSection: false };
      const g = computeGeometry(settings, grouping === "project");
      const sections = findAll(LivePreview({ settings, p }), (el) => el.props.testID === "tree-sidebar-preview-sections")[0];
      assert.equal(sections?.props.style.rowGap, gap);
      const headers = grouping === "project"
        ? named(sections, "ProjectHeader").map((el) => ProjectHeader(el.props))
        : findAll(sections, (el) => el.props.style?.marginBottom !== undefined);
      assert.ok(headers.length > 0, grouping);
      assert.ok(headers.every((el) => el.props.style.marginBottom === headerGap), grouping);
      assert.equal(g.rowMinHeight, sidebarSettings.DENSITY_PRESETS[densityPreset].rowMinHeight);
    }
  }
});

test("preview keeps the same two-line height with or without facts or an active border", () => {
  const empty = preview("two-line", { chip: undefined });
  const full = preview("two-line", { active: true, sample: true });
  const [emptyFacts] = named(empty, "RowFacts");
  assert.equal(RowFacts(emptyFacts.props), null);
  assert.ok(RowFacts(named(full, "RowFacts")[0].props));
  assert.equal(full.props.style.height, 50);
  assert.equal(empty.props.style.height, full.props.style.height);
  assert.equal(full.props.style.paddingVertical + full.props.style.borderWidth, empty.props.style.paddingVertical);
  for (const row of [empty, full]) {
    assert.equal(findAll(row, (el) => el.props.style === sessionLayout.sessionDetailLine).length, 1);
  }
  assert.equal(preview("single").props.style.height, 32);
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

const { Fact, HostBadge, RowHostBadges, RowFacts, WorkspaceTrailing } = loadClient("client/tree/row-details.tsx", ["Fact"], { modules });
const hostProps = { p, hostId: "mac", detailHostId: "mac" };
const badgeFacts = (props: Record<string, unknown>) => named(RowHostBadges(props), "HostBadge")
  .flatMap((badge) => named(HostBadge(badge.props), "Fact"));

test("cross-host badges keep execution and delegation semantics without duplicating the host", () => {
  for (const grouping of ["status", "project", "host"] as const) {
    const props = { ...hostProps, parentHostId: "devbox", settings: { ...DEFAULT_SIDEBAR_SETTINGS, grouping } };
    const [fact, ...duplicates] = badgeFacts(props);
    const delegated = grouping === "host";
    assert.equal(fact.props.label, delegated ? "Devbox" : "Mac");
    assert.equal(fact.props.icon, delegated ? "CornerDownRight" : "Server");
    assert.equal(fact.props.accessibilityLabel, delegated ? "delegatedBy: Devbox" : "runningOn: Mac");
    assert.equal(duplicates.length, 0);
    const quiet = { ...props.settings, rowLayout: "quiet", rowDisplay: { ...props.settings.rowDisplay, host: false } };
    assert.equal(badgeFacts({ ...props, settings: quiet })[0].props.label, fact.props.label);
  }
  const host = { ...DEFAULT_SIDEBAR_SETTINGS, grouping: "host" as const };
  const explicitlyShown = { ...host, rowDisplay: { ...host.rowDisplay, host: true } };
  assert.deepEqual(badgeFacts({ ...hostProps, parentHostId: "devbox", settings: explicitlyShown }).map((fact) => fact.props.label), ["Devbox", "Mac"]);
});
const sample = {
  p,
  fields: { project: "api", branch: "feat/ui", labels: ["frontend"] },
  details: { changeRequest: { number: 42, url: "https://example.org/pull/42", state: "open" }, checks: "failed", service: { name: "web", unhealthy: true } },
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

test("normal host badges follow display settings, but out-of-filter rows always identify their host", () => {
  const settings = DEFAULT_SIDEBAR_SETTINGS;
  const grouped = { ...settings, grouping: "host" as const };
  const minimal = { ...settings, rowLayout: "quiet" as const };
  const hidden = { ...settings, rowDisplay: { ...settings.rowDisplay, host: false } };
  const shown = { ...grouped, rowDisplay: { ...grouped.rowDisplay, host: true } };
  for (const [s, count] of [[settings, 1], [grouped, 0], [minimal, 0], [hidden, 0], [shown, 1]] as const) {
    assert.equal(badgeFacts({ ...hostProps, settings: s, parentHostId: "mac" }).length, count);
    assert.deepEqual(badgeFacts({ ...hostProps, settings: s, outsideHostFilter: true }).map((fact) => fact.props.label), ["Mac"]);
  }
  assert.equal(badgeFacts({ ...hostProps, settings, detailHostId: "unknown" }).length, 0);
  const [remote] = badgeFacts({ ...hostProps, settings, hostId: "unknown", outsideHostFilter: true });
  assert.equal(remote.props.label, "remoteHost");
});

test("Host badges hug their contents and align the name at the trailing edge", () => {
  const settings = DEFAULT_SIDEBAR_SETTINGS;
  for (const host of ["Mac", "devbox", "A host with a very long name"]) {
    const badge = HostBadge({ settings, p, hostId: "mac", host });
    const rendered = Fact(badge.props);
    assert.equal(rendered.props.style.width, undefined, "short host names must not leave an empty fixed-width cell");
    assert.equal(rendered.props.style.justifyContent, "flex-end");
    assert.ok(rendered.props.style.maxWidth > 0);
    const [label] = named(rendered, "Text");
    assert.equal(label.props.numberOfLines, 1);
    assert.equal(textOf(label), host);
  }
});

test("preview keeps the Host column aligned across project headers, selected rows and trailing modes", () => {
  for (const layout of ["single", "two-line"] as const) for (const trailing of ["activity", "diff", "none"] as const) {
    const settings = { ...DEFAULT_SIDEBAR_SETTINGS, rowLayout: layout, rowDisplay: { ...DEFAULT_SIDEBAR_SETTINGS.rowDisplay, trailing } };
    const g = computeGeometry(settings);
    const header = ProjectHeader({ label: "Project", host: "Mac", settings, g, p });
    const previewPlus = header.props.children.at(-1).props.style;
    for (const active of [false, true]) {
      const tree = PreviewRowView({ row: { depth: 0, label: "Title", provider: "claude", status: "done", sample: true, active }, settings, g, p });
      const [badge] = named(tree, "HostBadge");
      const titleLine = findAll(tree, (el) => el.props.children?.includes?.(badge))[0];
      assert.deepEqual(Array.from(titleLine.props.children.filter(Boolean).slice(-3), typeName), ["View", "HostBadge", "WorkspaceTrailing"]);
      const statusGroup = titleLine.props.children.filter(Boolean).at(-3);
      assert.equal(named(statusGroup, "StatusMark").length, 1);
      assert.equal(statusGroup.props.style.gap, 4);
      const rowStyle = tree.props.style;
      const trailingEl = named(tree, "WorkspaceTrailing")[0];
      const slot = WorkspaceTrailing(trailingEl.props);
      const rendered = typeof slot.type === "function" ? slot.type(slot.props) : slot;
      assert.equal(rendered.props.style.width, previewPlus.width);
      assert.equal(rowStyle.paddingRight + rowStyle.borderWidth + titleLine.props.style.gap, header.props.style.paddingRight + header.props.style.gap);
      assert.equal(typeName(header.props.children.at(-2)), "HostBadge", "the preview heading also puts Host directly before its trailing slot");
    }
  }
  assert.equal(named(preview("quiet", { sample: true }), "HostBadge").length, 0);
});

test("Minimal layout still shows the explicitly enabled timestamp", () => {
  const trailing = WorkspaceTrailing({ settings: { ...DEFAULT_SIDEBAR_SETTINGS, rowLayout: "quiet" }, p, diff: null, activityAt: "2026-12-05T12:00:00Z" });
  assert.equal(typeName(trailing), "Activity");
});

// The sandbox returns JSX descriptors, so render the child as React would to
// catch exceptions before they reach Paseo's sidebar error boundary.
function renderActivity(intl: object | undefined, locale = "en", minutes = 5) {
  const now = Date.UTC(2026, 11, 5, 12);
  const { rowDisplayText } = loadClient("client/sidebar/row-display-strings.ts", [], {
    modules: { "@getpaseo/plugin/client": { defineTranslations: (value: unknown) => value } },
  });
  const { WorkspaceTrailing } = loadClient("client/tree/row-details.tsx", [], {
    globals: { Intl: intl, Date: class extends Date { static now() { return now; } } },
    modules: {
      ...modules,
      "@getpaseo/plugin/client": {
        ...modules["@getpaseo/plugin/client"],
        useTranslation: () => ({ locale, t: (key: string, { n }: { n?: number } = {}) => {
          const messages = rowDisplayText.resources[locale] ?? rowDisplayText.resources.en;
          const message = key.split(".").reduce((entry, part) => entry?.[part], messages);
          return (message ?? key).replaceAll("{{n}}", String(n));
        } }),
      },
    },
  });
  const activity = WorkspaceTrailing({
    settings: DEFAULT_SIDEBAR_SETTINGS, p, diff: null, activityAt: new Date(now - minutes * 60_000).toISOString(),
  });
  return activity.type(activity.props);
}

test("activity preserves native short formatting without Intl.RelativeTimeFormat", () => {
  const row = renderActivity({ NumberFormat: class { format() { return "5 分钟"; } } }, "zh-CN");
  assert.equal(textOf(row), "5 分钟");
  assert.equal(row.props.accessibilityLabel, "最后活动: 5 分钟前");
});

test("activity preserves native relative formatting when Intl unit formatting throws", () => {
  const row = renderActivity({
    RelativeTimeFormat: class { format() { return "五分钟前"; } },
    NumberFormat: class { constructor() { throw new RangeError("Unit formatting not supported"); } },
  }, "zh-CN");
  assert.equal(textOf(row), "5分钟");
  assert.equal(row.props.accessibilityLabel, "最后活动: 五分钟前");
});

test("English regional locales fit the shared slot without shortening accessible ages", () => {
  for (const [days, label] of [[99, "99d"], [100, "14w"], [364, "52w"], [365, "1y"], [36_499, "99y"], [36_500, "99+"]] as const) {
    const row = renderActivity({}, "en-CA", days * 1440);
    assert.equal(textOf(row), label);
    assert.equal(row.props.accessibilityLabel, `Last activity: ${days} days ago`);
  }
  const regional = renderActivity(Intl, "en-CA", 59);
  assert.equal(textOf(regional), "59m");
  assert.equal(regional.props.accessibilityLabel, "Last activity: 59 minutes ago");
});

test("activity fallbacks use the client's language", () => {
  const row = renderActivity({}, "zh-CN");
  assert.equal(textOf(row), "5分钟");
  assert.equal(row.props.accessibilityLabel, "最后活动: 5 分钟前");
});

test("activity fallbacks handle singular, plural, and just now", () => {
  for (const [minutes, short, spoken] of [
    [0, "now", "now"],
    [60, "1h", "1 hour ago"],
    [2 * 1440, "2d", "2 days ago"],
  ] as const) {
    const row = renderActivity(undefined, "en", minutes);
    assert.equal(textOf(row), short);
    assert.equal(row.props.accessibilityLabel, `Last activity: ${spoken}`);
  }
});

test("activity keeps a stable right-aligned slot per locale, including missing timestamps", () => {
  const blank = WorkspaceTrailing({ settings: DEFAULT_SIDEBAR_SETTINGS, p, diff: null, activityAt: null });
  const invalid = WorkspaceTrailing({ settings: DEFAULT_SIDEBAR_SETTINGS, p, diff: null, activityAt: "invalid" });
  const short = renderActivity({}, "en", 8);
  const time = renderActivity({}, "en", 24);
  const long = renderActivity({}, "zh-CN", 59);
  assert.equal(textOf(short), "8m");
  assert.equal(textOf(time), "24m");
  assert.equal(textOf(long), "59分钟");
  const localizedSlot = trailingLayout.rowTrailingSlot(DEFAULT_SIDEBAR_SETTINGS, "zh-CN");
  assert.equal(time.props.style.textAlign, "right");
  assert.equal(time.props.style.width, 24, "short English timestamps share the project action's width");
  assert.equal(time.props.style.width, trailingLayout.PROJECT_ACTION_SIZE);
  assert.equal(time.props.style.width, short.props.style.width);
  assert.equal(time.props.style.width, blank.props.style.width);
  assert.equal(time.props.style.width, invalid.type(invalid.props).props.style.width);
  assert.equal(long.props.style.textAlign, "right");
  assert.equal(long.props.style.width, localizedSlot.width);
  assert.ok(localizedSlot.width > time.props.style.width, "reserve room for longer localized timestamps");
});

test("the trailing slot displays diff stats or activity, not both", () => {
  const props = { p, activityAt: "2026-12-05T12:00:00Z", diff: { additions: 575358, deletions: 1 } };
  const settings = { ...DEFAULT_SIDEBAR_SETTINGS, rowDisplay: { ...rowDisplay.DEFAULT_ROW_DISPLAY, trailing: "diff" as const } };
  const diff = WorkspaceTrailing({ ...props, settings });
  assert.equal(textOf(diff), "+575k −1");
  assert.equal(diff.props.style.width, WorkspaceTrailing({ ...props, settings, diff: null }).props.style.width);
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
  const hosts = [{ serverId: "mac", label: "Mac", status: "online" }, { serverId: "devbox", label: "Devbox", status: "offline" }];
  const props = { settings: DEFAULT_SIDEBAR_SETTINGS, hosts, hostFilter: new Set<string>(), compact: false, disabled: false, p, patch: (key: string, value: unknown) => { saves.push({ key, value }); return Promise.resolve(true); } };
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
  const panel = () => findAll(displayed.tree(), (el) => el.props.testID === "tree-sidebar-display-panel")[0]!;
  assert.equal(panel().props.style.left + panel().props.style.width, 274);
  assert.equal(panel().props.style.top, 94);
  assert.equal(panel().props.style.maxHeight, undefined);
  assert.equal(named(displayed.tree(), "ScrollView").length, 0);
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
  assert.equal(named(displayed.tree(), "Overlay").length, 1);
  assert.equal(named(displayed.tree(), "ScrollView").length, 0);
  press("show");
  assert.ok(item("branch"));
  assert.ok(item("layout"));
  panel().props.onLayout({ nativeEvent: { layout: { height: 650 } } });
  assert.equal(panel().props.style.top, 62, "the whole taller page moves up rather than scrolling");
  assert.equal(panel().props.style.maxHeight, undefined);
  press("backTo");
  press("hostFilter");
  assert.equal(item("allHosts")?.props.accessibilityState.checked, true);
  press("Mac");
  const macOnly = { ...props, compact: true, hostFilter: new Set(["mac"]), settings: { ...props.settings, hostFilters: ["mac"] } };
  displayed.update(macOnly);
  assert.equal(item("Mac")?.props.accessibilityState.checked, true);
  assert.equal(item("Devbox")?.props.accessibilityState.checked, false);
  press("Devbox");
  press("allHosts");
  assert.deepEqual(plain(saves.slice(-3).map(({ key, value }) => [key, value])), [
    ["hostFilters", ["mac"]], ["hostFilters", ["mac", "devbox"]], ["hostFilters", []],
  ]);
});

test("host selection defaults to all and ignores deleted hosts without losing offline selections", () => {
  assert.deepEqual(sidebarSettingsSchema.parse({}).hostFilters, []);
  assert.deepEqual([...hostFilter.resolveHostFilter(["removed"], ["mac", "devbox"])], []);
  const selected = hostFilter.resolveHostFilter(["removed", "devbox", "devbox"], ["mac", "devbox"]);
  assert.deepEqual([...selected], ["devbox"]);
  assert.deepEqual(hostFilter.toggleHostFilter(selected, "devbox"), []);
  assert.deepEqual(hostFilter.toggleHostFilter(selected, "mac"), ["devbox", "mac"]);
});
