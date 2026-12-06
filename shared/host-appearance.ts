import { z } from "zod";

export const HOST_ICONS = [
  "server",
  "laptop",
  "desktop",
  "mini",
  "workstation",
  "cloud",
  "container",
  "board",
  "terminal",
] as const;

export type HostIcon = (typeof HOST_ICONS)[number];

export const DEFAULT_HOST_ICON: HostIcon = "server";

/** Maps Paseo's host icon IDs to the exact Lucide icon names rendered by Paseo's HostIconGlyph. */
export const HOST_ICON_LUCIDE: Record<HostIcon, string> = {
  server: "Server",
  laptop: "Laptop",
  desktop: "Monitor",
  mini: "Computer",
  workstation: "PcCase",
  cloud: "Cloud",
  container: "Container",
  board: "Cpu",
  terminal: "Terminal",
};

export const IDENTITY_COLOR_NAMES = [
  "violet",
  "sky",
  "emerald",
  "orange",
  "pink",
  "indigo",
  "teal",
  "red",
  "amber",
  "blue",
] as const;

export type IdentityColorName = (typeof IDENTITY_COLOR_NAMES)[number];

export type HostColor = "none" | IdentityColorName;

export const HOST_COLORS: readonly HostColor[] = ["none", ...IDENTITY_COLOR_NAMES];

export const DEFAULT_HOST_COLOR: HostColor = "none";

/** Paseo's identity swatch colors (`packages/app/src/styles/identity-colors.ts`). */
const IDENTITY_SWATCH: Record<IdentityColorName, string> = {
  violet: "#7a6aa8",
  sky: "#3d7ea6",
  emerald: "#388068",
  orange: "#a4673a",
  pink: "#b05c80",
  indigo: "#6a70b8",
  teal: "#368080",
  red: "#b06260",
  amber: "#8f7838",
  blue: "#5179b0",
};

/** Paseo's scheme-aware foreground colors for host glyphs on light/dark sidebars. */
const IDENTITY_FOREGROUND_LIGHT: Record<IdentityColorName, string> = {
  violet: "#6d49b5",
  sky: "#3d6985",
  emerald: "#3e6e5d",
  orange: "#845838",
  pink: "#974168",
  indigo: "#5251c2",
  teal: "#3e6d6c",
  red: "#9c4243",
  amber: "#716239",
  blue: "#39649e",
};

const IDENTITY_FOREGROUND_DARK: Record<IdentityColorName, string> = {
  violet: "#a392d5",
  sky: "#6aa6ce",
  emerald: "#6cae96",
  orange: "#cc8f64",
  pink: "#d87da3",
  indigo: "#9299d5",
  teal: "#6cacab",
  red: "#d88381",
  amber: "#b29d64",
  blue: "#7ba1d5",
};

export function hostColorSwatch(color: HostColor): string | null {
  return color === "none" ? null : IDENTITY_SWATCH[color];
}

export function hostColorForeground(color: HostColor, appearance: "light" | "dark"): string | null {
  if (color === "none") return null;
  return appearance === "light" ? IDENTITY_FOREGROUND_LIGHT[color] : IDENTITY_FOREGROUND_DARK[color];
}

export const hostAppearanceEntrySchema = z.object({
  icon: z.enum(HOST_ICONS).optional(),
  color: z.enum(["none", ...IDENTITY_COLOR_NAMES]).optional(),
});

export type HostAppearanceEntry = z.infer<typeof hostAppearanceEntrySchema>;

export interface ResolvedHostAppearance {
  readonly icon: HostIcon;
  readonly color: HostColor;
}

export function resolveHostAppearance(
  map: Readonly<Record<string, HostAppearanceEntry>> | undefined,
  hostId: string,
): ResolvedHostAppearance {
  const entry = map?.[hostId];
  return {
    icon: entry?.icon ?? DEFAULT_HOST_ICON,
    color: entry?.color ?? DEFAULT_HOST_COLOR,
  };
}

/** Updates one host's appearance and drops default-only entries so settings stay minimal. */
export function updateHostAppearanceMap(
  current: Readonly<Record<string, HostAppearanceEntry>>,
  hostId: string,
  next: Partial<ResolvedHostAppearance>,
): Record<string, HostAppearanceEntry> {
  const merged = {
    ...resolveHostAppearance(current, hostId),
    ...next,
  };
  const copy: Record<string, HostAppearanceEntry> = { ...current };
  if (merged.icon === DEFAULT_HOST_ICON && merged.color === DEFAULT_HOST_COLOR) {
    delete copy[hostId];
    return copy;
  }
  const entry: HostAppearanceEntry = {};
  if (merged.icon !== DEFAULT_HOST_ICON) entry.icon = merged.icon;
  if (merged.color !== DEFAULT_HOST_COLOR) entry.color = merged.color;
  copy[hostId] = entry;
  return copy;
}
