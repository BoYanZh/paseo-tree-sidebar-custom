// Where the plugin keeps its own files: beside the daemon's data, so a second daemon home keeps
// its own. The folder follows the plugin's name; files from its earlier names are adopted once.
import { access, copyFile, link, mkdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** This plugin's folder under the Paseo home. */
export const DATA_DIR_NAME = "tree-sidebar-custom";
/** Earlier names, newest first: the plugin was "atrium", and before that "nested-agents". */
export const LEGACY_DIR_NAMES = ["tree-sidebar", "atrium", "nested-agents"] as const;

/** Read when called, so a test (or a second daemon home) can set PASEO_HOME first. */
export function paseoHome(): string {
  return process.env.PASEO_HOME ?? join(homedir(), ".paseo");
}

export function dataFile(name: string): string {
  return join(paseoHome(), DATA_DIR_NAME, name);
}

export function legacyDataFiles(name: string): string[] {
  return LEGACY_DIR_NAMES.map((dir) => join(paseoHome(), dir, name));
}

/**
 * When `file` is absent, copies the first legacy file that exists into its place. The copy is
 * published with a hard link, so a reader never sees half a file and a concurrent writer that got
 * there first wins. The legacy file stays where it was.
 */
export async function adoptLegacyFile(file: string, legacy: readonly string[]): Promise<void> {
  try {
    await access(file);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const source of legacy) {
    const temp = `${file}.${process.pid}.migration.tmp`;
    try {
      await access(source);
      await mkdir(dirname(file), { recursive: true });
      await copyFile(source, temp);
      await link(temp, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return;
      if (code !== "ENOENT") throw error;
    } finally {
      await unlink(temp).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  }
}
