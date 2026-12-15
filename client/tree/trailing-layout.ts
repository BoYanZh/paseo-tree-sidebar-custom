import type { SidebarSettings } from "../../shared/sidebar-settings";

// Measured from the right edge of both project headings and session rows.
export const ROW_TRAILING_INSET = 10;
export const ROW_TRAILING_GAP = 6;
const compactTimeSlot = { width: 34, flexShrink: 0 } as const;
// Localized unit labels can be wider than the English short forms (e.g. “59分钟”).
const localizedTimeSlot = { width: 42, flexShrink: 0 } as const;
const diffSlot = { width: 88, flexShrink: 0 } as const;
// When trailing details are turned off, reserve only the space the project action needs.
const buttonSlot = { width: 24, flexShrink: 0 } as const;

export function rowTrailingSlot(settings: SidebarSettings, locale: string) {
  if (settings.rowDisplay.trailing === "activity") return /^en(?:-|$)/i.test(locale) ? compactTimeSlot : localizedTimeSlot;
  if (settings.rowDisplay.trailing === "diff" && settings.rowLayout !== "quiet") return diffSlot;
  return buttonSlot;
}
