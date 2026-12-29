import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { usePaseo, useTranslation, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import type { KeyedStore } from "./keyed-store";
import { TITLE_LINE, type Palette } from "./look";
import { sidebarText } from "./sidebar-strings";

export type ArchiveTarget =
  | {
      kind: "workspace";
      ref: WorkspaceRef;
      worktree: boolean;
      hasChanges: boolean;
      changesUnknown?: boolean;
    }
  | { kind: "agent"; ref: AgentRef };

export interface ArchiveState {
  confirming: boolean;
  pending: boolean;
  begin(): void;
  cancel(): void;
  confirm(): void;
}

type ArchiveOptions = {
  enabled: boolean;
  inactive?: boolean;
  emptyWorkspace?: Pick<KeyedStore<string | null>, "get">;
  descendants: number;
  lastChat?: { key: string; byWorkspace: Pick<KeyedStore<string | null>, "get"> };
};

export type ArchiveConfirmationReason =
  | "worktreeChanges"
  | "worktree"
  | "descendants"
  | "explicitWorkspace";

/** Exact reasons why an archive requires confirmation instead of running immediately. */
export function archiveConfirmationReasons(
  target: ArchiveTarget,
  descendants: number,
  isLastChat: boolean,
): ArchiveConfirmationReason[] {
  const reasons: ArchiveConfirmationReason[] = [];
  if (target.kind === "workspace") {
    if (target.worktree) {
      reasons.push(target.hasChanges ? "worktreeChanges" : "worktree");
    }
    if (!isLastChat) {
      reasons.push("explicitWorkspace");
    }
  }
  if (descendants > 0) {
    reasons.push("descendants");
  }
  return reasons;
}

/** Chat-only operations leave the workspace intact. Unknown worktree stats still need review. */
export function canQuickArchiveInactive(target: ArchiveTarget): boolean {
  return target.kind === "agent" || !target.worktree || (!target.hasChanges && !target.changesUnknown);
}

export function shouldArchiveImmediately(
  target: ArchiveTarget,
  descendants: number,
  isLastChat: boolean,
  inactive = false,
): boolean {
  if (inactive) return canQuickArchiveInactive(target);
  return archiveConfirmationReasons(target, descendants, isLastChat).length === 0;
}

export function useArchive(target: ArchiveTarget | null, { enabled, inactive, descendants, lastChat, emptyWorkspace }: ArchiveOptions): ArchiveState {
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  // A last-chat confirmation belongs to that chat, not any row that later represents the workspace.
  const lastChatKey = lastChat?.key;
  const membership = lastChat?.byWorkspace ?? emptyWorkspace;
  const targetKey = target ? JSON.stringify([target.kind, target.ref.key, lastChatKey ?? null, !!emptyWorkspace]) : null;
  const [confirmation, setConfirmation] = useState<{ key: string } | null>(null);
  const openConfirmation = useRef(confirmation);
  const confirming = confirmation !== null && confirmation.key === targetKey;
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const cancel = useCallback(() => {
    if (inFlight.current) return;
    openConfirmation.current = null;
    setConfirmation(null);
  }, []);
  // Menus retain callbacks after the row rerenders. Only act on a current, committed target.
  const latest = useRef({ target, targetKey, enabled, inactive, descendants, lastChatKey, membership });
  useLayoutEffect(() => {
    latest.current = { target, targetKey, enabled, inactive, descendants, lastChatKey, membership };
    if (openConfirmation.current && openConfirmation.current.key !== targetKey) cancel();
    return () => { latest.current.enabled = false; };
  }, [target, targetKey, enabled, inactive, descendants, lastChatKey, membership, cancel]);

  const currentTarget = useCallback((key: string) => {
    const current = latest.current;
    const target = current.target;
    if (!target || current.targetKey !== key || !current.enabled || inFlight.current) return null;
    // The membership store can see a new chat before this row has rerendered.
    // An empty workspace has no entry. A null entry means multiple chats.
    if (current.membership && current.membership.get(target.ref.key) !== current.lastChatKey) return null;
    return target;
  }, []);
  const run = useCallback((key: string) => {
    const target = currentTarget(key);
    if (!target) return;
    inFlight.current = true;
    setPending(true);
    const archive = async () => {
      if (target.kind === "workspace") {
        const result = await paseo.workspaces.ref(target.ref).archive();
        if (result.error || !result.archivedAt) throw new Error(result.error ?? t("archiveFailed"));
      } else {
        await paseo.agents.ref(target.ref).archive();
      }
      toast.show(t("archiveDone"));
    };
    void archive()
      .catch((error: unknown) => toast.error(error instanceof Error ? error.message : t("archiveFailed")))
      .finally(() => {
        inFlight.current = false;
        setPending(false);
        cancel();
      });
  }, [currentTarget, paseo, toast, t, cancel]);

  return {
    confirming,
    pending,
    begin: useCallback(() => {
      if (targetKey === null || openConfirmation.current?.key === targetKey) return;
      const target = currentTarget(targetKey);
      if (!target) return;
      const { descendants, lastChatKey, membership, inactive } = latest.current;
      const empty = membership !== undefined && lastChatKey === undefined && descendants === 0;
      if (shouldArchiveImmediately(target, descendants, lastChatKey !== undefined, inactive || empty)) {
        run(targetKey);
      } else {
        const next = { key: targetKey };
        openConfirmation.current = next;
        setConfirmation(next);
      }
    }, [targetKey, currentTarget, run]),
    cancel,
    confirm: useCallback(() => {
      if (confirmation && confirmation === openConfirmation.current && confirmation.key === targetKey) run(confirmation.key);
    }, [confirmation, targetKey, run]),
  };
}

type ArchiveReasonKey =
  | "archiveReasonWorktreeChanges"
  | "archiveReasonWorktree"
  | "archiveReasonDescendants"
  | "archiveReasonExplicitWorkspace";

function formatArchiveReasons(
  reasons: readonly ArchiveConfirmationReason[],
  descendants: number,
  t: (key: ArchiveReasonKey, params?: Record<string, string | number>) => string,
): string[] {
  return reasons.map((reason) => {
    switch (reason) {
      case "worktreeChanges":
        return t("archiveReasonWorktreeChanges");
      case "worktree":
        return t("archiveReasonWorktree");
      case "descendants":
        return t("archiveReasonDescendants", { n: descendants });
      case "explicitWorkspace":
        return t("archiveReasonExplicitWorkspace");
    }
  });
}

export function WorkspaceArchiveModal({ state, title, target, descendants = 0, explicit = true, p, enabled }: {
  state: ArchiveState;
  title: string;
  target: Extract<ArchiveTarget, { kind: "workspace" }>;
  descendants?: number;
  explicit?: boolean;
  p: Palette;
  enabled: boolean;
}) {
  const { t } = useTranslation(sidebarText);
  if (!state.confirming) return null;
  const reasons = formatArchiveReasons(archiveConfirmationReasons(target, descendants, !explicit), descendants, t);
  const parts: string[] = [t("archiveWorkspaceContents")];
  if (target.worktree) {
    parts.push(t(target.hasChanges ? "archiveWorktreeChanges" : "archiveWorktree"));
  }
  if (descendants > 0) {
    parts.push(t("archiveDescendants"));
  }
  const warning = parts.length > 1 ? parts.map((part) => `• ${part}`).join("\n") : parts[0];
  return <ArchiveModal
    state={state}
    title={title}
    warning={warning}
    reasons={reasons}
    danger={target.worktree}
    p={p}
    confirmHidden={!enabled}
    error={!enabled && !state.pending ? t("archiveBecameBlocked") : undefined}
    labels={{ heading: t("archiveWorkspaceTitle"), icon: "Archive", confirm: t("archiveWorkspace"), pending: t("archiving"), cancel: t("cancel") }}
  />;
}

/** Trailing button shown on hover in place of the status mark. */
export function ArchiveButton({ onPress, label, p }: { onPress(): void; label?: string; p: Palette }) {
  const [hovered, setHovered] = useState(false);
  const { t } = useTranslation(sidebarText);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? t("archive")}
      hitSlop={6}
      onPress={onPress}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        width: 20,
        height: TITLE_LINE,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered ? p.pressed : "transparent",
      }}
    >
      <Icon name="Archive" size={13} color={hovered ? p.foreground : p.muted} />
    </Pressable>
  );
}

type ArchiveModalProps = {
  state: ArchiveState;
  title: string;
  danger: boolean;
  p: Palette;
  /** Explicit reasons why confirmation was required, shown in the dialog. */
  reasons?: readonly string[];
  /** Why the last attempt failed, under the warning. The dialog stays open to show it. */
  error?: string | null;
  /** Nothing to confirm (the action cannot run from here): only the cancel button is shown. */
  confirmHidden?: boolean;
  /** Overrides for dialogs other than archive, such as removing a project. */
  labels?: { heading: string; icon: string; confirm: string; pending: string; cancel: string };
} & ({ warning: string } | { target: ArchiveTarget; descendants: number });

/** Confirmation dialog. Rendered beside the row, not inside it, so presses in the dialog never
 *  reach the row's own press handler through the portal. Short-circuits when closed so idle
 *  sidebar rows never mount hidden modal subtrees. */
export function ArchiveModal(props: ArchiveModalProps) {
  if (!props.state.confirming) return null;
  return <ArchiveModalInner {...props} />;
}

function ArchiveModalInner({
  state,
  title,
  danger,
  p,
  reasons: explicitReasons,
  labels,
  error,
  confirmHidden,
  ...content
}: ArchiveModalProps) {
  const { t } = useTranslation(sidebarText);
  const l = labels ?? { heading: t("archiveTitle"), icon: "Archive", confirm: t("archiveChat"), pending: t("archiving"), cancel: t("cancel") };
  let warning: string;
  let reasons: readonly string[] = explicitReasons ?? [];
  if ("warning" in content) {
    warning = content.warning;
  } else {
    const { target, descendants } = content;
    if (explicitReasons === undefined) {
      reasons = formatArchiveReasons(archiveConfirmationReasons(target, descendants, true), descendants, t);
    }
    const parts: string[] = [];
    if (target.kind === "workspace" && target.worktree) {
      parts.push(t(target.hasChanges ? "archiveWorktreeChanges" : "archiveWorktree"));
    }
    if (descendants > 0) parts.push(t("archiveDescendants"));
    // One line per consequence: run together, the folder warnings got lost among the counts.
    warning = parts.length ? parts.map((part) => `• ${part}`).join("\n") : t("archiveMove");
  }
  return (
    <Modal
      title={l.heading}
      icon={<Icon name={l.icon} size={16} color={danger ? p.danger : p.foreground} />}
      open={state.confirming}
      onOpenChange={(open) => {
        if (!open && !state.pending) state.cancel();
      }}
    >
      <Modal.Content>
        <Text numberOfLines={2} style={{ color: p.foreground, fontSize: 14, fontWeight: "600" }}>
          {title}
        </Text>
        {reasons.length > 0 ? (
          <View
            style={{
              borderRadius: 8,
              borderWidth: 1,
              borderColor: p.guide,
              paddingHorizontal: 10,
              paddingVertical: 8,
              gap: 4,
            }}
          >
            <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600" }}>
              {t("archiveReasonHeading")}
            </Text>
            {reasons.map((reason, idx) => (
              <Text key={idx} style={{ color: danger ? p.danger : p.foreground, fontSize: 12, lineHeight: 18 }}>
                • {reason}
              </Text>
            ))}
          </View>
        ) : null}
        <Text style={{ color: danger ? p.danger : p.muted, fontSize: 13, lineHeight: 19 }}>
          {warning}
        </Text>
        {error ? (
          <Text selectable style={{ color: p.danger, fontSize: 13, lineHeight: 19 }}>
            {error}
          </Text>
        ) : null}
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l.cancel}
            disabled={state.pending}
            onPress={state.cancel}
            style={({ pressed }) => ({
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: p.guide,
              backgroundColor: pressed ? p.pressed : "transparent",
            })}
          >
            <Text style={{ color: p.foreground, fontSize: 13 }}>{l.cancel}</Text>
          </Pressable>
          {confirmHidden ? null : <Pressable
            accessibilityRole="button"
            accessibilityLabel={l.confirm}
            disabled={state.pending}
            onPress={state.confirm}
            style={({ pressed }) => ({
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: danger ? p.danger : p.foreground,
              opacity: state.pending ? 0.6 : pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: danger ? "#ffffff" : p.background, fontSize: 13, fontWeight: "600" }}>
              {state.pending ? l.pending : l.confirm}
            </Text>
          </Pressable>}
        </View>
      </Modal.Content>
    </Modal>
  );
}
