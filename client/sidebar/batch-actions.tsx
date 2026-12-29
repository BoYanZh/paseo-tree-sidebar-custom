import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  usePaseo,
  useTranslation,
  type AgentRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { canQuickArchiveInactive, type ArchiveTarget } from "../archive";
import type { Palette } from "../look";
import { sidebarText } from "../sidebar-strings";
import { requestAndConfirmAiRetitle, type WorkspaceMetadataHandle } from "../../shared/retitle-signal";
import { useRetitleAvailable } from "../retitle";
import {
  batchArchiveConfirmationReasons,
  formatBatchReferences,
  partitionArchiveCandidates,
  resolveBatchPinTarget,
  shouldBatchArchiveImmediately,
} from "../../shared/sidebar-selection";
import type { ContextMenuItem } from "./context-menu";
import { extText } from "./ext-strings";

export interface SelectedRowDescriptor {
  readonly key: string;
  readonly kind: "workspace" | "agent";
  readonly label: string;
  readonly workspaceRef: WorkspaceRef | null;
  readonly agentRef: AgentRef | null;
  readonly pinned: boolean;
  readonly inactive?: boolean;
  readonly canArchive: boolean;
  readonly worktree: boolean;
  readonly hasChanges: boolean;
  readonly descendants?: number;
  readonly archiveTarget: ArchiveTarget | null;
  readonly activeTurn: boolean;
  readonly copyRefId: string;
}

export interface BatchItemResult {
  readonly key: string;
  readonly label: string;
  readonly status: "ok" | "error" | "skipped";
  readonly error?: string;
}

export interface BatchArchiveInitialState {
  readonly items: readonly SelectedRowDescriptor[];
  readonly results: BatchItemResult[];
}

async function executeBatchArchive(
  paseo: ReturnType<typeof usePaseo>,
  targets: readonly SelectedRowDescriptor[],
  labels: { missingTarget: string; archiveFailed: string },
): Promise<{ results: BatchItemResult[]; succeededKeys: string[]; hasErrors: boolean }> {
  const results: BatchItemResult[] = [];
  const succeededKeys: string[] = [];

  for (const item of targets) {
    const target = item.archiveTarget;
    if (!target) {
      results.push({ key: item.key, label: item.label, status: "skipped", error: labels.missingTarget });
      continue;
    }
    try {
      if (target.kind === "workspace") {
        const res = await paseo.workspaces.ref(target.ref).archive();
        if (res.error) throw new Error(res.error);
      } else {
        await paseo.agents.ref(target.ref).archive();
      }
      succeededKeys.push(item.key);
      results.push({ key: item.key, label: item.label, status: "ok" });
    } catch (error) {
      results.push({
        key: item.key,
        label: item.label,
        status: "error",
        error: error instanceof Error ? error.message : labels.archiveFailed,
      });
    }
  }

  return {
    results,
    succeededKeys,
    hasErrors: results.some((r) => r.status === "error"),
  };
}

function uniqueWorkspaceItems(
  items: readonly SelectedRowDescriptor[],
): readonly SelectedRowDescriptor[] {
  const seen = new Set<string>();
  const out: SelectedRowDescriptor[] = [];
  for (const item of items) {
    if (!item.workspaceRef) continue;
    if (seen.has(item.workspaceRef.key)) continue;
    seen.add(item.workspaceRef.key);
    out.push(item);
  }
  return out;
}

function uniqueAgentItems(
  items: readonly SelectedRowDescriptor[],
): { sendable: readonly SelectedRowDescriptor[]; skipped: readonly SelectedRowDescriptor[] } {
  const seen = new Set<string>();
  const sendable: SelectedRowDescriptor[] = [];
  const skipped: SelectedRowDescriptor[] = [];
  for (const item of items) {
    if (!item.agentRef) {
      skipped.push(item);
      continue;
    }
    if (seen.has(item.agentRef.key)) continue;
    seen.add(item.agentRef.key);
    sendable.push(item);
  }
  return { sendable, skipped };
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export interface BatchController {
  readonly busy: boolean;
  readonly archiveOpen: boolean;
  readonly archiveInitialState: BatchArchiveInitialState | null;
  readonly broadcastOpen: boolean;
  readonly workspaceItems: readonly SelectedRowDescriptor[];
  /** Selected workspaces whose host has a title plugin to answer AI rename. */
  readonly retitleItems: readonly SelectedRowDescriptor[];
  /** Selected chats or empty workspaces that can be added to or removed from Shortcuts. */
  readonly pinItems: readonly SelectedRowDescriptor[];
  readonly pinTarget: boolean;
  openArchive(): boolean;
  closeArchive(): void;
  openBroadcast(): void;
  closeBroadcast(): void;
  runPin(): void;
  runAiRetitle(): void;
  runCopyRef(): void;
  buildBatchMenuItems(): ContextMenuItem[];
}

export function useBatchController(options: {
  selectedItems: readonly SelectedRowDescriptor[];
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
  clearSelection(): void;
  removeKeys(keys: readonly string[]): void;
}): BatchController {
  const { selectedItems, clearSelection, setTopPinned, removeKeys } = options;
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const [busy, setBusy] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveInitialState, setArchiveInitialState] = useState<BatchArchiveInitialState | null>(null);
  const [broadcastOpen, setBroadcastOpen] = useState(false);

  const workspaceItems = useMemo(() => uniqueWorkspaceItems(selectedItems), [selectedItems]);
  const retitleAvailable = useRetitleAvailable();
  const retitleItems = useMemo(
    () => workspaceItems.filter((item) => retitleAvailable(item.workspaceRef?.hostId)),
    [workspaceItems, retitleAvailable],
  );
  const pinItems = useMemo(
    () => selectedItems.filter((item) => item.agentRef !== null || item.workspaceRef !== null),
    [selectedItems],
  );
  const pinTarget = useMemo(() => resolveBatchPinTarget(pinItems), [pinItems]);

  const runPin = useCallback(() => {
    if (busy || pinItems.length === 0) return;
    setBusy(true);
    // Agent pins are one saved list: written once for the whole selection.
    const agentKeys = pinItems.flatMap((item) => (item.agentRef ? [item.agentRef.key] : []));
    if (agentKeys.length > 0) setTopPinned(agentKeys, pinTarget);
    void runWithConcurrency(pinItems, 4, async (item) => {
      try {
        if (item.agentRef) {
          // A workspace pinned before pins moved to agents unpins with its row.
          if (!pinTarget && item.workspaceRef) await paseo.workspaces.ref(item.workspaceRef).setPinned(false);
        } else {
          await paseo.workspaces.ref(item.workspaceRef!).setPinned(pinTarget);
        }
        return true;
      } catch {
        return false;
      }
    })
      .then((outcomes) => {
        const ok = outcomes.filter(Boolean).length;
        const failed = outcomes.length - ok;
        if (failed === 0) {
          toast.show(
            pinTarget ? te("batchPinDone", { n: ok }) : te("batchUnpinDone", { n: ok }),
          );
        } else {
          toast.error(te("batchPartialFailed", { ok, failed }));
        }
      })
      .finally(() => setBusy(false));
  }, [busy, pinItems, paseo, pinTarget, setTopPinned, toast, te]);

  const runAiRetitle = useCallback(() => {
    if (busy || retitleItems.length === 0) return;
    setBusy(true);
    const baseNow = Date.now();
    void runWithConcurrency(retitleItems, 4, async (item, idx) => {
      try {
        return await requestAndConfirmAiRetitle(
          paseo.workspaces.ref(item.workspaceRef!) as unknown as WorkspaceMetadataHandle,
          item.agentRef?.id ?? null,
          baseNow + idx,
        );
      } catch {
        return "failed" as const;
      }
    })
      .then((outcomes) => {
        const ok = outcomes.filter((o) => o === "taken").length;
        const unanswered = outcomes.filter((o) => o === "unanswered").length;
        const failed = outcomes.length - ok - unanswered;
        if (failed === 0 && unanswered === 0) {
          toast.show(te("batchAiRetitleDone", { n: ok }));
        } else if (failed === 0 && ok === 0) {
          toast.error(te("batchAiRetitleUnanswered", { n: unanswered }));
        } else if (ok === 0 && unanswered === 0) {
          toast.error(te("aiRetitleFailed"));
        } else {
          toast.error(te("batchPartialFailed", { ok, failed: failed + unanswered }));
        }
      })
      .finally(() => setBusy(false));
  }, [busy, retitleItems, paseo, toast, te]);

  const runCopyRef = useCallback(() => {
    if (selectedItems.length === 0) return;
    const text = formatBatchReferences(selectedItems);
    copyText(text)
      .then(() => toast.show(te("batchCopiedRefs", { n: selectedItems.length })))
      .catch(() => toast.error(te("copyFailed")));
  }, [selectedItems, toast, te]);

  const openArchive = useCallback((): boolean => {
    if (busy || selectedItems.length === 0) return false;
    const partition = partitionArchiveCandidates(selectedItems);
    const inactive = selectedItems.every((item) => item.inactive);
    const immediate = inactive
      ? partition.archivable.every(({ archiveTarget: target }) =>
          target && canQuickArchiveInactive(target))
      : shouldBatchArchiveImmediately(partition);
    if (immediate) {
      if (partition.runningSkipped.length) {
        removeKeys(partition.runningSkipped.map((item) => item.key));
        toast.show(te("batchArchiveSkipped", { n: partition.runningSkipped.length }));
      }
      if (!partition.archivable.length) return false;
      const targets = partition.archivable;
      setBusy(true);
      void executeBatchArchive(paseo, targets, {
        missingTarget: te("batchMissingTarget"),
        archiveFailed: ts("archiveFailed"),
      })
        .then(({ results, succeededKeys, hasErrors }) => {
          if (succeededKeys.length > 0) removeKeys?.(succeededKeys);
          if (!hasErrors) {
            toast.show(te("batchArchiveDone", { n: succeededKeys.length }));
          } else {
            setArchiveInitialState({ items: targets, results });
            setArchiveOpen(true);
          }
        })
        .finally(() => setBusy(false));
      return false;
    }
    setArchiveInitialState(null);
    setArchiveOpen(true);
    return true;
  }, [busy, selectedItems, paseo, te, ts, removeKeys, toast]);

  const openBroadcast = useCallback(() => {
    if (selectedItems.length > 0) setBroadcastOpen(true);
  }, [selectedItems.length]);

  const buildBatchMenuItems = useCallback((): ContextMenuItem[] => {
    const hasPinnable = pinItems.length > 0;
    const hasSendable = selectedItems.some((item) => item.agentRef !== null);
    const hasArchivable = selectedItems.some((item) => item.canArchive);
    const retitle: ContextMenuItem[] =
      retitleItems.length > 0
        ? [
            {
              id: "batch-ai-retitle",
              label: te("batchAiRetitle", { n: retitleItems.length }),
              icon: "Sparkles",
              disabled: busy,
              onPress: runAiRetitle,
            },
          ]
        : [];
    return [
      ...retitle,
      {
        id: "batch-shortcut",
        label: pinTarget
          ? te("batchPin", { n: pinItems.length })
          : te("batchUnpin", { n: pinItems.length }),
        icon: pinTarget ? "Bookmark" : "BookmarkMinus",
        disabled: !hasPinnable || busy,
        disabledReason: !hasPinnable ? te("batchNoWorkspaces") : undefined,
        onPress: runPin,
      },
      {
        id: "batch-broadcast",
        label: te("batchBroadcast", { n: selectedItems.length }),
        icon: "Send",
        disabled: !hasSendable || busy,
        disabledReason: !hasSendable ? te("batchNoAgents") : undefined,
        onPress: openBroadcast,
      },
      {
        id: "batch-copy-ref",
        label: te("batchCopyRef", { n: selectedItems.length }),
        icon: "Copy",
        separatorBefore: true,
        onPress: runCopyRef,
      },
      {
        id: "batch-archive",
        label: te("batchArchive", { n: selectedItems.length }),
        icon: "Archive",
        separatorBefore: true,
        danger: true,
        disabled: !hasArchivable || busy,
        disabledReason: !hasArchivable ? te("archiveBlocked") : undefined,
        onPress: openArchive,
      },
      {
        id: "batch-clear",
        label: te("batchClear"),
        icon: "X",
        separatorBefore: true,
        onPress: clearSelection,
      },
    ];
  }, [
    pinItems.length,
    retitleItems.length,
    selectedItems,
    busy,
    pinTarget,
    te,
    ts,
    runAiRetitle,
    runPin,
    openBroadcast,
    runCopyRef,
    openArchive,
    clearSelection,
  ]);

  return {
    busy,
    archiveOpen,
    archiveInitialState,
    broadcastOpen,
    workspaceItems,
    retitleItems,
    pinItems,
    pinTarget,
    openArchive,
    closeArchive: useCallback(() => {
      setArchiveOpen(false);
      setArchiveInitialState(null);
    }, []),
    openBroadcast,
    closeBroadcast: useCallback(() => setBroadcastOpen(false), []),
    runPin,
    runAiRetitle,
    runCopyRef,
    buildBatchMenuItems,
  };
}

/** Compact floating action bar pinned to the bottom of the sidebar while multi-selecting. */
export function BatchActionBar({
  count,
  totalVisible,
  controller,
  onSelectAllVisible,
  onClear,
  p,
}: {
  count: number;
  totalVisible: number;
  controller: BatchController;
  onSelectAllVisible(): void;
  onClear(): void;
  p: Palette;
}) {
  const { t: te } = useTranslation(extText);
  const hasSelection = count > 0;
  const hasPinnable = controller.pinItems.length > 0;

  return (
    <View
      style={{
        borderTopWidth: 1,
        borderTopColor: p.guide,
        backgroundColor: p.background,
        paddingHorizontal: 10,
        paddingVertical: 8,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="CheckSquare" size={13} color={p.accent} />
          <Text style={{ color: p.foreground, fontSize: 12, fontWeight: "600" }}>
            {te("batchSelectedCount", { n: count })}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {totalVisible > 0 && count < totalVisible ? (
            <Pressable
              accessibilityRole="button"
              onPress={onSelectAllVisible}
              hitSlop={4}
              style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
            >
              <Text style={{ color: p.accent, fontSize: 11, fontWeight: "600" }}>
                {te("batchSelectAll")}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={onClear}
            hitSlop={4}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon name="X" size={12} color={p.muted} />
            <Text style={{ color: p.muted, fontSize: 11 }}>{te("batchClearShort")}</Text>
          </Pressable>
        </View>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
        {controller.retitleItems.length > 0 ? (
          <BarActionButton
            icon="Sparkles"
            label={te("batchAiRetitleShort")}
            disabled={controller.busy}
            onPress={controller.runAiRetitle}
            p={p}
          />
        ) : null}
        <BarActionButton
          icon={controller.pinTarget ? "Bookmark" : "BookmarkMinus"}
          label={controller.pinTarget ? te("pin") : te("unpin")}
          disabled={!hasPinnable || controller.busy}
          onPress={controller.runPin}
          p={p}
        />
        <BarActionButton
          icon="Send"
          label={te("batchBroadcastShort")}
          disabled={!hasSelection || controller.busy}
          onPress={controller.openBroadcast}
          p={p}
        />
        <BarActionButton
          icon="Copy"
          label={te("batchCopyShort")}
          disabled={!hasSelection || controller.busy}
          onPress={controller.runCopyRef}
          p={p}
        />
        <BarActionButton
          icon="Archive"
          label={te("batchArchiveShort")}
          danger
          disabled={!hasSelection || controller.busy}
          onPress={controller.openArchive}
          p={p}
        />
      </View>
    </View>
  );
}

function BarActionButton({
  icon,
  label,
  danger,
  disabled,
  onPress,
  p,
}: {
  icon: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onPress(): void;
  p: Palette;
}) {
  const color = danger ? p.danger : p.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: danger ? p.danger : p.guide,
        backgroundColor: pressed ? p.pressed : "transparent",
        opacity: disabled ? 0.42 : 1,
      })}
    >
      <Icon name={icon} size={12} color={color} />
      <Text style={{ color, fontSize: 11, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

/** Confirmation + per-item result modal for archiving multiple selected rows. */
export function BatchArchiveModal({
  open,
  items,
  initialState,
  onClose,
  onArchivedKeys,
  p,
}: {
  open: boolean;
  items: readonly SelectedRowDescriptor[];
  initialState?: BatchArchiveInitialState | null;
  onClose(): void;
  onArchivedKeys(keys: readonly string[]): void;
  p: Palette;
}) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<BatchItemResult[] | null>(null);
  const [snapshotItems, setSnapshotItems] = useState<readonly SelectedRowDescriptor[]>([]);

  useEffect(() => {
    if (open) {
      setSnapshotItems(initialState ? initialState.items : items);
      setResults(initialState ? initialState.results : null);
      setRunning(false);
    }
  }, [open, initialState]);

  const partition = useMemo(() => partitionArchiveCandidates(snapshotItems), [snapshotItems]);
  const confirmationReasons = useMemo(() => {
    return batchArchiveConfirmationReasons(partition).map((reason) => {
      switch (reason) {
        case "runningSkipped":
          return te("batchArchiveReasonRunning", { n: partition.runningSkipped.length });
        case "worktreeChanges":
          return te("batchArchiveReasonWorktreeChanges", {
            worktrees: partition.worktreeCount,
            changes: partition.withChangesCount,
          });
        case "worktree":
          return te("batchArchiveReasonWorktree", { worktrees: partition.worktreeCount });
        case "descendants":
          return te("batchArchiveReasonDescendants", { n: partition.withDescendantsCount });
      }
    });
  }, [partition, te]);

  const execute = useCallback(
    async (targets: readonly SelectedRowDescriptor[]) => {
      if (running || targets.length === 0) return;
      setRunning(true);
      const { results: nextResults, succeededKeys, hasErrors } = await executeBatchArchive(
        paseo,
        targets,
        {
          missingTarget: te("batchMissingTarget"),
          archiveFailed: ts("archiveFailed"),
        },
      );

      if (succeededKeys.length > 0) {
        onArchivedKeys(succeededKeys);
      }

      setRunning(false);
      if (!hasErrors) {
        toast.show(te("batchArchiveDone", { n: succeededKeys.length }));
        onClose();
      } else {
        setResults(nextResults);
      }
    },
    [running, paseo, te, ts, onArchivedKeys, toast, onClose],
  );

  const failedItems = useMemo(() => {
    if (!results) return [];
    const failedKeys = new Set(results.filter((r) => r.status === "error").map((r) => r.key));
    return snapshotItems.filter((item) => failedKeys.has(item.key));
  }, [results, snapshotItems]);

  return (
    <Modal
      title={te("batchArchiveTitle", { n: snapshotItems.length })}
      icon={<Icon name="Archive" size={16} color={p.danger} />}
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !running) onClose();
      }}
    >
      <Modal.Content>
        {!results ? (
          <>
            <Text style={{ color: p.foreground, fontSize: 13, lineHeight: 19 }}>
              {te("batchArchiveSummary", {
                archivable: partition.archivable.length,
                skipped: partition.runningSkipped.length,
              })}
            </Text>
            {confirmationReasons.length > 0 ? (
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
                  {ts("archiveReasonHeading")}
                </Text>
                {confirmationReasons.map((reason, idx) => (
                  <Text
                    key={idx}
                    style={{
                      color: partition.worktreeCount > 0 ? p.danger : p.foreground,
                      fontSize: 12,
                      lineHeight: 18,
                    }}
                  >
                    • {reason}
                  </Text>
                ))}
              </View>
            ) : null}
            {partition.worktreeCount > 0 || partition.withChangesCount > 0 ? (
              <Text style={{ color: p.danger, fontSize: 12, lineHeight: 18 }}>
                {te("batchArchiveDanger", {
                  worktrees: partition.worktreeCount,
                  changes: partition.withChangesCount,
                })}
              </Text>
            ) : null}
            {partition.runningSkipped.length > 0 ? (
              <View
                style={{
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: p.guide,
                  padding: 8,
                  gap: 4,
                  maxHeight: 120,
                }}
              >
                <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600" }}>
                  {te("batchArchiveSkippedHeading")}
                </Text>
                <ScrollView>
                  {partition.runningSkipped.map((item) => (
                    <Text key={item.key} numberOfLines={1} style={{ color: p.muted, fontSize: 12 }}>
                      · {item.label}
                    </Text>
                  ))}
                </ScrollView>
              </View>
            ) : null}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <Pressable
                accessibilityRole="button"
                disabled={running}
                onPress={onClose}
                style={({ pressed }) => ({
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: p.guide,
                  backgroundColor: pressed ? p.pressed : "transparent",
                })}
              >
                <Text style={{ color: p.foreground, fontSize: 13 }}>{ts("cancel")}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={running || partition.archivable.length === 0}
                onPress={() => void execute(partition.archivable)}
                style={({ pressed }) => ({
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: p.danger,
                  opacity:
                    running || partition.archivable.length === 0 ? 0.5 : pressed ? 0.85 : 1,
                })}
              >
                <Text style={{ color: "#ffffff", fontSize: 13, fontWeight: "600" }}>
                  {running
                    ? ts("archiving")
                    : te("batchArchiveConfirm", { n: partition.archivable.length })}
                </Text>
              </Pressable>
            </View>
          </>
        ) : (
          <>
            <ResultList results={results} p={p} />
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              {failedItems.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={running}
                  onPress={() => void execute(failedItems)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: p.guide,
                    backgroundColor: pressed ? p.pressed : "transparent",
                  })}
                >
                  <Text style={{ color: p.foreground, fontSize: 13 }}>
                    {te("batchRetryFailed", { n: failedItems.length })}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={onClose}
                style={({ pressed }) => ({
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: p.foreground,
                  opacity: pressed ? 0.85 : 1,
                })}
              >
                <Text style={{ color: p.background, fontSize: 13, fontWeight: "600" }}>
                  {te("batchDone")}
                </Text>
              </Pressable>
            </View>
          </>
        )}
      </Modal.Content>
    </Modal>
  );
}

/** Confirmation + message composer + per-item result modal for broadcasting to selected sessions. */
export function BatchBroadcastModal({
  open,
  items,
  onClose,
  p,
}: {
  open: boolean;
  items: readonly SelectedRowDescriptor[];
  onClose(): void;
  p: Palette;
}) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const { t: ts } = useTranslation(sidebarText);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<BatchItemResult[] | null>(null);
  const [snapshotItems, setSnapshotItems] = useState<readonly SelectedRowDescriptor[]>([]);

  useEffect(() => {
    if (open) {
      setSnapshotItems(items);
      setMessage("");
      setResults(null);
      setSending(false);
    }
  }, [open]);

  const { sendable, skipped } = useMemo(() => uniqueAgentItems(snapshotItems), [snapshotItems]);

  const execute = useCallback(
    async (targets: readonly SelectedRowDescriptor[]) => {
      const text = message.trim();
      if (!text || sending || targets.length === 0) return;
      setSending(true);

      const sentResults = await runWithConcurrency<SelectedRowDescriptor, BatchItemResult>(
        targets,
        3,
        async (item) => {
          try {
            const handle = paseo.agents.ref(item.agentRef!);
            const snapshot = await handle.refresh();
            if (!snapshot || snapshot.agent.archivedAt) {
              return {
                key: item.key,
                label: item.label,
                status: "error",
                error: te("batchMissingTarget"),
              };
            }
            await handle.send(text, { activeTurnBehavior: "steer" });
            return { key: item.key, label: item.label, status: "ok" };
          } catch (error) {
            return {
              key: item.key,
              label: item.label,
              status: "error",
              error: error instanceof Error ? error.message : te("batchSendFailed"),
            };
          }
        },
      );

      const skippedResults: BatchItemResult[] = skipped.map((item) => ({
        key: item.key,
        label: item.label,
        status: "skipped",
        error: te("batchSkippedNoAgent"),
      }));

      const merged = [...sentResults, ...skippedResults];
      setResults(merged);
      setSending(false);

      const okCount = sentResults.filter((r) => r.status === "ok").length;
      const failCount = sentResults.length - okCount;
      if (failCount === 0 && skipped.length === 0) {
        toast.show(te("batchBroadcastDone", { n: okCount }));
      }
    },
    [message, sending, paseo, skipped, te, toast],
  );

  const failedItems = useMemo(() => {
    if (!results) return [];
    const failedKeys = new Set(results.filter((r) => r.status === "error").map((r) => r.key));
    return sendable.filter((item) => failedKeys.has(item.key));
  }, [results, sendable]);

  return (
    <Modal
      title={te("batchBroadcastTitle", { n: sendable.length })}
      icon={<Icon name="Send" size={16} color={p.foreground} />}
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !sending) onClose();
      }}
    >
      <Modal.Content>
        {!results ? (
          <>
            <TextInput
              autoFocus
              multiline
              numberOfLines={4}
              value={message}
              onChangeText={setMessage}
              placeholder={te("batchBroadcastPlaceholder")}
              placeholderTextColor={p.muted}
              editable={!sending}
              style={{
                color: p.foreground,
                fontSize: 13,
                minHeight: 88,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: p.guide,
                textAlignVertical: "top",
              }}
            />
            <View
              style={{
                borderRadius: 8,
                borderWidth: 1,
                borderColor: p.guide,
                padding: 8,
                gap: 4,
                maxHeight: 150,
              }}
            >
              <Text style={{ color: p.muted, fontSize: 11, fontWeight: "600" }}>
                {te("batchBroadcastTargets", { sendable: sendable.length, skipped: skipped.length })}
              </Text>
              <ScrollView>
                {sendable.map((item) => (
                  <View
                    key={item.key}
                    style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, paddingVertical: 2 }}
                  >
                    <Text numberOfLines={1} style={{ flex: 1, color: p.foreground, fontSize: 12 }}>
                      · {item.label}
                    </Text>
                    <Text style={{ color: item.activeTurn ? p.running : p.muted, fontSize: 11 }}>
                      {item.activeTurn ? te("batchTargetRunningSteer") : te("batchTargetReady")}
                    </Text>
                  </View>
                ))}
                {skipped.map((item) => (
                  <View
                    key={item.key}
                    style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, paddingVertical: 2 }}
                  >
                    <Text numberOfLines={1} style={{ flex: 1, color: p.muted, fontSize: 12 }}>
                      · {item.label}
                    </Text>
                    <Text style={{ color: p.muted, fontSize: 11 }}>{te("batchSkippedNoAgent")}</Text>
                  </View>
                ))}
              </ScrollView>
            </View>
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <Pressable
                accessibilityRole="button"
                disabled={sending}
                onPress={onClose}
                style={({ pressed }) => ({
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: p.guide,
                  backgroundColor: pressed ? p.pressed : "transparent",
                })}
              >
                <Text style={{ color: p.foreground, fontSize: 13 }}>{ts("cancel")}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={sending || sendable.length === 0 || !message.trim()}
                onPress={() => void execute(sendable)}
                style={({ pressed }) => ({
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: p.foreground,
                  opacity:
                    sending || sendable.length === 0 || !message.trim() ? 0.5 : pressed ? 0.85 : 1,
                })}
              >
                <Text style={{ color: p.background, fontSize: 13, fontWeight: "600" }}>
                  {sending
                    ? te("batchSending")
                    : te("batchBroadcastConfirm", { n: sendable.length })}
                </Text>
              </Pressable>
            </View>
          </>
        ) : (
          <>
            <ResultList results={results} p={p} />
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              {failedItems.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={sending}
                  onPress={() => void execute(failedItems)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: p.guide,
                    backgroundColor: pressed ? p.pressed : "transparent",
                  })}
                >
                  <Text style={{ color: p.foreground, fontSize: 13 }}>
                    {sending
                      ? te("batchSending")
                      : te("batchRetryFailed", { n: failedItems.length })}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={onClose}
                style={({ pressed }) => ({
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: p.foreground,
                  opacity: pressed ? 0.85 : 1,
                })}
              >
                <Text style={{ color: p.background, fontSize: 13, fontWeight: "600" }}>
                  {te("batchDone")}
                </Text>
              </Pressable>
            </View>
          </>
        )}
      </Modal.Content>
    </Modal>
  );
}

function ResultList({ results, p }: { results: readonly BatchItemResult[]; p: Palette }) {
  const { t: te } = useTranslation(extText);
  return (
    <ScrollView style={{ maxHeight: 220 }}>
      <View style={{ gap: 6 }}>
        {results.map((r) => {
          const icon = r.status === "ok" ? "Check" : r.status === "error" ? "CircleX" : "Minus";
          const color = r.status === "ok" ? p.success : r.status === "error" ? p.danger : p.muted;
          return (
            <View
              key={r.key}
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 8,
                paddingVertical: 4,
                borderBottomWidth: 1,
                borderBottomColor: p.guide,
              }}
            >
              <View style={{ paddingTop: 2 }}>
                <Icon name={icon} size={13} color={color} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: p.foreground, fontSize: 12, fontWeight: "500" }}>
                  {r.label}
                </Text>
                {r.error ? (
                  <Text style={{ color, fontSize: 11 }}>{r.error}</Text>
                ) : (
                  <Text style={{ color: p.muted, fontSize: 11 }}>{te("batchItemOk")}</Text>
                )}
              </View>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}
