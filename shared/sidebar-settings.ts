import { z } from "zod";
import { defineSettings } from "@getpaseo/plugin";
import { hostAppearanceEntrySchema } from "./host-appearance";
import { rowDisplaySchema } from "./row-display";

export type DensityPreset = "compact" | "standard" | "relaxed";
/** Layout controls where the selected row details appear; quiet keeps them in the hover card. */
export type RowLayout = "quiet" | "single" | "two-line";
export type WorktreeBadgeMode = "full" | "icon" | "hidden";
export type SelectionStyle = "accent-bar" | "accent-fill" | "neutral";
export type SidebarSortMode = "last_prompt" | "last_activity" | "manual";
export const SIDEBAR_GROUPINGS = ["status", "project", "host"] as const;
export type SidebarGrouping = (typeof SIDEBAR_GROUPINGS)[number];
/** Where quiet top-level sessions fold into an "Older" group: General only, every project, or nowhere. */
export type OlderSessionsScope = "general" | "all" | "off";

/** The scope in effect: with General hidden, "General only" folds nothing shown, so it is Off. */
export function effectiveOlderScope(settings: { olderSessions: OlderSessionsScope; showGeneral: boolean }): OlderSessionsScope {
  return !settings.showGeneral && settings.olderSessions === "general" ? "off" : settings.olderSessions;
}

export interface DensityValues {
  readonly indentStep: number;
  readonly maxIndentDepth: number;
  readonly rowMinHeight: number;
  readonly rowPaddingY: number;
  readonly rowGap: number;
  readonly sectionHeaderGap: number;
  readonly sectionGap: number;
  readonly titleFontSize: number;
}

/** Spacing and type size come from the density preset; there are no separate knobs for them. */
export const DENSITY_PRESETS: Record<DensityPreset, DensityValues> = {
  compact: {
    indentStep: 16,
    maxIndentDepth: 4,
    rowMinHeight: 32,
    rowPaddingY: 5,
    rowGap: 2,
    sectionHeaderGap: 2,
    sectionGap: 2,
    titleFontSize: 13,
  },
  standard: {
    indentStep: 22,
    maxIndentDepth: 5,
    rowMinHeight: 36,
    rowPaddingY: 7,
    rowGap: 2,
    sectionHeaderGap: 3,
    sectionGap: 4,
    titleFontSize: 14,
  },
  relaxed: {
    indentStep: 24,
    maxIndentDepth: 6,
    rowMinHeight: 40,
    rowPaddingY: 9,
    rowGap: 4,
    sectionHeaderGap: 4,
    sectionGap: 6,
    titleFontSize: 14,
  },
};

export const SIDEBAR_LIMITS = {
  maxRunningRows: { min: 1, max: 10, step: 1 },
  olderAfterDays: { min: 1, max: 60, step: 1 },
} as const;

/** Hover buttons a row can show, in the order they appear; `hoverActions` picks which. */
export const HOVER_ACTIONS = ["level-pin", "rename", "ai-retitle", "copy-ref", "copy-path", "archive"] as const;
export type HoverAction = (typeof HOVER_ACTIONS)[number];
const isHoverAction = (value: unknown): value is HoverAction => (HOVER_ACTIONS as readonly unknown[]).includes(value);

const sidebarSettingsValues = z.object({
  // "custom" (before 0.10.0, with its own spacing values) reads as compact; those values are ignored.
  densityPreset: z
    .preprocess((value) => (value === "custom" ? "compact" : value), z.enum(["compact", "standard", "relaxed"]))
    .default("compact"),
  rowLayout: z.enum(["quiet", "single", "two-line"]).default("two-line"),
  rowDisplay: rowDisplaySchema.prefault({}),
  worktreeBadgeMode: z.enum(["full", "icon", "hidden"]).default("full"),
  selectionStyle: z.enum(["accent-bar", "accent-fill", "neutral"]).default("accent-bar"),
  boldActiveTitle: z.boolean().default(true),
  keepActiveVisibleWhenCollapsed: z.boolean().default(true),
  defaultCollapseSubagents: z.boolean().default(true),
  sortMode: z.enum(["last_prompt", "last_activity", "manual"]).default("last_prompt"),
  grouping: z.enum(SIDEBAR_GROUPINGS).default("status"),
  showEmptyProjects: z.boolean().default(false),
  collapsedHostIds: z.array(z.string()).default([]),
  /** Empty means all configured hosts; independent of grouping and section collapse. */
  hostFilters: z.array(z.string()).default([]),
  hostOrder: z.array(z.string()).default([]),
  hostAppearance: z.record(z.string(), hostAppearanceEntrySchema).default({}),
  showPinnedSection: z.boolean().default(true),
  /** The General project for chats outside any project (~/.paseo-chat). Off: not shown, folder not created. */
  showGeneral: z.boolean().default(true),
  /** In Project grouping, show pinned chats only in the pinned section rather than also under their project. */
  pinnedLeaveProject: z.boolean().default(true),
  showRunningItems: z.boolean().default(true),
  maxRunningRows: z.number().int().min(SIDEBAR_LIMITS.maxRunningRows.min).max(SIDEBAR_LIMITS.maxRunningRows.max).default(4),
  olderSessions: z.enum(["general", "all", "off"]).default("general"),
  olderAfterDays: z.number().int().min(SIDEBAR_LIMITS.olderAfterDays.min).max(SIDEBAR_LIMITS.olderAfterDays.max).default(7),
  // Saved lists may name buttons that are gone ("panes", before 0.10.0); those are dropped.
  hoverActions: z
    .preprocess((value) => (Array.isArray(value) ? value.filter(isHoverAction) : value), z.array(z.enum(HOVER_ACTIONS)))
    .default(["level-pin", "rename", "archive"]),
});

// Before rowDisplay existed, quiet was the default and many saved documents still carry it.
// Start those layouts with visible details once; a new explicit choice of quiet remains quiet.
export const sidebarSettingsSchema = z.preprocess((value) => {
  if (typeof value === "object" && value !== null && "rowLayout" in value && value.rowLayout === "quiet" && !("rowDisplay" in value)) {
    return { ...value, rowLayout: "two-line" };
  }
  return value;
}, sidebarSettingsValues);

export type SidebarSettings = z.infer<typeof sidebarSettingsSchema>;

export const DEFAULT_SIDEBAR_SETTINGS: SidebarSettings = sidebarSettingsSchema.parse({});

export function isHostSectionExpanded(grouping: SidebarGrouping, collapsedHostIds: readonly string[], hostId: string): boolean {
  return grouping !== "host" || !collapsedHostIds.includes(hostId);
}

export function toggleHostSection(settings: SidebarSettings, hostId: string): string[] {
  const { collapsedHostIds } = settings;
  return collapsedHostIds.includes(hostId)
    ? collapsedHostIds.filter((id) => id !== hostId)
    : [...collapsedHostIds, hostId];
}

export const sidebarSettings = defineSettings({
  id: "sidebar",
  scope: "host",
  version: 1,
  schema: sidebarSettingsSchema,
});

export function patchSidebarSetting<K extends keyof SidebarSettings>(
  current: SidebarSettings,
  key: K,
  value: SidebarSettings[K],
): SidebarSettings {
  return { ...current, [key]: value };
}

export interface SidebarGeometry {
  readonly titleLine: number;
  readonly titleFontSize: number;
  readonly rowMinHeight: number;
  readonly rowPaddingY: number;
  readonly rowGap: number;
  readonly lineGap: number;
  readonly sectionHeaderGap: number;
  readonly sectionGap: number;
  readonly projectHeaderHeight: number;
  readonly indentStep: number;
  readonly maxIndentDepth: number;
  readonly x0: number;
  readonly elbowY: number;
  clampedDepth(depth: number): number;
  connectorX(column: number): number;
  slotX(depth: number): number;
}

export function computeGeometry(settings: Pick<SidebarSettings, "densityPreset">, projectRail = true): SidebarGeometry {
  const density = DENSITY_PRESETS[settings.densityPreset] ?? DENSITY_PRESETS.compact;
  // The status mark and descendant capsule are 20 px tall in every density.
  const titleLine = Math.max(20, density.titleFontSize + 6);
  const lineGap = density.rowPaddingY <= 5 ? 2 : 4;
  const x0 = 16;
  const elbowY = density.rowPaddingY + titleLine / 2;
  const maxIndentDepth = density.maxIndentDepth;
  const indentStep = density.indentStep;
  const railOffset = projectRail ? 0 : indentStep;

  const clampedDepth = (depth: number) => Math.max(0, Math.min(depth, maxIndentDepth));
  // Columns: 0 is the project chevron center (x0); c >= 1 aligns under depth c-1's leading slot.
  // Depth is capped at maxIndentDepth, so valid connector columns run 0..maxIndentDepth.
  const connectorX = (column: number) => x0 + Math.max(0, Math.min(column, maxIndentDepth)) * indentStep - railOffset;
  // Leading 16px slot at `depth`: its center lands on column `clampedDepth(depth) + 1`,
  // except when already clamped beyond maxIndentDepth where it stays at maxIndentDepth's slot.
  const slotX = (depth: number) => x0 + (clampedDepth(depth) + 1) * indentStep - 8 - railOffset;

  return {
    titleLine,
    titleFontSize: density.titleFontSize,
    rowMinHeight: density.rowMinHeight,
    rowPaddingY: density.rowPaddingY,
    rowGap: density.rowGap,
    lineGap,
    sectionHeaderGap: density.sectionHeaderGap,
    sectionGap: density.sectionGap,
    // Desktop project headings are shorter than chat rows, but still fit their 24 px actions.
    projectHeaderHeight: Math.max(24, density.rowMinHeight - 8),
    indentStep,
    maxIndentDepth,
    x0,
    elbowY,
    clampedDepth,
    connectorX,
    slotX,
  };
}
