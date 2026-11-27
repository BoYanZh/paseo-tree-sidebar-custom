import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { adoptLegacyFile, dataFile, legacyDataFiles } from "./core/data-dir.ts";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  EMPTY_COLLAPSE_STATE,
  SidebarCollapseStateSchema,
  getSidebarState,
  normalizeCollapseState,
  setSidebarState,
  type SidebarCollapseState,
} from "../shared/sidebar-state";

const DEFAULT_FILE = dataFile("sidebar-state.json");

export interface SidebarStateStore {
  read(): Promise<SidebarCollapseState>;
  write(next: SidebarCollapseState): Promise<SidebarCollapseState>;
}

/** `legacy`: files from the plugin's earlier names, adopted when `filePath` does not exist yet. */
export function createSidebarStateStore(
  filePath = DEFAULT_FILE,
  legacy: readonly string[] = filePath === DEFAULT_FILE ? legacyDataFiles("sidebar-state.json") : [],
): SidebarStateStore {
  let writes = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let adopted: Promise<void> | undefined;

  // Adopt an earlier name's file before the first read or write, so a write cannot shadow it.
  const adopt = () => (adopted ??= adoptLegacyFile(filePath, legacy).catch(() => {}));

  async function read(): Promise<SidebarCollapseState> {
    await adopt();
    try {
      const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      const parsed = SidebarCollapseStateSchema.safeParse(raw);
      return parsed.success ? normalizeCollapseState(parsed.data) : EMPTY_COLLAPSE_STATE;
    } catch {
      return EMPTY_COLLAPSE_STATE;
    }
  }

  async function writeNow(next: SidebarCollapseState): Promise<SidebarCollapseState> {
    await adopt();
    const normalized = normalizeCollapseState(next);
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${++writes}.tmp`;
    await writeFile(tmp, JSON.stringify(normalized, null, 2));
    await rename(tmp, filePath);
    return normalized;
  }

  function write(next: SidebarCollapseState): Promise<SidebarCollapseState> {
    const op = queue.then(() => writeNow(next));
    queue = op.catch(() => {});
    return op;
  }

  return { read, write };
}

export function registerSidebarState(server: PluginServerContext, filePath = DEFAULT_FILE) {
  const store = createSidebarStateStore(filePath);
  server.handle(getSidebarState, async () => store.read());
  server.handle(setSidebarState, async (input) => store.write(input));
}
