// One node of the tree with the rows under it.
import { memo, useCallback, useMemo, useState } from "react";
import { type TreeNode } from "../../shared/tree";
import { visibleChildrenForNode } from "../../shared/sidebar-logic";
import { capEntries, entryTrails, isWaitingEntry, runningOpenByDefault } from "../../shared/running-items";
import { useKeyed } from "../keyed-store";
import {
  type Trail,
  TrailContext,
  DragTargetContext,
  type Ctx,
  type RunningBadge,
} from "./context";
import { DragItem } from "./row";
import { runningFoldKeys, useRunning, RunningRow, RunningMoreRow } from "./running";
import { WorkspaceRow, AgentRow } from "./session-rows";

/** `place`: the workspace the parent row lives in, so a row names its own only when it differs. */
export const Node = memo(function Node({
  node,
  group,
  inactive = false,
  depth,
  place,
  trailContinues,
  trailLast,
  ctx,
}: {
  node: TreeNode;
  /** The group it is dragged in: its parent's key, or its project's for a top row. */
  group: string;
  inactive?: boolean;
  depth: number;
  place: string | null;
  trailContinues: readonly boolean[];
  trailLast: boolean;
  ctx: Ctx;
}) {
  const hasChildren = node.children.length > 0;
  const open = ctx.isNodeOpen(node.key, hasChildren);
  const visibleChildren = visibleChildrenForNode(
    node,
    open,
    ctx.activePath,
    ctx.settings.keepActiveVisibleWhenCollapsed,
    ctx.settings.grouping === "project" ? ctx.isLevelPinned : undefined,
  );
  const lane = useKeyed(ctx.lanes, node.key) ?? null;
  const here = node.kind === "workspace" ? node.key : (ctx.agentWorkspace.get(node.key) ?? place);
  const trail = useMemo<Trail>(() => ({ continues: trailContinues, last: trailLast }), [trailContinues, trailLast]);
  const childContinues = useMemo(() => [...trailContinues, !trailLast], [trailContinues, trailLast]);
  const target = useMemo(() => ({ group, key: node.key }), [group, node.key]);
  const runningRef = node.kind === "agent" ? ctx.agentRefs.get(node.key) : node.agentKey ? ctx.agentRefs.get(node.agentKey) : undefined;
  const running = useRunning(runningRef ?? null, ctx);
  const [showAllRunning, setShowAllRunning] = useState(false);
  // Running work keeps its own fold state: folded for waiting work and (when
  // `defaultCollapseSubagents` is on) all running items, even when nested sessions are open.
  const runningKeys = runningFoldKeys(node.key);
  const runningDefault = runningOpenByDefault(running, ctx.settings.defaultCollapseSubagents);
  const runningOpen = runningDefault ? !ctx.isGroupOpen(runningKeys.closed) : ctx.isGroupOpen(runningKeys.opened);
  const toggleRunning = useCallback(
    () => ctx.toggleGroup(runningDefault ? runningKeys.closed : runningKeys.opened),
    [ctx, runningDefault, runningKeys.closed, runningKeys.opened],
  );
  const holdsFocusedSubagent = runningRef !== undefined && runningRef.key === ctx.focusedSubagentParentKey;
  const keepFocusedSubagentOpen = holdsFocusedSubagent && ctx.settings.keepActiveVisibleWhenCollapsed;
  const runningShown = running.length > 0 && ((hasChildren ? open && runningOpen : runningOpen) || keepFocusedSubagentOpen);
  const capped = showAllRunning
    ? { visible: running, hidden: 0 }
    : capEntries(running, ctx.settings.maxRunningRows, holdsFocusedSubagent ? ctx.focusedSubagentEntryKey : null);
  const runningTrails = runningShown ? entryTrails(capped.visible, capped.hidden > 0 || visibleChildren.length > 0) : [];
  const runningBadge = useMemo<RunningBadge | null>(
    () =>
      running.length > 0
        ? {
            count: running.length,
            active: running.filter((e) => !isWaitingEntry(e) && !(e.type === "subagent" && e.subagent.status === "failed")).length,
            failedCount: running.filter((e) => e.type === "subagent" && e.subagent.status === "failed").length,
            open: runningShown,
            toggle: toggleRunning,
          }
        : null,
    [running, runningShown, toggleRunning],
  );
  // The row and everything under it move as one.
  return (
    <DragItem target={target} inset={ctx.g.slotX(depth) - 6} ctx={ctx}>
      <TrailContext.Provider value={trail}>
        <DragTargetContext.Provider value={target}>
          {node.kind === "workspace" ? (
            <WorkspaceRow node={node} depth={depth} open={open} lane={lane} runningBadge={runningBadge} inactive={inactive} ctx={ctx} />
          ) : (
            <AgentRow node={node} depth={depth} open={open} away={here !== place ? here : null} lane={lane} runningBadge={runningBadge} inactive={inactive} ctx={ctx} />
          )}
        </DragTargetContext.Provider>
      </TrailContext.Provider>
      {runningShown && runningRef
        ? capped.visible.map((entry, i) => (
            <TrailContext.Provider
              key={entry.key}
              value={{ continues: [...childContinues, ...runningTrails[i].continues], last: runningTrails[i].last }}
            >
              <RunningRow entry={entry} parent={runningRef} depth={depth + 1 + entry.depth} ctx={ctx} />
            </TrailContext.Provider>
          ))
        : null}
      {runningShown && capped.hidden > 0 ? (
        <TrailContext.Provider value={{ continues: childContinues, last: visibleChildren.length === 0 }}>
          <RunningMoreRow hidden={capped.hidden} depth={depth + 1} onPress={() => setShowAllRunning(true)} ctx={ctx} />
        </TrailContext.Provider>
      ) : null}
      {visibleChildren.map((child, i) => (
        <Node
          key={child.key}
          node={child}
          group={node.key}
          inactive={inactive}
          depth={depth + 1}
          place={here}
          trailContinues={childContinues}
          trailLast={i === visibleChildren.length - 1}
          ctx={ctx}
        />
      ))}
    </DragItem>
  );
});
