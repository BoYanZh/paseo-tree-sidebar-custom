// Customize or reset a project's icon in Paseo (own host only; file picker is web-only).
import { useCallback, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useRpc, useTranslation, type ProjectRef } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { MAX_PROJECT_ICON_BYTES, setProjectIcon, type ProjectIconSource } from "../shared/project-rpc";
import type { Palette } from "./look";
import { useOwnHost } from "./own-host";
import { sidebarText } from "./sidebar-strings";
import { pickProjectIconBase64 } from "./web";

export interface ProjectIconState {
  available: boolean;
  editing: boolean;
  pending: boolean;
  error: string | null;
  begin(): void;
  cancel(): void;
  upload(): void;
  reset(): void;
}

export function useProjectIcon(reference: ProjectRef | null): ProjectIconState {
  const ownHost = useOwnHost();
  const applyIcon = useRpc(setProjectIcon);
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = !!reference && !!ownHost && reference.hostId === ownHost;

  const submit = useCallback(
    (source: ProjectIconSource, doneKey: "projectIconUpdated" | "projectIconReset") => {
      if (!reference || !available || pending) return;
      setPending(true);
      setError(null);
      applyIcon({ projectId: reference.id, hostId: reference.hostId, source })
        .then(() => {
          setEditing(false);
          toast.show(t(doneKey));
        })
        .catch((failure: unknown) => {
          setError(failure instanceof Error && failure.message ? failure.message : t("projectIconFailed"));
        })
        .finally(() => setPending(false));
    },
    [reference, available, pending, applyIcon, toast, t],
  );

  const upload = useCallback(() => {
    if (!available || pending) return;
    setError(null);
    pickProjectIconBase64(MAX_PROJECT_ICON_BYTES)
      .then((data) => {
        if (!data) return;
        submit({ type: "upload", data }, "projectIconUpdated");
      })
      .catch((failure: unknown) => {
        setError(failure instanceof Error && failure.message ? failure.message : t("projectIconFailed"));
      });
  }, [available, pending, submit, t]);

  const reset = useCallback(() => submit({ type: "automatic" }, "projectIconReset"), [submit]);

  return {
    available,
    editing,
    pending,
    error,
    begin: useCallback(() => {
      if (!available) return;
      setError(null);
      setEditing(true);
    }, [available]),
    cancel: useCallback(() => {
      if (!pending) setEditing(false);
    }, [pending]),
    upload,
    reset,
  };
}

export function ProjectIconModal(props: { name: string; state: ProjectIconState; p: Palette }) {
  if (!props.state.editing) return null;
  return <ProjectIconModalInner {...props} />;
}

function ProjectIconModalInner({ name, state, p }: { name: string; state: ProjectIconState; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const canPickFile = Platform.OS === "web";
  return (
    <Modal
      title={t("projectIconTitle", { name })}
      icon={<Icon name="Image" size={16} color={p.foreground} />}
      open={state.editing}
      onOpenChange={(open) => {
        if (!open && !state.pending) state.cancel();
      }}
    >
      <Modal.Content>
        <Text style={{ color: p.muted, fontSize: 13, lineHeight: 19 }}>
          {t(canPickFile ? "projectIconHint" : "projectIconNativeHint")}
        </Text>
        {state.error ? (
          <Text style={{ color: p.danger, fontSize: 12, lineHeight: 17 }}>{state.error}</Text>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
          {canPickFile ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("projectIconUpload")}
              disabled={state.pending}
              onPress={state.upload}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 8,
                backgroundColor: p.foreground,
                opacity: state.pending ? 0.6 : pressed ? 0.85 : 1,
              })}
            >
              <Icon name="Upload" size={14} color={p.background} />
              <Text style={{ color: p.background, fontSize: 13, fontWeight: "600" }}>
                {t("projectIconUpload")}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("projectIconResetAction")}
            disabled={state.pending}
            onPress={state.reset}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: p.guide,
              backgroundColor: pressed ? p.pressed : "transparent",
              opacity: state.pending ? 0.6 : 1,
            })}
          >
            <Icon name="RotateCcw" size={14} color={p.foreground} />
            <Text style={{ color: p.foreground, fontSize: 13 }}>{t("projectIconResetAction")}</Text>
          </Pressable>
          <View style={{ flex: 1 }} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("cancel")}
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
            <Text style={{ color: p.foreground, fontSize: 13 }}>{t("cancel")}</Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}
