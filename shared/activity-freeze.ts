// Workaround for getpaseo/paseo#11648: clearing unread (`requiresAttention: true -> false`) on an
// unloaded chat stamps `updatedAt = now`, which Paseo projects as `lastActivityAt`. While the chat
// stays settled (`idle`/`closed`), keep its pre-clear activity timestamp until real activity occurs.

export interface ActivityFreeze {
  readonly frozenAt: string;
  readonly serverAt: string;
}

export type ActivityFreezeMap = Readonly<Record<string, ActivityFreeze>>;

export interface ObservedAgentActivity {
  readonly status: string;
  readonly requiresAttention: boolean;
  readonly activityAt: string | null;
}

export const MAX_SAVED_ACTIVITY_FREEZES = 200;
/** Covers the two-step clearAgentAttention + resume window in getpaseo/paseo#11648. */
export const ACTIVITY_FREEZE_FOLLOWUP_WINDOW_MS = 15_000;

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function rawChatActivityAt(chat: { lastActivityAt: string; createdAt: string }): string | null {
  if (parseTimestampMs(chat.lastActivityAt)) return chat.lastActivityAt;
  return parseTimestampMs(chat.createdAt) ? chat.createdAt : null;
}

function isSettledStatus(status: string): boolean {
  return status === "idle" || status === "closed";
}

function isValidFreeze(entry: ActivityFreeze | undefined): entry is ActivityFreeze {
  if (!entry) return false;
  const frozenMs = parseTimestampMs(entry.frozenAt);
  const serverMs = parseTimestampMs(entry.serverAt);
  return frozenMs > 0 && serverMs > frozenMs;
}

export function normalizeActivityFreezes(raw: ActivityFreezeMap | undefined): ActivityFreezeMap {
  if (!raw) return {};
  const valid: [string, ActivityFreeze][] = [];
  for (const [key, entry] of Object.entries(raw)) {
    if (!key || !isValidFreeze(entry)) continue;
    valid.push([key, { frozenAt: entry.frozenAt, serverAt: entry.serverAt }]);
  }
  if (valid.length <= MAX_SAVED_ACTIVITY_FREEZES) {
    return Object.fromEntries(valid);
  }
  valid.sort((a, b) => parseTimestampMs(b[1].serverAt) - parseTimestampMs(a[1].serverAt));
  return Object.fromEntries(valid.slice(0, MAX_SAVED_ACTIVITY_FREEZES));
}

export function freezesEqual(a: ActivityFreezeMap, b: ActivityFreezeMap): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    const left = a[key];
    const right = b[key];
    if (!right || left.frozenAt !== right.frozenAt || left.serverAt !== right.serverAt) return false;
  }
  return true;
}

export function reconcileActivityFreezes(
  prevObserved: ReadonlyMap<string, ObservedAgentActivity>,
  current: ReadonlyMap<string, ObservedAgentActivity>,
  saved: ActivityFreezeMap | undefined,
): { readonly freezes: ActivityFreezeMap; readonly changed: boolean } {
  const base = saved ?? {};
  const next: Record<string, ActivityFreeze> = {};

  for (const [key, entry] of Object.entries(base)) {
    if (!current.has(key) && isValidFreeze(entry)) {
      next[key] = entry;
    }
  }

  for (const [key, cur] of current) {
    const existing = base[key];
    const prev = prevObserved.get(key);
    const curMs = parseTimestampMs(cur.activityAt);

    if (existing && isValidFreeze(existing)) {
      const frozenMs = parseTimestampMs(existing.frozenAt);
      const serverMs = parseTimestampMs(existing.serverAt);
      const startedWork = cur.status === "running" || cur.status === "error";
      const newlyFinished = cur.requiresAttention && !prev?.requiresAttention;
      if (startedWork || newlyFinished || !cur.activityAt || curMs <= frozenMs) {
        continue;
      }
      if (cur.activityAt === existing.serverAt) {
        next[key] = existing;
        continue;
      }
      if (
        isSettledStatus(cur.status) &&
        !cur.requiresAttention &&
        curMs >= serverMs &&
        curMs - serverMs <= ACTIVITY_FREEZE_FOLLOWUP_WINDOW_MS
      ) {
        next[key] = { frozenAt: existing.frozenAt, serverAt: cur.activityAt };
      }
      continue;
    }

    if (
      prev &&
      isSettledStatus(prev.status) &&
      isSettledStatus(cur.status) &&
      prev.requiresAttention &&
      !cur.requiresAttention &&
      prev.activityAt !== null &&
      cur.activityAt !== null &&
      curMs > parseTimestampMs(prev.activityAt)
    ) {
      next[key] = { frozenAt: prev.activityAt, serverAt: cur.activityAt };
    }
  }

  const normalized = normalizeActivityFreezes(next);
  const changed = !freezesEqual(base, normalized);
  return { freezes: changed ? normalized : base, changed };
}

export function effectiveChatActivityAt(
  agentKey: string,
  chat: { lastActivityAt: string; createdAt: string },
  freezes?: ActivityFreezeMap,
): string | null {
  const raw = rawChatActivityAt(chat);
  const freeze = freezes?.[agentKey];
  if (!freeze || !raw) return raw;
  if (raw === freeze.serverAt) return freeze.frozenAt;
  const rawMs = parseTimestampMs(raw);
  const serverMs = parseTimestampMs(freeze.serverAt);
  if (rawMs >= serverMs && rawMs - serverMs <= ACTIVITY_FREEZE_FOLLOWUP_WINDOW_MS) {
    return freeze.frozenAt;
  }
  return raw;
}
