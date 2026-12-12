import { Platform } from "react-native";

/** Read the browser's current hover state after a row mounts or moves under a resting pointer.
 * Native refs have no DOM hover state; leave their pointer-event state alone. */
export function pointerHoverState(node: unknown): boolean | null {
  if (Platform.OS !== "web") return null;
  const element = node as { matches?: (selector: string) => boolean } | null;
  return typeof element?.matches === "function" ? element.matches(":hover") : null;
}
