import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { projectHostIdSchema } from "./project-rpc";

/** Longest agent name the sidebar sends; the dialog caps input at the same length. */
export const MAX_AGENT_NAME_LENGTH = 80;

/**
 * Renames an agent on the daemon this plugin runs in. Paseo's daemon and CLI can rename agents
 * (`paseo agent update --name`), but the plugin SDK's agent handle has no call for it yet, so the
 * server runs the CLI. Other hosts' agents are refused rather than renamed on the wrong daemon.
 */
export const renameAgent = defineRpc({
  name: "agent.rename",
  input: z.object({
    agentId: z.string().min(1).max(256),
    hostId: projectHostIdSchema,
    name: z.string().trim().min(1).max(MAX_AGENT_NAME_LENGTH),
  }),
  output: z.object({ ok: z.literal(true) }),
});

/** Agent metadata key under which the sidebar keeps when an agent was pinned (ISO time). */
export const AGENT_PINNED_AT = "tree-sidebar.pinnedAt";
/** The same, written when the plugin was named Atrium; read, then moved to the key above. */
export const LEGACY_AGENT_PINNED_AT = "atrium.pinnedAt";

const pinTime = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

export function agentPinnedAt(metadata: Readonly<Record<string, unknown>> | null | undefined): string | null {
  return pinTime(metadata?.[AGENT_PINNED_AT]) ?? pinTime(metadata?.[LEGACY_AGENT_PINNED_AT]);
}

/** A pin still saved only under the Atrium key, which the sidebar should move. */
export function legacyOnlyPin(metadata: Readonly<Record<string, unknown>> | null | undefined): string | null {
  return pinTime(metadata?.[AGENT_PINNED_AT]) ? null : pinTime(metadata?.[LEGACY_AGENT_PINNED_AT]);
}
