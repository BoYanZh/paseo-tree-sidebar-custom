// Shared quick actions for project, workspace, and agent context menus.
import { useCallback } from "react";
import { usePaseo, useRpc, useTranslation, type AgentRef, type TerminalRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { cancelAgent, markWorkspaceUnread } from "../shared/agent-rpc";
import { createTerminal } from "../shared/project-rpc";
import { useOwnHost } from "./own-host";
import { sidebarText } from "./sidebar-strings";

export function useOpenNewTerminal(openTerminal: (ref: TerminalRef) => void) {
  const ownHost = useOwnHost();
  const create = useRpc(createTerminal);
  const toast = useToast();
  const { t } = useTranslation(sidebarText);

  const canOpen = useCallback((hostId: string) => !!ownHost && hostId === ownHost, [ownHost]);

  const open = useCallback(
    (input: { hostId: string; cwd: string; workspaceId?: string; name?: string }) => {
      if (!canOpen(input.hostId)) {
        toast.error(t("newTerminalOtherHost"));
        return;
      }
      create(input)
        .then(({ terminalId }) => {
          openTerminal({
            kind: "terminal",
            hostId: input.hostId,
            id: terminalId,
            key: JSON.stringify([input.hostId, terminalId]),
          });
        })
        .catch((error: unknown) => {
          toast.error(error instanceof Error && error.message ? error.message : t("newTerminalFailed"));
        });
    },
    [canOpen, create, openTerminal, toast, t],
  );

  return { canOpen, open };
}

export function useCancelAgent() {
  const ownHost = useOwnHost();
  const cancel = useRpc(cancelAgent);
  const toast = useToast();
  const { t } = useTranslation(sidebarText);

  const canCancel = useCallback((ref: AgentRef | null) => !!ref && !!ownHost && ref.hostId === ownHost, [ownHost]);

  const run = useCallback(
    (ref: AgentRef) => {
      if (!canCancel(ref)) {
        toast.error(t("stopAgentOtherHost"));
        return;
      }
      cancel({ hostId: ref.hostId, agentId: ref.id })
        .then(() => toast.show(t("stopAgentDone")))
        .catch((error: unknown) => {
          toast.error(error instanceof Error && error.message ? error.message : t("stopAgentFailed"));
        });
    },
    [canCancel, cancel, toast, t],
  );

  return { canCancel, run };
}

export function useMarkWorkspaceUnread() {
  const ownHost = useOwnHost();
  const markUnread = useRpc(markWorkspaceUnread);
  const toast = useToast();
  const { t } = useTranslation(sidebarText);

  const canMark = useCallback(
    (ref: WorkspaceRef | null) => !!ref && !!ownHost && ref.hostId === ownHost,
    [ownHost],
  );

  const run = useCallback(
    (ref: WorkspaceRef) => {
      if (!canMark(ref)) {
        toast.error(t("markUnreadOtherHost"));
        return;
      }
      markUnread({ hostId: ref.hostId, workspaceId: ref.id })
        .then(() => toast.show(t("markUnreadDone")))
        .catch((error: unknown) => {
          toast.error(error instanceof Error && error.message ? error.message : t("markUnreadFailed"));
        });
    },
    [canMark, markUnread, toast, t],
  );

  return { canMark, run };
}

export function useReloadAgent() {
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);

  return useCallback(
    (ref: AgentRef) => {
      paseo.agents
        .ref(ref)
        .reload()
        .then(() => toast.show(t("reloadAgentDone")))
        .catch((error: unknown) => {
          toast.error(error instanceof Error && error.message ? error.message : t("reloadAgentFailed"));
        });
    },
    [paseo, toast, t],
  );
}
