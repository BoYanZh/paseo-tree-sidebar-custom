import type { SidebarSettings } from "../../shared/sidebar-settings";

// Measured from the right edge of both project headings and session rows.
export const ROW_TRAILING_INSET = 10;
export const ROW_TRAILING_GAP = 6;
// Leave room for localized ages (e.g. “59分钟”), not just the English short forms.
const timeSlot = { width: 42, flexShrink: 0 } as const;
const diffSlot = { width: 88, flexShrink: 0 } as const;
// When trailing details are turned off, reserve only the space the project action needs.
const buttonSlot = { width: 24, flexShrink: 0 } as const;
export const ROW_HOST_SLOT = { width: 68, flexShrink: 0 } as const;

export function rowTrailingSlot(settings: SidebarSettings) {
  if (settings.rowDisplay.trailing === "activity") return timeSlot;
  if (settings.rowDisplay.trailing === "diff" && settings.rowLayout !== "quiet") return diffSlot;
  return buttonSlot;
}
