import { open, readdir, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  DEFAULT_LOG_SLICE_BYTES,
  MAX_LOG_SLICE_BYTES,
  type LogSlice,
} from "../../shared/background-work-log.ts";

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PROVIDER_ESCAPE = "provider:";
const LONG_SLUG_PREFIX = 180;

export function claudeProjectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9-]/g, "-");
}

export function extractRawTaskId(itemId: string): string | null {
  if (itemId.startsWith("heartbeat:") || itemId.startsWith("daemon:")) return null;
  const raw = itemId.startsWith(PROVIDER_ESCAPE) ? itemId.slice(PROVIDER_ESCAPE.length) : itemId;
  return SAFE_ID.test(raw) ? raw : null;
}

export interface ResolveClaudeOutputOptions {
  readonly cwd: string;
  readonly sessionIds: readonly string[];
  readonly itemId: string;
  readonly tmpDirs?: readonly string[];
  readonly uid?: number | null;
}

export interface ResolvedOutputFile {
  readonly claudeRoot: string;
  readonly filePath: string;
}

export async function verifySafeOutputFile(
  claudeRoot: string,
  candidatePath: string,
  uid: number | null,
): Promise<string | null> {
  try {
    const [realRoot, realFile] = await Promise.all([realpath(claudeRoot), realpath(candidatePath)]);
    if (!realFile.startsWith(realRoot + sep)) return null;
    const info = await stat(realFile);
    if (!info.isFile()) return null;
    if (uid !== null && info.uid !== uid) return null;
    return realFile;
  } catch {
    return null;
  }
}

function defaultTmpDirs(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of [process.env.CLAUDE_CODE_TMPDIR, tmpdir(), "/tmp"]) {
    const trimmed = candidate?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function currentUid(override?: number | null): number | null {
  if (override !== undefined) return override;
  return typeof process.getuid === "function" ? process.getuid() : null;
}

/**
 * Resolves a Claude Code background task's `.output` file inside the current user's `claude-<uid>`
 * temporary directory, checking path boundaries and file ownership before returning.
 */
export async function resolveClaudeTaskOutputFile(
  options: ResolveClaudeOutputOptions,
): Promise<ResolvedOutputFile | null> {
  const rawTaskId = extractRawTaskId(options.itemId);
  if (!rawTaskId || !options.cwd) return null;
  const uid = currentUid(options.uid);
  const bases = options.tmpDirs ? [...options.tmpDirs] : defaultTmpDirs();
  const validSessions = [...new Set(options.sessionIds.filter((id) => SAFE_ID.test(id)))];

  const slugs = [claudeProjectSlug(options.cwd)];
  try {
    const realCwd = await realpath(options.cwd);
    const realSlug = claudeProjectSlug(realCwd);
    if (!slugs.includes(realSlug)) slugs.push(realSlug);
  } catch {
    // Workspace folder may already be cleaned up while reading a finished task's output.
  }

  const relativeCandidates = [
    ...validSessions.map((sid) => join(sid, "tasks", `${rawTaskId}.output`)),
    join("tasks", `${rawTaskId}.output`),
  ];

  for (const base of bases) {
    const roots = uid !== null ? [join(base, `claude-${uid}`), join(base, "claude")] : [join(base, "claude")];
    for (const claudeRoot of roots) {
      for (const slug of slugs) {
        for (const rel of relativeCandidates) {
          const verified = await verifySafeOutputFile(claudeRoot, join(claudeRoot, slug, rel), uid);
          if (verified) return { claudeRoot, filePath: verified };
        }
      }
      for (const slug of slugs) {
        if (slug.length <= LONG_SLUG_PREFIX) continue;
        const prefix = slug.slice(0, LONG_SLUG_PREFIX);
        let entries: string[] = [];
        try {
          entries = await readdir(claudeRoot);
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (!entry.startsWith(prefix)) continue;
          for (const rel of relativeCandidates) {
            const verified = await verifySafeOutputFile(claudeRoot, join(claudeRoot, entry, rel), uid);
            if (verified) return { claudeRoot, filePath: verified };
          }
        }
      }
    }
  }
  return null;
}

function utf8ExpectedLength(leadByte: number): number {
  if (leadByte < 0x80) return 1;
  if ((leadByte & 0xe0) === 0xc0) return 2;
  if ((leadByte & 0xf0) === 0xe0) return 3;
  if ((leadByte & 0xf8) === 0xf0) return 4;
  return 1;
}

/** Avoids decoding a trailing incomplete multi-byte UTF-8 character so the next poll reads it whole. */
export function trimIncompleteUtf8Tail(buf: Buffer): number {
  const len = buf.length;
  if (len === 0) return 0;
  const minIdx = Math.max(0, len - 4);
  for (let i = len - 1; i >= minIdx; i--) {
    const byte = buf[i]!;
    if ((byte & 0xc0) !== 0x80) {
      const expected = utf8ExpectedLength(byte);
      const actual = len - i;
      if (actual < expected) return i;
      return len;
    }
  }
  return len;
}

function skipLeadingUtf8Continuations(buf: Buffer, truncatedHead: boolean): number {
  let start = 0;
  while (start < Math.min(4, buf.length) && (buf[start]! & 0xc0) === 0x80) {
    start++;
  }
  if (truncatedHead) {
    const newline = buf.indexOf(0x0a, start);
    if (newline !== -1 && newline - start < 256) {
      return newline + 1;
    }
  }
  return start;
}

export async function readOutputFileSlice(
  filePath: string,
  options: { readonly offset?: number; readonly maxBytes?: number } = {},
): Promise<LogSlice> {
  const limit = Math.min(Math.max(options.maxBytes ?? DEFAULT_LOG_SLICE_BYTES, 1024), MAX_LOG_SLICE_BYTES);
  const handle = await open(filePath, "r");
  try {
    const info = await handle.stat();
    const totalBytes = info.size;

    if (options.offset !== undefined && options.offset <= totalBytes) {
      const toRead = Math.min(totalBytes - options.offset, limit);
      if (toRead === 0) {
        return {
          chunk: "",
          nextOffset: options.offset,
          totalBytes,
          reset: false,
          truncatedHead: false,
        };
      }
      const raw = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await handle.read(raw, 0, toRead, options.offset);
      const slice = raw.subarray(0, bytesRead);
      const validEnd = trimIncompleteUtf8Tail(slice);
      return {
        chunk: slice.subarray(0, validEnd).toString("utf8"),
        nextOffset: options.offset + validEnd,
        totalBytes,
        reset: false,
        truncatedHead: false,
      };
    }

    const truncatedHead = totalBytes > limit;
    const readStart = truncatedHead ? totalBytes - limit : 0;
    const toRead = totalBytes - readStart;
    if (toRead === 0) {
      return {
        chunk: "",
        nextOffset: 0,
        totalBytes: 0,
        reset: true,
        truncatedHead: false,
      };
    }
    const raw = Buffer.allocUnsafe(toRead);
    const { bytesRead } = await handle.read(raw, 0, toRead, readStart);
    const slice = raw.subarray(0, bytesRead);
    const headSkip = skipLeadingUtf8Continuations(slice, truncatedHead);
    const body = slice.subarray(headSkip);
    const validEnd = trimIncompleteUtf8Tail(body);
    return {
      chunk: body.subarray(0, validEnd).toString("utf8"),
      nextOffset: readStart + headSkip + validEnd,
      totalBytes,
      reset: true,
      truncatedHead,
    };
  } finally {
    await handle.close();
  }
}
