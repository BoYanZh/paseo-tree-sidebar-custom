import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { usePaseo, useTranslation, type AgentRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { ArchiveModal, type ArchiveState } from "./archive";
import type { Palette } from "./look";
import { sidebarText } from "./sidebar-strings";

export interface DetachState extends ArchiveState {
  available: boolean;
  enabled: boolean;
  error: string | null;
}

/** Detach the real child ref, never a workspace or its parent. Every invocation confirms. */
export function useDetach(ref: AgentRef | null, parentKey: string | null, enabled = true): DetachState {
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const targetKey = ref && parentKey ? JSON.stringify([ref.key, parentKey]) : null;
  const [confirmation, setConfirmation] = useState<{ key: string } | null>(null);
  const openConfirmation = useRef(confirmation);
  const inFlight = useRef(false);
  const latest = useRef({ ref, targetKey, enabled, mounted: true });
  const clear = useCallback(() => {
    openConfirmation.current = null;
    if (latest.current.mounted) setConfirmation(null);
  }, []);
  useLayoutEffect(() => {
    latest.current = { ref, targetKey, enabled, mounted: true };
    if (openConfirmation.current && openConfirmation.current.key !== targetKey) clear();
    return () => { latest.current.mounted = false; };
  }, [ref, targetKey, enabled, clear]);

  const mutation = useMutation({
    mutationFn: (child: AgentRef) => paseo.agents.ref(child).detach(),
    retry: false,
    onSuccess: () => {
      toast.show(t("detachDone"));
      clear();
    },
    onError: (error: unknown) => toast.error(error instanceof Error ? error.message : t("detachFailed")),
    onSettled: () => { inFlight.current = false; },
  });
  const currentTarget = useCallback((key: string) => {
    const current = latest.current;
    return current.mounted && current.enabled && current.targetKey === key && !inFlight.current ? current.ref : null;
  }, []);

  return {
    available: targetKey !== null,
    enabled: targetKey !== null && enabled,
    confirming: confirmation !== null && confirmation.key === targetKey,
    pending: mutation.isPending,
    error: mutation.error ? mutation.error instanceof Error ? mutation.error.message : t("detachFailed") : null,
    begin: useCallback(() => {
      if (targetKey === null || openConfirmation.current?.key === targetKey || !currentTarget(targetKey)) return;
      mutation.reset();
      const next = { key: targetKey };
      openConfirmation.current = next;
      setConfirmation(next);
    }, [targetKey, currentTarget, mutation.reset]),
    cancel: useCallback(() => { if (!inFlight.current) clear(); }, [clear]),
    confirm: useCallback(() => {
      if (!confirmation || confirmation !== openConfirmation.current || confirmation.key !== targetKey) return;
      const child = currentTarget(confirmation.key);
      if (!child) return;
      // Mutation observers update asynchronously; this gate also stops two clicks in one tick.
      inFlight.current = true;
      mutation.mutate(child);
    }, [confirmation, targetKey, currentTarget, mutation.mutate]),
  };
}

export function DetachModal({ state, title, p }: { state: DetachState; title: string; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  if (!state.confirming) return null;
  return <ArchiveModal
    state={state}
    title={title}
    warning={t("detachBody")}
    danger={false}
    p={p}
    error={state.error}
    confirmHidden={!state.enabled}
    labels={{ heading: t("detachTitle"), icon: "Unlink", confirm: t("detach"), pending: t("detaching"), cancel: t("cancel") }}
  />;
}
