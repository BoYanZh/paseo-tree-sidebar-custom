// Open terminals and scripts per workspace, for the chips on the rows that carry them. Kept in its
// own component so terminal churn re-renders only it, and so a host whose terminal list fails
// (useTerminals throws then) costs the chips, not the whole sidebar.
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTerminals, type TerminalRef } from "@getpaseo/plugin/client";

export interface WorkspaceTerminals {
  terminals: readonly TerminalRef[];
  scripts: readonly TerminalRef[];
}

export type TerminalIndex = ReadonlyMap<string, WorkspaceTerminals>;

const SEP = "\u0000";

/** What the chips show: per workspace, the counts and the first of each kind. */
export function terminalSignature(index: TerminalIndex): string {
  return [...index]
    .map(([ws, { terminals, scripts }]) => [ws, terminals.length, scripts.length, terminals[0]?.key ?? "", scripts[0]?.key ?? ""].join(SEP))
    .sort()
    .join("\n");
}

/** Groups `workspace + SEP + "s"|"t"` into a map by workspace. */
export function indexTerminalGroups(groups: readonly { key: string; items: readonly TerminalRef[] }[]): Map<string, WorkspaceTerminals> {
  const map = new Map<string, WorkspaceTerminals>();
  for (const group of groups) {
    const key = String(group.key);
    const sep = key.lastIndexOf(SEP);
    if (sep <= 0 || group.items.length === 0) continue;
    const ws = key.slice(0, sep);
    const entry = map.get(ws) ?? { terminals: [], scripts: [] };
    if (key.slice(sep + 1) === "s") entry.scripts = group.items;
    else entry.terminals = group.items;
    map.set(ws, entry);
  }
  return map;
}

function Watcher({ inTree, onChange }: { inTree(workspaceKey: string): boolean; onChange(index: TerminalIndex): void }) {
  const groups = useTerminals({
    where: (term) => inTree(term.workspace.key),
    groupBy: (term) => `${term.workspace.key}${SEP}${term.isScript ? "s" : "t"}`,
  });
  const index = useMemo(() => indexTerminalGroups(groups), [groups]);
  const signature = useMemo(() => terminalSignature(index), [index]);
  useEffect(() => {
    onChange(index);
    // Only a change the chips would show is passed on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, onChange]);
  return null;
}

class Boundary extends Component<{ children: ReactNode; onError(): void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const RETRY_MS = 30_000;

/**
 * Renders nothing; reports the index through `onChange`. When terminals fail it reports an empty
 * index and tries again a little later.
 */
export function TerminalIndexWatcher(props: { inTree(workspaceKey: string): boolean; onChange(index: TerminalIndex): void }) {
  const [attempt, setAttempt] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const { onChange } = props;
  return (
    <Boundary
      key={attempt}
      onError={() => {
        onChange(new Map());
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      }}
    >
      <Watcher {...props} />
    </Boundary>
  );
}
