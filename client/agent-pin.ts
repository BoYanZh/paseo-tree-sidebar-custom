import type { AgentRef } from "@getpaseo/plugin/client";
import { AGENT_PINNED_AT, LEGACY_AGENT_PINNED_AT } from "../shared/agent-rpc";

interface AgentMetadataApi {
  agents: { ref(agent: AgentRef): { setMetadata(patch: Record<string, string | null>): Promise<void> } };
}

/**
 * Pins live on the agent, in metadata the sidebar owns: Paseo pins only workspaces, and a row is
 * an agent. Paseo's own sidebar does not show these pins.
 */
export function setAgentPinned(paseo: AgentMetadataApi, ref: AgentRef, pinned: boolean): Promise<void> {
  // Writing also clears the Atrium-era key, so a pin lives under one name only.
  return paseo.agents
    .ref(ref)
    .setMetadata({ [AGENT_PINNED_AT]: pinned ? new Date().toISOString() : null, [LEGACY_AGENT_PINNED_AT]: null });
}

/** Moves a pin saved under the Atrium-era key to the current one, keeping its time. */
export function moveLegacyPin(paseo: AgentMetadataApi, ref: AgentRef, pinnedAt: string): Promise<void> {
  return paseo.agents.ref(ref).setMetadata({ [AGENT_PINNED_AT]: pinnedAt, [LEGACY_AGENT_PINNED_AT]: null });
}
