import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_COLLAPSE_STATE, isGroupOpen, normalizeCollapseState, toggleGroupOpen, toggleProjectPin } from "../shared/sidebar-state.ts";
import * as sidebarState from "../shared/sidebar-state.ts";
import * as visibility from "../client/sidebar-visibility.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";
import { projectOrderKey } from "../shared/project-order.ts";

test("a closed-by-default group opens and closes, and the choice round-trips", () => {
  const opened = toggleGroupOpen(EMPTY_COLLAPSE_STATE, "idle:p");
  assert.equal(isGroupOpen("idle:p", opened), true);
  assert.equal(isGroupOpen("idle:p", EMPTY_COLLAPSE_STATE), false);
  assert.equal(isGroupOpen("idle:p", toggleGroupOpen(opened, "idle:p")), false);
});

test("project pins persist host + root keys independently from chat pins and folds", () => {
  const mac = projectOrderKey("mac", "/repo");
  const devbox = projectOrderKey("devbox", "/repo");
  const original = { ...EMPTY_COLLAPSE_STATE, levelPins: ["child"], topPins: ["chat"], collapsedProjects: [mac] };
  let state = toggleProjectPin(original, mac);
  state = toggleProjectPin(state, devbox);
  assert.deepEqual(state.projectPins, [mac, devbox]);
  assert.deepEqual(state.topPins, original.topPins);
  assert.deepEqual(state.levelPins, original.levelPins);
  assert.deepEqual(state.collapsedProjects, original.collapsedProjects);
  assert.deepEqual(original.projectPins, []);
  state = toggleProjectPin(state, mac);
  assert.deepEqual(state.projectPins, [devbox]);
  state = toggleProjectPin(state, mac);
  assert.deepEqual(state.projectPins, [devbox, mac], "re-pinning adds the project after existing pins");
  assert.deepEqual(normalizeCollapseState({ ...state, projectPins: ["", mac, mac, devbox] }).projectPins, [mac, devbox]);
});

test("project pin controller saves only project pins, reorders visible peers and rolls back failed saves", async () => {
  const runtime = createReact();
  const mac = projectOrderKey("mac", "/repo");
  const devbox = projectOrderKey("devbox", "/repo");
  const hidden = projectOrderKey("offline", "/repo");
  let state = { ...EMPTY_COLLAPSE_STATE, projectPins: [mac, hidden, devbox], topPins: ["chat"] };
  let failure = false;
  let errors = 0;
  const saved: sidebarState.SidebarCollapseState[] = [];
  const { useSidebarCollapse } = loadClient("client/sidebar/use-sidebar-prefs.ts", [], {
    react: runtime.react,
    modules: {
      "../../shared/sidebar-state": sidebarState,
      "../sidebar-visibility": visibility,
      "@getpaseo/plugin/client": {
        useRpc: (rpc: unknown) => rpc === sidebarState.getSidebarState ? () => Promise.resolve(state) : (next: typeof state) => {
          saved.push(next);
          return failure ? Promise.reject(new Error("save failed")) : Promise.resolve(next);
        },
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ error: () => { errors++; } }) },
      "@tanstack/react-query": {
        useQuery: () => ({ data: state }),
        useQueryClient: () => ({ getQueryData: () => state, setQueryData: (_key: unknown, next: typeof state) => { state = next; } }),
      },
    },
  });
  const controller = runtime.mount(() => useSidebarCollapse(true), undefined).tree();
  controller.reorderProjectPins([devbox, mac]);
  assert.deepEqual(state.projectPins, [devbox, hidden, mac], "hidden pins keep their slots");
  assert.deepEqual(state.topPins, ["chat"]);
  assert.equal(saved.length, 1);
  controller.toggleProjectPin(mac);
  assert.deepEqual(state.projectPins, [devbox, hidden]);
  const previous = state;
  failure = true;
  controller.toggleProjectPin(devbox);
  assert.deepEqual(state.projectPins, [hidden], "pin updates optimistically");
  await Promise.resolve();
  assert.equal(state, previous, "a failed save restores the previous pin order");
  assert.equal(errors, 1);
});
