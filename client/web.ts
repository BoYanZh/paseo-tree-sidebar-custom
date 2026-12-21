import { Platform } from "react-native";

/** Read the browser's current hover state after a row mounts or moves under a resting pointer.
 * Native refs have no DOM hover state; leave their pointer-event state alone. */
export function pointerHoverState(node: unknown): boolean | null {
  if (Platform.OS !== "web") return null;
  const element = node as { matches?: (selector: string) => boolean } | null;
  return typeof element?.matches === "function" ? element.matches(":hover") : null;
}

interface WebFile {
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface WebFileInput {
  type: string;
  accept: string;
  files?: ArrayLike<WebFile> | null;
  onchange: (() => void) | null;
  oncancel?: (() => void) | null;
  click(): void;
}

function bytesToBase64(bytes: Uint8Array): string {
  const btoaFn = (globalThis as { btoa?: (s: string) => string }).btoa;
  if (typeof btoaFn !== "function") throw new Error("Base64 encoding is unavailable.");
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoaFn(binary);
}

/**
 * Opens a browser file picker for a square project icon image and returns its raw base64 bytes.
 * Returns null if cancelled or outside web. Rejects if the file exceeds `maxBytes`.
 */
export function pickProjectIconBase64(maxBytes: number): Promise<string | null> {
  if (Platform.OS !== "web") return Promise.resolve(null);
  const doc = (globalThis as { document?: { createElement(tag: string): WebFileInput } }).document;
  if (!doc) return Promise.resolve(null);
  return new Promise<string | null>((resolve, reject) => {
    const input = doc.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/webp,image/x-icon,.ico";
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      if (file.size === 0 || file.size > maxBytes) {
        if (!settled) {
          settled = true;
          reject(new Error("Icon must be 512 KB or smaller"));
        }
        return;
      }
      file.arrayBuffer()
        .then((buf) => finish(bytesToBase64(new Uint8Array(buf))))
        .catch((error: unknown) => {
          if (!settled) {
            settled = true;
            reject(error);
          }
        });
    };
    input.oncancel = () => finish(null);
    input.click();
  });
}
