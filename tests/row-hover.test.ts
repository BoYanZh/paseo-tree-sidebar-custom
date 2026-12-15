import assert from "node:assert/strict";
import { test } from "node:test";
import * as look from "../client/look.ts";
import * as trailingLayout from "../client/tree/trailing-layout.ts";
import * as sessionLayout from "../client/tree/session-layout.ts";
import * as settings from "../shared/sidebar-settings.ts";
import { createReact, findAll, loadClient, typeName } from "./helpers/client-sandbox.ts";

const web = loadClient("client/web.ts", [], {
  modules: { "react-native": { Platform: { OS: "web" } } },
});

function mountRow() {
  const runtime = createReact();
  const effects: Array<() => void> = [];
  let pointerOver = false;
  let cardOpens = 0;
  const ref = { current: { matches: (selector: string) => selector === ":hover" && pointerOver } };
  const { Row, HoverActions } = loadClient("client/tree/row.tsx", [], {
    react: {
      ...runtime.react,
      useContext: () => null,
      useLayoutEffect: (effect: () => void) => { effects.push(effect); },
    },
    modules: {
      "../look": look,
      "../web": web,
      "../../shared/sidebar-settings": settings,
      "./trailing-layout": trailingLayout,
      "./session-layout": sessionLayout,
      "./reveal": { useReveal: () => 1 },
      "./hover-card": { useRowCard: () => ({ ref, open: () => { cardOpens++; }, close() {} }) },
    },
  });
  const ctx = {
    p: {}, settings: settings.DEFAULT_SIDEBAR_SETTINGS,
    g: settings.computeGeometry(settings.DEFAULT_SIDEBAR_SETTINGS),
    guard: (fn: unknown) => fn,
  };
  const props = {
    depth: 0, active: false, selected: false, withDetails: false, label: "Chat", onPress() {}, ctx,
    children: (hovered: boolean) => hovered
      ? HoverActions({ items: [{ id: "archive", icon: "Archive", label: "Archive", onPress() {} }], ctx })
      : null,
  };
  const row = runtime.mount(Row, props);
  const pressable = () => findAll(row.tree(), el => typeName(el) === "Pressable")[0];
  const archiveVisible = () => findAll(row.tree(), el => typeName(el) === "HoverButton" && el.props.icon === "Archive").length > 0;
  return { row, props, pressable, archiveVisible, cardOpens: () => cardOpens,
    setPointerOver: (value: boolean) => { pointerOver = value; },
    commit: () => { for (const effect of effects.splice(0)) effect(); },
  };
}

test("selecting a row leaves its height and both insets unchanged", () => {
  const h = mountRow();
  for (const [densityPreset, singleHeight, doubleHeight] of [["compact", 32, 50], ["standard", 36, 56], ["relaxed", 40, 60]] as const) {
    for (const withDetails of [false, true]) {
      const prefs = { ...h.props.ctx.settings, densityPreset };
      const ctx = { ...h.props.ctx, settings: prefs, g: settings.computeGeometry(prefs) };
      const props = { ...h.props, ctx, withDetails };
      h.row.update(props);
      const rest = h.pressable().props.style({ pressed: false });
      h.row.update({ ...props, selected: true });
      const selected = h.pressable().props.style({ pressed: false });
      assert.equal(rest.height, withDetails ? doubleHeight : singleHeight);
      assert.equal(rest.borderWidth, 0);
      assert.equal(selected.borderWidth, 1);
      assert.equal(rest.paddingRight, trailingLayout.ROW_TRAILING_INSET);
      assert.equal(selected.paddingLeft + selected.borderWidth, rest.paddingLeft);
      assert.equal(selected.paddingRight + selected.borderWidth, rest.paddingRight);
      assert.equal(selected.paddingVertical + selected.borderWidth, rest.paddingVertical);
      assert.equal(selected.height, rest.height);
    }
  }
});

test("archive appears on pointer move inside a replacement row without leave/re-enter", () => {
  const h = mountRow();
  assert.equal(h.archiveVisible(), false);
  // After archiving the preceding row, React may miss the synthetic pointerenter.
  // The pointer can still move inside the row now beneath it.
  h.pressable().props.onPointerMove?.({ nativeEvent: { pointerType: "mouse" } });
  assert.equal(h.archiveVisible(), true);
  assert.equal(h.cardOpens(), 1);
  h.pressable().props.onPointerMove?.({ nativeEvent: { pointerType: "mouse" } });
  assert.equal(h.cardOpens(), 1, "moving between child controls must not restart the hover-card timer");
  h.pressable().props.onPointerLeave();
  assert.equal(h.archiveVisible(), false);
});

test("archive appears when the row mounts beneath a stationary pointer", () => {
  const h = mountRow();
  h.setPointerOver(true);
  h.commit();
  assert.equal(h.archiveVisible(), true, "no pointer event is needed to discover browser hover");
  assert.equal(h.cardOpens(), 0, "layout changes must not open a details card unexpectedly");
});

test("rerender and layout resync hover without pointer leave/re-enter", () => {
  const h = mountRow();
  h.commit();
  h.setPointerOver(true);
  h.row.update(h.props);
  h.commit();
  assert.equal(h.archiveVisible(), true);
  h.setPointerOver(false);
  h.pressable().props.onLayout?.();
  assert.equal(h.archiveVisible(), false);
  h.setPointerOver(true);
  h.pressable().props.onLayout?.();
  assert.equal(h.archiveVisible(), true);
});

test("native refs are not queried for browser hover", () => {
  const native = loadClient("client/web.ts", [], {
    modules: { "react-native": { Platform: { OS: "ios" } } },
  });
  assert.equal(native.pointerHoverState({ matches() { throw new Error("DOM queried on native"); } }), null);
  assert.equal(web.pointerHoverState(null), null);
  assert.equal(web.pointerHoverState({}), null);
});

test("touch movement does not reveal mouse-only hover actions", () => {
  const h = mountRow();
  h.pressable().props.onPointerEnter({ nativeEvent: { pointerType: "touch" } });
  h.pressable().props.onPointerMove?.({ nativeEvent: { pointerType: "touch" } });
  assert.equal(h.archiveVisible(), false);
  assert.equal(h.cardOpens(), 0);
});

test("ordinary row entry shows archive and row exit hides it", () => {
  const h = mountRow();
  h.pressable().props.onPointerEnter({ nativeEvent: { pointerType: "mouse" } });
  assert.equal(h.archiveVisible(), true);
  h.pressable().props.onPointerLeave();
  assert.equal(h.archiveVisible(), false);
});
