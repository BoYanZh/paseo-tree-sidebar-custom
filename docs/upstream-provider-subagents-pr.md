# Upstream PR draft: expose provider sub-agents on the agent handle

Target: `getpaseo/paseo`, package `@getpaseo/client` (checked against 0.16.1 and 0.17.4).
Status: submitted as https://github.com/getpaseo/paseo/pull/10926 (2026-11-26).

## Problem

Plugins can follow an agent's background work through `PaseoAgentHandle.backgroundWork`
(`list`, `subscribe`, `stop`), but they have no way to read an agent's provider sub-agents
(Claude Code Agent/Task/Workflow, Codex sub-threads, OpenCode/OMP sub-agents).

The protocol and `DaemonClient` already support it:

- request `agent.provider_subagents.list.request` → `agent.provider_subagents.list.response`
- `DaemonClient.listProviderSubagents(parentAgentId)` returns `ProviderSubagentListPayload`
- live changes arrive as `agent.provider_subagents.update` session events

`createPaseoApi()` does not forward `listProviderSubagents`, and plugins only receive a
`PaseoApi` (client: `getPaseoClient(hostId)`, server: `context.paseo`). A plugin can subscribe to
`agent.provider_subagents.update` through `observeEvents`, but cannot read the current list. A
sidebar that shows running sub-agents therefore misses every sub-agent that started before the
page loaded and has not changed since.

## Proposed change

Add a `providerSubagents` handle beside `backgroundWork`, built the same way:

```ts
export type PaseoProviderSubagent = ProviderSubagentPayload; // the upsert `subagent` shape

export interface PaseoProviderSubagentsHandle {
  /** Reads the agent's current provider sub-agents once. */
  list(options?: { requestId?: string; timeout?: number }): Promise<PaseoProviderSubagent[]>;
  /**
   * Calls `listener` with the current list once established, again after each reconnect, then
   * with the full list each time an upsert or remove for this agent arrives. Timeline rows are
   * not delivered. Returns the unsubscribe function.
   */
  subscribe(
    listener: (subagents: PaseoProviderSubagent[]) => void,
    options?: { onError?: (error: unknown) => void },
  ): () => void;
}

export interface PaseoAgentHandle {
  // ...
  readonly backgroundWork: PaseoAgentBackgroundWorkHandle;
  readonly providerSubagents: PaseoProviderSubagentsHandle;
}
```

Implementation in `createPaseoApi()` (`agents.ref(id)`):

```js
providerSubagents: {
  list: async (options) => {
    const payload = await daemonClient.listProviderSubagents(id, options);
    if (payload.error) throw new Error(payload.error);
    return payload.subagents;
  },
  subscribe: (listener, options) => {
    // Same shape as backgroundWork.subscribe: one observeEvents(["agent.provider_subagents.update"])
    // subscription; on snapshot (establish / reconnect) call listProviderSubagents(id) and deliver
    // the list, guarded by a sequence number so a slow list cannot overwrite a newer update; on
    // upsert/remove for parentAgentId === id, update the local list and deliver it.
  },
},
```

Optional, in the same PR or a follow-up:

- `PluginAgentSnapshot.providerSubagents: { running: number }`, mirroring
  `backgroundWork.count`, so lists can skip agents with nothing running.

## Out of scope (needs maintainer design)

- Stopping one provider sub-agent: there is no `agent.provider_subagents.stop.request`. Claude
  could map it to `query.stopTask(id)`, but Codex and OpenCode need their own semantics.
- Navigation: `PluginSidebarViewProps.navigation` has no way to open a provider sub-agent's pane
  (`openProviderSubagent(parentRef, subagentId)` would cover it).

## Compatibility

Additive. Tree Sidebar (formerly Atrium) already probes for `agents.ref(id).providerSubagents.list` and seeds its
sidebar from it when present (`client/running-items.ts`, `useSyncProviderLists`). Without it, the plugin lists through its own daemon; other hosts rely on live events.

## Tests to add upstream

- `list` forwards to `listProviderSubagents` and throws on `payload.error`.
- `subscribe` delivers the listed set on establish and after reconnect, applies upsert/remove for
  its own parent only, ignores timeline rows, and drops a list answered after a newer update.
