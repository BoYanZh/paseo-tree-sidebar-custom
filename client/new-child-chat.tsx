import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import { usePaseo, useTranslation, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import type { Palette } from "./look";
import { MAX_NAME_LENGTH } from "./rename";
import { sidebarText } from "./sidebar-strings";

export interface ChildChatTarget {
  parent: AgentRef;
  workspace: WorkspaceRef;
  provider: string;
  model: string | null;
}

export interface NewChildChatState {
  available: boolean;
  enabled: boolean;
  editing: boolean;
  pending: boolean;
  error: string | null;
  draft: string;
  providerModel: string;
  canCreate: boolean;
  setDraft(value: string): void;
  setProviderModel(value: string): void;
  begin(): void;
  cancel(): void;
  create(): void;
}

type Draft = { key: string; title: string; providerModel: string };
type Request = { target: ChildChatTarget; title: string; providerModel: string; idempotencyKey: string };

function validProviderModel(value: string): boolean {
  return /^\S+\/\S+$/.test(value.trim());
}

/** Create an idle child on its parent's host and workspace; never send an initial prompt. */
export function useNewChildChat(target: ChildChatTarget | null, enabled: boolean, openAgent: (ref: AgentRef) => void): NewChildChatState {
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const targetKey = target?.provider && target.parent.hostId === target.workspace.hostId
    ? JSON.stringify([target.parent.key, target.workspace.key, target.provider, target.model]) : null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const openDraft = useRef(draft);
  const inFlight = useRef(false);
  const submitted = useRef<Request | null>(null);
  const latest = useRef({ target, targetKey, enabled, openAgent, mounted: true });
  const clear = useCallback(() => {
    openDraft.current = null;
    if (latest.current.mounted) setDraft(null);
  }, []);
  useLayoutEffect(() => {
    latest.current = { target, targetKey, enabled, openAgent, mounted: true };
    if (openDraft.current && openDraft.current.key !== targetKey) clear();
    return () => { latest.current.mounted = false; };
  }, [target, targetKey, enabled, openAgent, clear]);

  const mutation = useMutation({
    mutationFn: async ({ target, title, providerModel, idempotencyKey }: Request) => {
      const child = await paseo.workspaces.ref(target.workspace).agents.create({
        config: { provider: providerModel },
        parent: { agentId: target.parent.id, serverId: target.parent.hostId },
        ...(title ? { title } : {}),
        background: false,
        idempotencyKey,
      });
      return { kind: "agent" as const, hostId: target.workspace.hostId, id: child.id, key: JSON.stringify([target.workspace.hostId, child.id]) };
    },
    retry: false,
    onSuccess: (child, request) => {
      toast.show(t("newChildChatDone"));
      clear();
      // Do not steal focus if the source row disappeared or was replaced while pending.
      const current = latest.current;
      if (current.mounted && current.target?.parent.key === request.target.parent.key && current.target.workspace.key === request.target.workspace.key) current.openAgent(child);
    },
    onError: (error: unknown) => toast.error(error instanceof Error ? error.message : t("newChildChatFailed")),
    onSettled: () => { inFlight.current = false; },
  });
  const currentTarget = useCallback((key: string) => {
    const current = latest.current;
    return current.mounted && current.enabled && current.targetKey === key && !inFlight.current ? current.target : null;
  }, []);

  return {
    available: targetKey !== null,
    enabled: targetKey !== null && enabled,
    editing: draft !== null && draft.key === targetKey,
    pending: mutation.isPending,
    error: mutation.error ? mutation.error instanceof Error ? mutation.error.message : t("newChildChatFailed") : null,
    draft: draft?.title ?? "",
    providerModel: draft?.providerModel ?? "",
    canCreate: targetKey !== null && enabled && validProviderModel(draft?.providerModel ?? ""),
    setProviderModel: useCallback((providerModel: string) => {
      if (!draft || draft !== openDraft.current || inFlight.current || !currentTarget(draft.key)) return;
      const next = { ...draft, providerModel };
      openDraft.current = next;
      setDraft(next);
    }, [draft, currentTarget]),
    setDraft: useCallback((title: string) => {
      if (!draft || draft !== openDraft.current || inFlight.current || !currentTarget(draft.key)) return;
      const next = { ...draft, title };
      openDraft.current = next;
      setDraft(next);
    }, [draft, currentTarget]),
    begin: useCallback(() => {
      const current = targetKey === null ? null : currentTarget(targetKey);
      if (!current || openDraft.current?.key === targetKey) return;
      mutation.reset();
      submitted.current = null;
      const next = { key: targetKey!, title: "", providerModel: `${current.provider}/${current.model ?? ""}` };
      openDraft.current = next;
      setDraft(next);
    }, [targetKey, currentTarget, mutation.reset]),
    cancel: useCallback(() => { if (!inFlight.current) clear(); }, [clear]),
    create: useCallback(() => {
      if (!draft || draft !== openDraft.current || draft.key !== targetKey) return;
      const current = currentTarget(draft.key);
      if (!current) return;
      const title = draft.title.trim();
      const providerModel = draft.providerModel.trim();
      if (!validProviderModel(providerModel)) return;
      // Reuse the request key for an unchanged manual retry after an uncertain transport error.
      if (!submitted.current || submitted.current.title !== title || submitted.current.providerModel !== providerModel) {
        submitted.current = { target: current, title, providerModel, idempotencyKey: `sidebar-child-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` };
      }
      inFlight.current = true;
      mutation.mutate(submitted.current);
    }, [draft, targetKey, currentTarget, mutation.mutate]),
  };
}

/** A sibling of the row, so dialog interactions never open its parent chat. */
export function NewChildChatModal({ state, title, p }: { state: NewChildChatState; title: string; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  if (!state.editing) return null;
  const disabled = !state.enabled || state.pending;
  return <Modal title={t("newChildChatTitle")} icon={<Icon name="GitFork" size={16} color={p.foreground} />} open={state.editing}
    onOpenChange={(open) => { if (!open && !state.pending) state.cancel(); }}>
    <Modal.Content>
      <Text style={{ color: p.muted, fontSize: 13, lineHeight: 19 }}>{t("newChildChatBody", { name: title })}</Text>
      <TextInput autoFocus accessibilityLabel={t("newChildChatName")} value={state.draft} onChangeText={state.setDraft}
        onSubmitEditing={state.create} maxLength={MAX_NAME_LENGTH} placeholder={t("newChildChatName")} placeholderTextColor={p.muted}
        editable={!disabled} returnKeyType="done"
        style={{ color: p.foreground, fontSize: 14, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: p.guide }} />
      <Text style={{ color: p.foreground, fontSize: 13 }}>{t("newChildChatModel")}</Text>
      <TextInput accessibilityLabel={t("newChildChatModel")} value={state.providerModel} onChangeText={state.setProviderModel}
        onSubmitEditing={state.create} placeholder="provider/model" placeholderTextColor={p.muted}
        editable={!disabled} autoCapitalize="none" autoCorrect={false} returnKeyType="done"
        style={{ color: p.foreground, fontSize: 14, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: p.guide }} />
      {state.error ? <Text accessibilityRole="alert" style={{ color: p.danger, fontSize: 13 }}>{state.error}</Text> : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("cancel")} disabled={state.pending} onPress={state.cancel}
          style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: p.guide, backgroundColor: pressed ? p.pressed : "transparent" })}>
          <Text style={{ color: p.foreground, fontSize: 13 }}>{t("cancel")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={t("create")} accessibilityState={{ disabled: disabled || !state.canCreate, busy: state.pending }} disabled={disabled || !state.canCreate} onPress={state.create}
          style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: p.foreground, opacity: disabled ? 0.6 : pressed ? 0.85 : 1 })}>
          <Text style={{ color: p.background, fontSize: 13, fontWeight: "600" }}>{t(state.pending ? "creatingChildChat" : "create")}</Text>
        </Pressable>
      </View>
    </Modal.Content>
  </Modal>;
}
