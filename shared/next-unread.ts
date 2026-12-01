// Which session "Next unread" opens: whatever waits on you the longest, most urgent first.
// Questions and permission prompts come first, then failures, then finished turns you have not
// opened. A sub-agent's finished turn is not unread (the agent that started it takes the result),
// but its questions and failures are.

export interface UnreadCandidate {
  readonly id: string;
  readonly requiresAttention?: boolean;
  readonly attentionReason?: "finished" | "error" | "permission" | null;
  readonly status?: string;
  readonly lastActivityAt?: string;
  readonly archivedAt?: string | null;
  readonly internal?: boolean;
  readonly subAgent?: boolean;
}

const RANK = { permission: 0, error: 1, finished: 2 } as const;

/** 0 waits on you, 1 failed, 2 finished unread; null when nothing waits. */
export function unreadRank(agent: UnreadCandidate): number | null {
  if (!agent.requiresAttention || agent.archivedAt || agent.internal) return null;
  const reason = agent.attentionReason ?? (agent.status === "error" ? "error" : null);
  if (reason === null) return null;
  if (reason === "finished" && agent.subAgent) return null;
  return RANK[reason];
}

/** Most urgent first, then the one waiting longest. Both must have a rank. */
export function compareUnread(a: UnreadCandidate, b: UnreadCandidate): number {
  return unreadRank(a)! - unreadRank(b)! || (a.lastActivityAt ?? "").localeCompare(b.lastActivityAt ?? "");
}

/** The agent to open next, skipping `currentId`; null when nothing waits. */
export function nextUnread(agents: Iterable<UnreadCandidate>, currentId: string | null = null): UnreadCandidate | null {
  let best: UnreadCandidate | null = null;
  for (const agent of agents) {
    if (agent.id === currentId || unreadRank(agent) === null) continue;
    if (!best || compareUnread(agent, best) < 0) best = agent;
  }
  return best;
}
