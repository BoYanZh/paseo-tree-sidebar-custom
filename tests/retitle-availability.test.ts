import assert from "node:assert/strict";
import test from "node:test";
import { titlePluginEnabled } from "../server/retitle.ts";

test("titlePluginEnabled needs plugins on and an enabled Custom Title entry", () => {
  const entry = { source: "directory", path: "/home/u/Projects/paseo-custom-title", enabled: true };
  assert.equal(titlePluginEnabled({ pluginsEnabled: true, plugins: { "paseo-custom-title": entry } }), true);
  assert.equal(titlePluginEnabled({ pluginsEnabled: false, plugins: { "paseo-custom-title": entry } }), false);
  assert.equal(titlePluginEnabled({ plugins: { "paseo-custom-title": entry } }), false);
  assert.equal(
    titlePluginEnabled({ pluginsEnabled: true, plugins: { "paseo-custom-title": { ...entry, enabled: false } } }),
    false,
  );
  assert.equal(titlePluginEnabled({ pluginsEnabled: true, plugins: { "tree-sidebar": { enabled: true } } }), false);
  assert.equal(titlePluginEnabled({ pluginsEnabled: true, plugins: {} }), false);
  assert.equal(titlePluginEnabled(null), false);
  assert.equal(titlePluginEnabled("nope"), false);
});

test("titlePluginEnabled recognises Custom Title installed under another id", () => {
  assert.equal(
    titlePluginEnabled({
      pluginsEnabled: true,
      plugins: { "my-titles": { source: "git:https://github.com/NightWatcher314/paseo-custom-title.git" } },
    }),
    true,
  );
});
