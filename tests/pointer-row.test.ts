import assert from "node:assert/strict";
import { test } from "node:test";
import type { TreePointer } from "../shared/tree.ts";
import { createReact, findAll, loadClient, stubModule, typeName } from "./helpers/client-sandbox.ts";

function pointerFixture(agents: string[], open = false, missingRef = false) {
  const child = { key: '["remote","child"]', id: "child", hostId: "remote" };
  const pointer: TreePointer = {
    key: "pointer:parent",
    rootAgent: "parent",
    rootKey: "parent-workspace",
    rootProject: "parent-project",
    agents,
  };
  const opened: unknown[] = [];
  const revealed: unknown[] = [];
  const toggled: string[] = [];
  const menus: Array<{ items: Array<{ id: string; onPress(): void }> }> = [];
  const { PointerRow } = loadClient("client/tree/project.tsx", [], {
    react: { ...createReact().react, useContext: () => ({ continues: [], last: true }) },
    modules: {
      "@getpaseo/plugin/client": stubModule({
        useAgent: () => "Parent chat",
        useWorkspace: () => null,
        useTranslation: () => ({ t: (key: string) => key }),
      }),
      "./row": { Row: "Row", Glyph: "Glyph", titleStyle: () => ({}) },
    },
  });
  const tree = PointerRow({
    pointer,
    projectKey: "child-project",
    ctx: {
      p: {},
      agentRefs: new Map(missingRef ? [] : [[child.key, child]]),
      workspaceRefs: new Map(),
      projectRefs: new Map(),
      isGroupOpen: () => open,
      toggleGroup: (key: string) => toggled.push(key),
      guard: (fn: () => void) => fn,
      reveal: (...args: unknown[]) => revealed.push(args),
      openContextMenu: (_title: string, _x: number, _y: number, items: typeof menus[number]["items"]) => menus.push({ items }),
      view: { active: { agent: null }, navigation: { openAgent: (ref: unknown) => opened.push(ref) } },
    },
  });
  const row = findAll(tree, (el) => typeName(el) === "Row")[0];
  return { child, tree, row, opened, revealed, toggled, menus, listKey: `${pointer.key}\u0000child-project` };
}

const childKey = '["remote","child"]';

test("1 in parent opens the unique child chat with its cross-host ref, not the parent", () => {
  const f = pointerFixture([childKey]);
  f.row.props.onPress();
  assert.deepEqual(f.opened, [f.child]);
  assert.deepEqual(f.revealed, []);
  assert.deepEqual(f.toggled, []);
  assert.equal(f.row.props.label, "pointerOpen");
});

for (const open of [false, true]) {
  test(`multiple pointed chats ${open ? "collapse" : "expand"} the list without opening a chat or revealing the parent`, () => {
    const f = pointerFixture([childKey, "other-child"], open);
    f.row.props.onPress();
    assert.deepEqual(f.toggled, [f.listKey]);
    assert.deepEqual(f.opened, []);
    assert.deepEqual(f.revealed, []);
    assert.equal(findAll(f.tree, (el) => typeName(el) === "PointedAgentRow").length, open ? 2 : 0);
  });
}

test("pointer right-click and long-press keep Jump to parent session", () => {
  const f = pointerFixture([childKey]);
  f.row.props.onContextMenu(10, 20);
  f.row.props.onLongPress();
  assert.equal(f.menus.length, 2);
  for (const menu of f.menus) {
    assert.equal(menu.items.map((item) => item.id).join(","), "jump-parent");
    menu.items[0].onPress();
  }
  assert.deepEqual(f.revealed, [["parent-project", "parent-workspace"], ["parent-project", "parent-workspace"]]);
  assert.deepEqual(f.opened, []);
});

test("the chevron only toggles the list and stops propagation even for a single chat", () => {
  const f = pointerFixture([childKey]);
  const content = f.row.props.children(false);
  const chevron = findAll(content, (el) => typeName(el) === "Pressable")[0];
  let stopped = false;
  chevron.props.onPress({ stopPropagation: () => { stopped = true; } });
  assert.ok(stopped);
  assert.deepEqual(f.toggled, [f.listKey]);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.revealed, []);
});

test("a missing child ref falls back to its list, never to the parent chat", () => {
  const f = pointerFixture([childKey], false, true);
  f.row.props.onPress();
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.revealed, []);
  assert.deepEqual(f.toggled, [f.listKey]);
});
