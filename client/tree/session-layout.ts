import type { SidebarGeometry } from "../../shared/sidebar-settings";

export const SESSION_DETAIL_HEIGHT = 16;

/** The second line is reserved even when a session has no metadata. */
export function sessionRowFrame(g: SidebarGeometry, withDetails: boolean, borderWidth: number) {
  return {
    height: g.rowMinHeight + (withDetails ? g.lineGap + SESSION_DETAIL_HEIGHT : 0),
    // The border uses the padding budget rather than moving the content.
    paddingVertical: g.rowPaddingY - borderWidth,
  };
}

export const sessionDetailLine = {
  height: SESSION_DETAIL_HEIGHT,
  minWidth: 0,
  flexDirection: "row",
  alignItems: "center",
  gap: 5,
} as const;
