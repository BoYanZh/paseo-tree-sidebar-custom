import { z } from "zod";
import { defineSettings } from "@getpaseo/plugin";

export type DensityPreset = "compact" | "standard" | "relaxed" | "custom";
export type WorktreeBadgeMode = "full" | "icon" | "hidden";
export type SelectionStyle = "accent-bar" | "accent-fill" | "neutral";
export type SidebarSortMode = "last_prompt" | "last_activity" | "manual";

export interface DensityValues {
  readonly indentStep: number;
  readonly maxIndentDepth: number;
  readonly rowMinHeight: number;
  readonly rowPaddingY: number;
  readonly rowGap: number;
  readonly projectGapBelow: number;
  readonly projectBlockGap: number;
  readonly titleFontSize: number;
}

export const DENSITY_PRESETS: Record<Exclude<DensityPreset, "custom">, DensityValues> = {
  compact: {
    indentStep: 16,
    maxIndentDepth: 4,
    rowMinHeight: 32,
    rowPaddingY: 5,
    rowGap: 2,
    projectGapBelow: 2,
    projectBlockGap: 8,
    titleFontSize: 13,
  },
  standard: {
    indentStep: 22,
    maxIndentDepth: 5,
    rowMinHeight: 36,
    rowPaddingY: 7,
    rowGap: 2,
    projectGapBelow: 4,
    projectBlockGap: 12,
    titleFontSize: 14,
  },
  relaxed: {
    indentStep: 24,
    maxIndentDepth: 6,
    rowMinHeight: 40,
    rowPaddingY: 9,
    rowGap: 4,
    projectGapBelow: 6,
    projectBlockGap: 14,
    titleFontSize: 14,
  },
};

export const SIDEBAR_LIMITS = {
  indentStep: { min: 10, max: 28, step: 2 },
  maxIndentDepth: { min: 1, max: 8, step: 1 },
  rowMinHeight: { min: 26, max: 44, step: 2 },
  rowPaddingY: { min: 2, max: 12, step: 1 },
  rowGap: { min: 0, max: 8, step: 1 },
  projectGapBelow: { min: 0, max: 12, step: 1 },
  projectBlockGap: { min: 4, max: 20, step: 2 },
  titleFontSize: { min: 11, max: 16, step: 1 },
  maxRunningRows: { min: 1, max: 10, step: 1 },
} as const;

/** Hover buttons a row can show, in the order they appear; `hoverActions` picks which. */
export const HOVER_ACTIONS = ["level-pin", "panes", "rename", "ai-retitle", "copy-ref", "copy-path", "archive"] as const;
export type HoverAction = (typeof HOVER_ACTIONS)[number];

export const sidebarSettingsSchema = z.object({
  densityPreset: z.enum(["compact", "standard", "relaxed", "custom"]).default("compact"),
  indentStep: z.number().int().min(SIDEBAR_LIMITS.indentStep.min).max(SIDEBAR_LIMITS.indentStep.max).default(DENSITY_PRESETS.compact.indentStep),
  maxIndentDepth: z.number().int().min(SIDEBAR_LIMITS.maxIndentDepth.min).max(SIDEBAR_LIMITS.maxIndentDepth.max).default(DENSITY_PRESETS.compact.maxIndentDepth),
  rowMinHeight: z.number().int().min(SIDEBAR_LIMITS.rowMinHeight.min).max(SIDEBAR_LIMITS.rowMinHeight.max).default(DENSITY_PRESETS.compact.rowMinHeight),
  rowPaddingY: z.number().int().min(SIDEBAR_LIMITS.rowPaddingY.min).max(SIDEBAR_LIMITS.rowPaddingY.max).default(DENSITY_PRESETS.compact.rowPaddingY),
  rowGap: z.number().int().min(SIDEBAR_LIMITS.rowGap.min).max(SIDEBAR_LIMITS.rowGap.max).default(DENSITY_PRESETS.compact.rowGap),
  projectGapBelow: z.number().int().min(SIDEBAR_LIMITS.projectGapBelow.min).max(SIDEBAR_LIMITS.projectGapBelow.max).default(DENSITY_PRESETS.compact.projectGapBelow),
  projectBlockGap: z.number().int().min(SIDEBAR_LIMITS.projectBlockGap.min).max(SIDEBAR_LIMITS.projectBlockGap.max).default(DENSITY_PRESETS.compact.projectBlockGap),
  titleFontSize: z.number().int().min(SIDEBAR_LIMITS.titleFontSize.min).max(SIDEBAR_LIMITS.titleFontSize.max).default(DENSITY_PRESETS.compact.titleFontSize),
  worktreeBadgeMode: z.enum(["full", "icon", "hidden"]).default("full"),
  selectionStyle: z.enum(["accent-bar", "accent-fill", "neutral"]).default("accent-bar"),
  boldActiveTitle: z.boolean().default(true),
  keepActiveVisibleWhenCollapsed: z.boolean().default(true),
  defaultCollapseSubagents: z.boolean().default(true),
  sortMode: z.enum(["last_prompt", "last_activity", "manual"]).default("last_prompt"),
  showHostHeaders: z.boolean().default(false),
  showPinnedSection: z.boolean().default(true),
  /** A project's top row pinned to the pinned section leaves the project (nested rows stay put). */
  pinnedLeaveProject: z.boolean().default(true),
  showRunningItems: z.boolean().default(true),
  maxRunningRows: z.number().int().min(SIDEBAR_LIMITS.maxRunningRows.min).max(SIDEBAR_LIMITS.maxRunningRows.max).default(4),
  hoverActions: z.array(z.enum(HOVER_ACTIONS)).default(["level-pin", "panes", "rename", "archive"]),
});

export type SidebarSettings = z.infer<typeof sidebarSettingsSchema>;

export const DEFAULT_SIDEBAR_SETTINGS: SidebarSettings = sidebarSettingsSchema.parse({});

export const sidebarSettings = defineSettings({
  id: "sidebar",
  scope: "host",
  version: 1,
  schema: sidebarSettingsSchema,
});

const DENSITY_KEYS: readonly (keyof DensityValues)[] = [
  "indentStep",
  "maxIndentDepth",
  "rowMinHeight",
  "rowPaddingY",
  "rowGap",
  "projectGapBelow",
  "projectBlockGap",
  "titleFontSize",
];

export function detectDensityPreset(values: DensityValues): DensityPreset {
  for (const name of ["compact", "standard", "relaxed"] as const) {
    const preset = DENSITY_PRESETS[name];
    if (DENSITY_KEYS.every((k) => values[k] === preset[k])) return name;
  }
  return "custom";
}

export function applyDensityPreset(current: SidebarSettings, preset: DensityPreset): SidebarSettings {
  if (preset === "custom") return { ...current, densityPreset: "custom" };
  return {
    ...current,
    ...DENSITY_PRESETS[preset],
    densityPreset: preset,
  };
}

export function patchSidebarSetting<K extends keyof SidebarSettings>(
  current: SidebarSettings,
  key: K,
  value: SidebarSettings[K],
): SidebarSettings {
  if (key === "densityPreset") {
    return applyDensityPreset(current, value as DensityPreset);
  }
  const next = { ...current, [key]: value };
  if ((DENSITY_KEYS as readonly string[]).includes(key)) {
    next.densityPreset = detectDensityPreset(next);
  }
  return next;
}

export interface SidebarGeometry {
  readonly titleLine: number;
  readonly titleFontSize: number;
  readonly rowMinHeight: number;
  readonly rowPaddingY: number;
  readonly rowGap: number;
  readonly lineGap: number;
  readonly projectGapBelow: number;
  readonly projectBlockGap: number;
  readonly indentStep: number;
  readonly maxIndentDepth: number;
  readonly x0: number;
  readonly elbowY: number;
  clampedDepth(depth: number): number;
  connectorX(column: number): number;
  slotX(depth: number): number;
}

export function computeGeometry(settings: SidebarSettings): SidebarGeometry {
  const titleLine = Math.max(18, settings.titleFontSize + 6);
  const lineGap = settings.rowPaddingY <= 5 ? 2 : 4;
  const x0 = 16;
  const elbowY = settings.rowPaddingY + titleLine / 2;
  const maxIndentDepth = settings.maxIndentDepth;
  const indentStep = settings.indentStep;

  const clampedDepth = (depth: number) => Math.max(0, Math.min(depth, maxIndentDepth));
  // Columns: 0 is the project chevron center (x0); c >= 1 aligns under depth c-1's leading slot.
  // Depth is capped at maxIndentDepth, so valid connector columns run 0..maxIndentDepth.
  const connectorX = (column: number) => x0 + Math.max(0, Math.min(column, maxIndentDepth)) * indentStep;
  // Leading 16px slot at `depth`: its center lands on column `clampedDepth(depth) + 1`,
  // except when already clamped beyond maxIndentDepth where it stays at maxIndentDepth's slot.
  const slotX = (depth: number) => x0 + (clampedDepth(depth) + 1) * indentStep - 8;

  return {
    titleLine,
    titleFontSize: settings.titleFontSize,
    rowMinHeight: settings.rowMinHeight,
    rowPaddingY: settings.rowPaddingY,
    rowGap: settings.rowGap,
    lineGap,
    projectGapBelow: settings.projectGapBelow,
    projectBlockGap: settings.projectBlockGap,
    indentStep,
    maxIndentDepth,
    x0,
    elbowY,
    clampedDepth,
    connectorX,
    slotX,
  };
}
