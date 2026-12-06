import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_HOST_COLOR,
  DEFAULT_HOST_ICON,
  HOST_COLORS,
  HOST_ICONS,
  HOST_ICON_LUCIDE,
  hostColorForeground,
  hostColorSwatch,
  resolveHostAppearance,
  updateHostAppearanceMap,
} from "../shared/host-appearance.ts";
import { sidebarSettingsSchema } from "../shared/sidebar-settings.ts";

test("host appearance defaults to server/none and resolves saved overrides", () => {
  const settings = sidebarSettingsSchema.parse({});
  assert.deepEqual(settings.hostAppearance, {});
  assert.deepEqual(resolveHostAppearance(settings.hostAppearance, "mac"), {
    icon: DEFAULT_HOST_ICON,
    color: DEFAULT_HOST_COLOR,
  });

  const parsed = sidebarSettingsSchema.parse({
    hostAppearance: {
      mac: { icon: "laptop", color: "teal" },
      linux: { color: "orange" },
    },
  });
  assert.deepEqual(resolveHostAppearance(parsed.hostAppearance, "mac"), { icon: "laptop", color: "teal" });
  assert.deepEqual(resolveHostAppearance(parsed.hostAppearance, "linux"), { icon: "server", color: "orange" });
});

test("updateHostAppearanceMap preserves other hosts and drops entries reset to default", () => {
  const step1 = updateHostAppearanceMap({}, "mac", { icon: "laptop" });
  assert.deepEqual(step1, { mac: { icon: "laptop" } });

  const step2 = updateHostAppearanceMap(step1, "mac", { color: "sky" });
  assert.deepEqual(step2, { mac: { icon: "laptop", color: "sky" } });

  const step3 = updateHostAppearanceMap(step2, "box", { icon: "workstation", color: "emerald" });
  assert.deepEqual(step3, {
    mac: { icon: "laptop", color: "sky" },
    box: { icon: "workstation", color: "emerald" },
  });

  const resetMac = updateHostAppearanceMap(step3, "mac", { icon: "server", color: "none" });
  assert.deepEqual(resetMac, { box: { icon: "workstation", color: "emerald" } });
});

test("every host icon maps to a Lucide icon and every non-none color has light/dark foregrounds", () => {
  for (const icon of HOST_ICONS) {
    assert.ok(HOST_ICON_LUCIDE[icon].length > 0);
  }
  assert.equal(hostColorSwatch("none"), null);
  assert.equal(hostColorForeground("none", "light"), null);
  assert.equal(hostColorForeground("none", "dark"), null);

  for (const color of HOST_COLORS) {
    if (color === "none") continue;
    assert.match(hostColorSwatch(color) ?? "", /^#[0-9a-f]{6}$/);
    assert.match(hostColorForeground(color, "light") ?? "", /^#[0-9a-f]{6}$/);
    assert.match(hostColorForeground(color, "dark") ?? "", /^#[0-9a-f]{6}$/);
  }
});
