// The building blocks of a tree row: the row frame, drag handle, connectors, capsule, hover buttons and pin marks.
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Pressable, Text, View, type GestureResponderEvent } from "react-native";
import { useReveal } from "./reveal";
import { RowCard, useRowCard } from "./hover-card";
import { useProject, useTranslation, type ProjectRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type TreeNode } from "../../shared/tree";
import { HOVER_ACTIONS, type HoverAction } from "../../shared/sidebar-settings";
import { hoverButtonWidth, selectionColors } from "../look";
import { pointerHoverState } from "../web";
import { useKeyed } from "../keyed-store";
import { runningSubtasks } from "../../shared/sidebar-perf";
import { ContextMenuArea, type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { type SelectionModifiers } from "../../shared/sidebar-selection";
import { ROW_TRAILING_INSET } from "./trailing-layout";
import { sessionRowFrame } from "./session-layout";
import {
  TrailContext,
  type DragTarget,
  DragTargetContext,
  DragStateContext,
  type Ctx,
  type RunningBadge,
} from "./context";

/** A project's display name, inline in a surrounding text. */
export function ProjectName({ reference }: { reference: ProjectRef }) {
  const name = useProject(reference, (pr) => pr.displayName);
  return <>{name ?? ""}</>;
}

/** Names the project a session runs in when it is not its parent's. */
export function ForeignProjectChip({ projectKey, ctx }: { projectKey: string; ctx: Ctx }) {
  const reference = ctx.projectRefs.get(projectKey);
  if (!reference) return null;
  return (
    <Text numberOfLines={1} style={{ fontSize: 11, color: ctx.p.muted, flexShrink: 1 }}>
      <ProjectName reference={reference} />
    </Text>
  );
}

/**
 * Something that can be dragged among its siblings: a project with its rows, or a row with the
 * rows under it. Reports where it sits, follows the pointer while dragged, and shows the drop
 * line when the dragged item would land next to it.
 */
export function DragItem({
  target,
  inset,
  ctx,
  children,
}: {
  target: DragTarget;
  /** Where the drop line starts, so it lines up with the item's own indent. */
  inset: number;
  ctx: Ctx;
  children: ReactNode;
}) {
  const { register } = ctx;
  const { drag, dropMark } = useContext(DragStateContext);
  const ref = useCallback((node: View | null) => register(target, "item", node), [register, target]);
  const same = (t: DragTarget | null) => t !== null && t.group === target.group && t.key === target.key;
  const dragged = same(drag) ? drag : null;
  const mark = same(dropMark) ? dropMark!.edge : null;
  return (
    <View
      ref={ref}
      style={{
        // The dragged item follows the pointer above the others.
        ...(dragged
          ? {
              transform: [{ translateY: dragged.dy }],
              zIndex: 10,
              opacity: 0.85,
              borderRadius: 8,
              backgroundColor: ctx.p.background,
            }
          : null),
      }}
    >
      {children}
      {mark ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: Math.max(0, inset),
            right: 4,
            [mark]: -1,
            height: 2,
            borderRadius: 1,
            backgroundColor: ctx.p.foreground,
          }}
        />
      ) : null}
    </View>
  );
}

// ── Row chrome ─────────────────────────────────────────────────────────

/** Tree connectors: ancestor lines that continue past this row, then this row's elbow. */
export const Connectors = memo(function Connectors({ ctx, borderWidth = 0 }: { ctx: Ctx; borderWidth?: number }) {
  const { continues, last } = useContext(TrailContext);
  const color = ctx.p.guide;
  const { g } = ctx;
  const own = g.clampedDepth(continues.length);
  // Only Project grouping has a rail above its root rows; top-pinned rows omit it via `pinGeometry`.
  const projectRail = g.projectRail ?? (ctx.settings.grouping === "project");
  if (continues.length === 0 && !projectRail) return null;
  const elbowY = g.elbowY - borderWidth;
  const x = (column: number) => g.connectorX(column) - borderWidth - 0.5;
  // The elbow reaches to just short of the row's leading slot.
  const tick = Math.max(4, g.slotX(own) - g.connectorX(own) - 2);
  // Deduplicate clamped ancestor columns when depth exceeds maxIndentDepth.
  const ancestorCols = new Set<number>();
  for (let i = 0; i < continues.length; i++) {
    if (continues[i]) {
      const col = Math.min(i, g.maxIndentDepth);
      if (col < own) ancestorCols.add(col);
    }
  }
  return (
    <>
      {[...ancestorCols].map((column) => (
        <View
          key={column}
          pointerEvents="none"
          style={{ position: "absolute", left: x(column), top: -2 - borderWidth, bottom: -2 - borderWidth, width: 1, backgroundColor: color }}
        />
      ))}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: x(own),
          top: -2 - borderWidth,
          width: 1,
          backgroundColor: color,
          ...(last ? { height: g.elbowY + 2.5 } : { bottom: -2 - borderWidth }),
        }}
      />
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: x(own),
          top: elbowY - 0.5,
          width: tick,
          height: 1,
          backgroundColor: color,
        }}
      />
    </>
  );
});

export function readSelectionModifiers(event?: GestureResponderEvent): SelectionModifiers {
  const native = event?.nativeEvent as
    | { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }
    | undefined;
  return {
    ctrlOrMeta: Boolean(native?.ctrlKey || native?.metaKey),
    shift: Boolean(native?.shiftKey),
  };
}

export function Row({
  depth,
  active,
  selected = false,
  onToggleSelect,
  label,
  onPress,
  onLongPress,
  onContextMenu,
  card,
  cardAlways = false,
  withDetails = false,
  ctx,
  children,
}: {
  depth: number;
  active: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  label: string;
  onPress(event?: GestureResponderEvent): void;
  onLongPress?: () => void;
  onContextMenu?: (x: number, y: number) => void;
  /** The details card's content, for layouts that leave details off the row; see `useRowCard`. */
  card?: () => ReactNode;
  /** Opens the hover card regardless of `settings.rowLayout` (used by compact running-work rows). */
  cardAlways?: boolean;
  /** Reserve a metadata line for two-line sessions, including rows with no facts. */
  withDetails?: boolean;
  ctx: Ctx;
  children: (hovered: boolean) => ReactNode;
}) {
  // Keep hover on the whole row, including its archive button and chevron.
  const [hovered, setHovered] = useState(false);
  const { p, g, settings } = ctx;
  const sel = selectionColors(p, settings.selectionStyle);
  const target = useContext(DragTargetContext);
  const dragSource = useDragSource(target, ctx);
  const flashEntry = useKeyed(ctx.flashing, target?.key ?? "");
  const flashing = target !== null && flashEntry === true;
  const scrollToRow = ctx.scrollToRow;
  useEffect(() => {
    // After the project opened and the row laid out.
    if (!flashing || !target) return;
    const timer = setTimeout(() => scrollToRow(target.key), 60);
    return () => clearTimeout(timer);
  }, [flashing, target, scrollToRow]);
  const borderWidth = selected || flashing || (active && sel.borderColor !== "transparent") ? 1 : 0;
  const opacity = useReveal();
  const details = useRowCard(card !== undefined && !ctx.compact && (cardAlways || settings.rowLayout !== "single"));
  const syncHover = useCallback(() => {
    const current = pointerHoverState(details.ref.current);
    if (current !== null) setHovered(current);
  }, [details.ref]);
  // Archiving/reordering can put a different row beneath a stationary pointer without React
  // delivering pointerenter. Restore the buttons after commits/layout, without opening a card.
  useLayoutEffect(syncHover);
  const enterHover = (event?: { nativeEvent?: { pointerType?: string } }) => {
    if (event?.nativeEvent?.pointerType === "touch" || hovered) return;
    setHovered(true);
    details.open();
  };
  return (
    <ContextMenuArea onContextMenu={onContextMenu}>
    <Animated.View style={{ opacity }}>
    <View {...dragSource}>
    <Pressable
      ref={details.ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: selected || active }}
      onPress={ctx.guard((e: GestureResponderEvent) => onPress(e))}
      // Desktop rows use right-click & hover buttons; compact layouts open the unified menu on long-press.
      onLongPress={onLongPress && ctx.compact ? onLongPress : undefined}
      onPressIn={details.close}
      onLayout={syncHover}
      onPointerEnter={enterHover}
      // Recover a missed enter without leaving the row. enterHover is idempotent so
      // crossing nested controls doesn't restart the card timer.
      onPointerMove={enterHover}
      onPointerLeave={() => {
        setHovered(false);
        details.close();
      }}
      // Indent is row padding, so hover and selection still span the full width.
      style={({ pressed }) => ({
        ...sessionRowFrame(g, withDetails, borderWidth),
        paddingLeft: g.slotX(depth) - borderWidth,
        paddingRight: ROW_TRAILING_INSET - borderWidth,
        borderRadius: 7,
        marginBottom: g.rowGap,
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 7,
        borderWidth,
        borderColor: selected || flashing ? p.accentBorder : active ? sel.borderColor : "transparent",
        backgroundColor: selected || flashing
          ? p.accentTint
          : active
            ? sel.backgroundColor
            : pressed
              ? p.pressed
              : hovered
                ? p.hover
                : "transparent",
      })}
    >
      <Connectors ctx={ctx} borderWidth={borderWidth} />
      {active && sel.barColor ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 2,
            top: 4,
            bottom: 4,
            width: 3,
            borderRadius: 2,
            backgroundColor: sel.barColor,
            zIndex: 2,
          }}
        />
      ) : null}
      {ctx.selectionActive && onToggleSelect ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: selected }}
          hitSlop={4}
          onPress={(e) => {
            e.stopPropagation();
            ctx.guard(onToggleSelect)();
          }}
          style={{
            width: 16,
            height: g.titleLine,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon
            name={selected ? "CheckSquare" : "Square"}
            size={13}
            color={selected ? p.accent : p.muted}
          />
        </Pressable>
      ) : null}
      {children(hovered)}
    </Pressable>
    </View>
    </Animated.View>
    {details.anchor && card ? <RowCard anchor={details.anchor} p={p}>{card()}</RowCard> : null}
    </ContextMenuArea>
  );
}

/**
 * The one control on a row for everything under it, and its only fold. It counts the row's nested
 * sessions and the agent's own running work (provider sub-agents, shells, monitors, heartbeats)
 * as one set: "● 2 / 27" is how many need attention (waiting, failed, unread finished, or busy)
 * out of how many. Waiting heartbeats count as idle. Status colors appear in the indicators.
 * When nested sessions are open while running work is still folded, pressing reveals the running
 * work before collapsing the parent.
 */
export function RowCapsule({
  node,
  open,
  running,
  ctx,
}: {
  node: TreeNode;
  open: boolean;
  running: RunningBadge | null;
  ctx: Ctx;
}) {
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const nested = summary?.totalCount ?? 0;
  const total = nested + (running?.count ?? 0);
  const shown = nested > 0 ? open && (running === null || running.open) : (running?.open ?? false);
  const toggle =
    nested > 0
      ? open && running !== null && !running.open
        ? running.toggle
        : () => ctx.toggleNode(node.key, true)
      : running?.toggle;
  return (
    <FoldCapsule
      total={total}
      delegated={runningSubtasks(summary)}
      busy={(summary?.runningCount ?? 0) + (running?.active ?? 0)}
      needs={summary?.needsCount ?? 0}
      failed={(summary?.failedCount ?? 0) + (running?.failedCount ?? 0)}
      attention={summary?.attentionCount ?? 0}
      shown={shown}
      onToggle={toggle}
      ctx={ctx}
    />
  );
}

/** Read-only inside a project header, or a separate fold button on a session row. */
export function FoldCapsule({
  total,
  delegated,
  busy,
  needs,
  failed,
  attention,
  shown = false,
  onToggle,
  ctx,
}: {
  total: number;
  delegated: number;
  busy: number;
  needs: number;
  failed: number;
  attention: number;
  shown?: boolean;
  onToggle?: () => void;
  ctx: Ctx;
}) {
  const { t } = useTranslation(extText);
  const { p } = ctx;
  const num = { fontSize: 11, lineHeight: 14, fontVariant: ["tabular-nums" as const] };
  const subtaskCount = delegated > 0 ? (
    <Text accessible accessibilityLabel={t("runningSubtasks", { n: delegated })}
      style={{ ...num, color: p.running, fontWeight: "600", alignSelf: "center" }}>{delegated}</Text>
  ) : null;
  // The signal survives hiding running-item rows, without drawing a fold button that can open nothing.
  if (total === 0) return subtaskCount;
  // Status indicators shown before "/ total". Expanded children already show their own failed/unread dots.
  const leads: Array<{ kind: "needs" | "failed" | "attention" | "busy"; n: number; color: string }> = [];
  if (needs > 0) leads.push({ kind: "needs", n: needs, color: p.warning });
  if (!shown && failed > 0) leads.push({ kind: "failed", n: failed, color: p.danger });
  if (!shown && attention > 0) leads.push({ kind: "attention", n: attention, color: p.success });
  if (busy > 0 && delegated === 0) leads.push({ kind: "busy", n: busy, color: p.running });
  const visibleLeads = leads.slice(0, 2);
  const hasLeads = delegated > 0 || visibleLeads.length > 0;
  const style = {
    height: 20,
    paddingLeft: 5,
    paddingRight: 3,
    borderRadius: 10,
    backgroundColor: p.hover,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    alignSelf: "center",
  } as const;
  const content = (
    <>
      {hasLeads ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            {subtaskCount}
            {visibleLeads.map((item) => (
              <Text key={item.kind} style={{ ...num, color: item.color, fontWeight: "600" }}>{item.n}</Text>
            ))}
          </View>
          <Text style={{ ...num, color: p.muted, opacity: 0.55 }}>/</Text>
        </>
      ) : null}
      <Text style={{ ...num, color: p.muted, fontWeight: hasLeads ? "500" : "600" }}>{total}</Text>
      <Icon name={shown ? "ChevronDown" : "ChevronRight"} size={11} color={p.muted} />
    </>
  );
  if (!onToggle) return <View style={style}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("subagentCapsuleLabel", { n: total, running: busy, waiting: needs, finished: attention })}
      accessibilityState={{ expanded: shown }}
      hitSlop={ctx.compact ? 10 : 6}
      onPress={(e) => {
        e.stopPropagation();
        ctx.guard(onToggle)();
      }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        ...style,
        backgroundColor: pressed || hovered ? p.pressed : p.hover,
      })}
    >
      {content}
    </Pressable>
  );
}

export const HOVER_ICON: Record<HoverAction, string> = {
  shortcut: "Bookmark",
  "ai-retitle": "Sparkles",
  "copy-ref": "Copy",
  "copy-path": "Folder",
  archive: "Archive",
};

/**
 * The row's hover buttons: the actions of its own menu that the settings turn on, so a button does
 * exactly what the menu item does and is left out where the menu leaves it out or disables it.
 * Existing bookmarks still offer removal even when hover actions are off.
 */
export function HoverActions({ items, ctx, archiveWidth, shortcutInPlace = false }: {
  items: readonly ContextMenuItem[]; ctx: Ctx; archiveWidth?: number; shortcutInPlace?: boolean;
}) {
  const enabled = new Set<string>(ctx.settings.hoverActions);
  const byId = new Map(items.map((item) => [item.id, item]));
  return (
    <>
      {HOVER_ACTIONS.map((id) => {
        if (id === "shortcut" && shortcutInPlace) return null;
        const item = byId.get(id);
        if (!item || item.disabled || !item.icon) return null;
        const bookmarked = id === "shortcut" && item.icon === "BookmarkMinus";
        if (!enabled.has(id) && !bookmarked) return null;
        return (
          <HoverButton
            key={id}
            icon={HOVER_ICON[id]}
            width={id === "archive" ? archiveWidth : undefined}
            hoverIcon={bookmarked ? item.icon : undefined}
            label={item.label}
            onPress={ctx.guard(item.onPress)}
            ctx={ctx}
          />
        );
      })}
    </>
  );
}

/** The menu item that pins a row within its level, or unpins it. */
export function levelPinItem(nodeKey: string, ctx: Ctx, te: (key: "pinLevel" | "unpinLevel") => string): ContextMenuItem {
  const pinned = ctx.isLevelPinned(nodeKey);
  return {
    id: "level-pin",
    label: pinned ? te("unpinLevel") : te("pinLevel"),
    icon: pinned ? "PinOff" : "Pin",
    onPress: () => ctx.toggleLevelPin(nodeKey),
  };
}

export function HoverButton({
  icon,
  hoverIcon,
  width = hoverButtonWidth(icon),
  iconSize = 13,
  label,
  onPress,
  ctx,
}: {
  icon: string;
  hoverIcon?: string;
  width?: number;
  iconSize?: number;
  label: string;
  onPress(): void;
  ctx: Pick<Ctx, "p" | "g">;
}) {
  const [hovered, setHovered] = useState(false);
  const { p } = ctx;
  const archive = icon === "Archive";
  const highlight = hovered ? p.pressed : "transparent";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={(e) => {
        e.stopPropagation();
        onPress();
      }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        width,
        flexShrink: 0,
        overflow: "visible",
        height: ctx.g.titleLine,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: archive ? "transparent" : highlight,
      }}
    >
      {/* The status dot slot can be just 8px wide. Center the highlight independently. */}
      <View pointerEvents="none" style={{
        width: archive ? 18 : iconSize,
        height: archive ? 18 : iconSize,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        ...(archive ? { borderRadius: 5, backgroundColor: highlight } : {}),
      }}>
        <Icon name={hovered && hoverIcon ? hoverIcon : icon} size={iconSize} color={hovered ? p.foreground : p.muted} />
      </View>
    </Pressable>
  );
}

/** The pin orders siblings; the bookmark denotes a separate shortcut. Color isn't the only cue. */
export function PinMark({ shortcut, level, ctx, shortcutAction }: {
  shortcut: boolean; level: boolean; ctx: Pick<Ctx, "p" | "g">; shortcutAction?: ContextMenuItem;
}) {
  if (!shortcut && !level) return null;
  return (
    <View style={{ height: ctx.g.titleLine, flexDirection: "row", alignItems: "center", gap: 2 }}>
      {level ? <View style={{ transform: [{ translateY: 1 }] }}><Icon name="Pin" size={11} color={ctx.p.accent} /></View> : null}
      {shortcut ? shortcutAction && !shortcutAction.disabled ? (
        <HoverButton icon="Bookmark" hoverIcon="BookmarkMinus" width={11} iconSize={11}
          label={shortcutAction.label} onPress={shortcutAction.onPress} ctx={ctx} />
      ) : <Icon name="Bookmark" size={11} color={ctx.p.muted} /> : null}
    </View>
  );
}

export function titleStyle(ctx: Ctx, emphasized: boolean, active = false) {
  return {
    flex: 1,
    minWidth: 0,
    color: ctx.p.foreground,
    fontSize: ctx.g.titleFontSize,
    lineHeight: ctx.g.titleLine,
    fontWeight: active && ctx.settings.boldActiveTitle ? "600" : "400",
    opacity: emphasized ? 1 : 0.78,
    // The layout stays left to right in every language; without this, react-native-web aligns
    // Arabic text to the right, away from its icon.
    textAlign: "left",
  } as const;
}

// ── Rows ───────────────────────────────────────────────────────────────

export function Glyph({ name, ctx }: { name: string; ctx: Ctx }) {
  return (
    <View style={{ width: 16, height: ctx.g.titleLine, alignItems: "center", justifyContent: "center" }}>
      <Icon name={name} size={14} color={ctx.p.muted} />
    </View>
  );
}

/**
 * Props for the row or header an item is dragged by. A press on it only records the item: the drag
 * itself is caught by the list (see `useListDrag`), because react-native-web asks only the pressed
 * element's common ancestors with the element under the pointer, and after a quick move that is no
 * longer the row.
 */
export function useDragSource(target: DragTarget | null, ctx: Ctx) {
  const latest = useRef(ctx);
  latest.current = ctx;
  return useMemo(
    () =>
      target
        ? {
            onStartShouldSetResponderCapture: () => {
              latest.current.pressed(target);
              return false;
            },
            ref: (node: View | null) => latest.current.register(target, "head", node),
          }
        : {},
    [target],
  );
}
