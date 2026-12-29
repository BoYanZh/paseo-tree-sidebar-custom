import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import type { ArchiveState, ArchiveTarget } from "../client/archive";
import * as sidebarSelection from "../shared/sidebar-selection";
import { archiveScope } from "../shared/archive-scope";
import { createReact, loadClient } from "./helpers/client-sandbox";

const ref = <K extends "agent" | "workspace">(kind: K, id: string) => ({ kind, id, hostId: "host", key: JSON.stringify(["host", id]) });
const chat = { kind: "agent", ref: ref("agent", "chat") } satisfies ArchiveTarget;
const workspace = { kind: "workspace", ref: ref("workspace", "workspace"), worktree: false, hasChanges: false } satisfies ArchiveTarget;
const archivedAt = "2026-12-05T12:00:00Z";
type Options = Parameters<typeof import("../client/archive").useArchive>[1];

function mountArchive(target: ArchiveTarget, overrides: Partial<Options> = {}, result = { archivedAt: archivedAt as string | null, error: null as string | null }) {
  const calls: [string, string][] = [];
  const notifications: [string, string][] = [];
  let releaseChat: () => void = () => {};
  const waitForChat = new Promise<void>((resolve) => { releaseChat = resolve; });
  const api = {
    agents: { ref: ({ key }: typeof chat.ref) => ({ archive: async () => {
      calls.push(["agent", key]);
      await waitForChat;
      return { archivedAt };
    } }) },
    workspaces: { ref: ({ key }: typeof workspace.ref) => ({ archive: async () => {
      calls.push(["workspace", key]);
      return result;
    } }) },
  };
  const react = createReact();
  let cleanup: (() => void) | undefined;
  const { useArchive } = loadClient<{ useArchive(target: ArchiveTarget, options: Options): ArchiveState }>("client/archive.tsx", [], {
    react: { ...react.react, useLayoutEffect: (effect: () => () => void) => { cleanup?.(); cleanup = effect(); } },
    modules: {
      "@getpaseo/plugin/client": { usePaseo: () => api, useTranslation: () => ({ t: (key: string) => key }) },
      "@getpaseo/plugin/client/ui": { useToast: () => ({
        show: (s: string) => notifications.push(["ok", s]),
        error: (s: string) => notifications.push(["error", s]),
      }) },
    },
  });
  const initial = { target, enabled: true, descendants: 0, ...overrides };
  const view = react.mount((props: typeof initial) => useArchive(props.target, props), initial);
  return {
    view: (): ArchiveState => view.tree(),
    update: (patch: Partial<typeof initial>) => view.update({ ...initial, ...patch }),
    unmount: () => cleanup?.(),
    calls, notifications, releaseChat,
  };
}

test("selecting an empty workspace keeps quick archive and rechecks membership at click time", () => {
  const emptyWorkspace = new Map<string, string | null>();
  for (const inactive of [false, true]) {
    const h = mountArchive(workspace, { emptyWorkspace, inactive });
    h.view().begin();
    assert.equal(h.view().confirming, false);
    assert.deepEqual(h.calls, [["workspace", workspace.ref.key]]);
  }
  const dirty = mountArchive({ ...workspace, worktree: true, hasChanges: true }, { emptyWorkspace });
  dirty.view().begin();
  assert.equal(dirty.view().confirming, true);
  assert.deepEqual(dirty.calls, []);
  const busy = mountArchive(workspace, { emptyWorkspace, enabled: false });
  busy.view().begin();
  assert.deepEqual(busy.calls, []);
  const stale = mountArchive(workspace, { emptyWorkspace });
  emptyWorkspace.set(workspace.ref.key, chat.ref.key);
  stale.view().begin();
  assert.deepEqual(stale.calls, []);
});

test("inactive primary actions bypass confirmation except for dirty or unknown worktrees", () => {
  const clean = { ...workspace, worktree: true };
  for (const target of [chat, workspace, clean]) {
    const h = mountArchive(target, { inactive: true, descendants: 2 });
    h.view().begin();
    assert.equal(h.view().confirming, false);
    assert.deepEqual(h.calls, [[target.kind, target.ref.key]]);
    if (target.kind === "agent") h.releaseChat();
  }
  for (const target of [{ ...clean, hasChanges: true }, { ...clean, changesUnknown: true }]) {
    const h = mountArchive(target, { inactive: true });
    h.view().begin();
    assert.equal(h.view().confirming, true);
    assert.deepEqual(h.calls, []);
  }
});

test("inactive batch skips running rows and checks only worktrees it will archive", async () => {
  const calls: string[] = [];
  const removed: string[] = [];
  const api = { ref: ({ key }: { key: string }) => ({ archive: async () => { calls.push(key); return {}; } }) };
  const { useBatchController } = loadClient("client/sidebar/batch-actions.tsx", [], { modules: {
    "../../shared/sidebar-selection": sidebarSelection,
    "../archive": loadClient("client/archive.tsx"),
    "../retitle": { useRetitleAvailable: () => () => false },
    "@getpaseo/plugin/client": { usePaseo: () => ({ agents: api, workspaces: api }), useTranslation: () => ({ t: String }) },
    "@getpaseo/plugin/client/ui": { useToast: () => ({ show() {} }) },
  } });
  const row = { key: "ws", inactive: true, canArchive: true, worktree: true, descendants: 2,
    archiveTarget: { ...workspace, worktree: true } };
  const running = { ...row, key: "running", canArchive: false };
  const open = (...selectedItems: unknown[]) => useBatchController({
    selectedItems, removeKeys: (keys: string[]) => removed.push(...keys),
  }).openArchive();
  assert.equal(open({ ...row, inactive: false }, row), true);
  assert.equal(open({ ...row, archiveTarget: { ...row.archiveTarget, hasChanges: true } }), true);
  assert.equal(open({ ...row, archiveTarget: { ...row.archiveTarget, changesUnknown: true } }), true);
  assert.equal(open(running), false);
  assert.deepEqual(calls, []);
  assert.equal(open(row, running, { ...row, key: "chat", archiveTarget: chat, hasChanges: true }), false);
  await setImmediate();
  assert.deepEqual(calls, [workspace.ref.key, chat.ref.key]);
  assert.deepEqual(removed, ["running", "running", "ws", "chat"]);
});

test("a leaf chat archives immediately, never the workspace, and coalesces repeated clicks", async () => {
  const h = mountArchive(chat);
  const { begin } = h.view();
  begin();
  begin();
  assert.equal(h.view().confirming, false);
  assert.equal(h.view().pending, true);
  assert.deepEqual(h.calls, [["agent", chat.ref.key]]);
  h.releaseChat();
  await setImmediate();
  assert.equal(h.view().pending, false);
  assert.deepEqual(h.notifications, [["ok", "archiveDone"]]);
});

test("a parent chat requires a live confirmation and cannot start after cancellation", async () => {
  const h = mountArchive(chat, { descendants: 1 });
  h.view().begin();
  assert.equal(h.view().confirming, true);
  assert.deepEqual(h.calls, []);
  const { confirm, cancel } = h.view();
  cancel();
  h.view().begin();
  confirm();
  assert.deepEqual(h.calls, [], "a confirmation from a previous dialog is stale");
  h.view().confirm();
  assert.deepEqual(h.calls, [["agent", chat.ref.key]]);
  h.releaseChat();
  await setImmediate();
  assert.equal(h.view().confirming, false);
});

test("a non-worktree last chat archives its workspace immediately even with uncommitted local changes", async () => {
  const members = new Map<string, string | null>([[workspace.ref.key, chat.ref.key]]);
  const h = mountArchive(workspace, { lastChat: { key: chat.ref.key, byWorkspace: members } });
  h.view().begin();
  assert.equal(h.view().confirming, false);
  await setImmediate();
  assert.deepEqual(h.calls, [["workspace", workspace.ref.key]]);
  assert.deepEqual(h.notifications, [["ok", "archiveDone"]]);

  const dirty = mountArchive({ ...workspace, hasChanges: true }, { lastChat: { key: chat.ref.key, byWorkspace: members } });
  dirty.view().begin();
  assert.equal(dirty.view().confirming, false);
  await setImmediate();
  assert.deepEqual(dirty.calls, [["workspace", workspace.ref.key]]);
  assert.deepEqual(dirty.notifications, [["ok", "archiveDone"]]);
});

test("a non-worktree last chat with children, an explicit workspace archive, or any worktree still confirms with explicit reasons", async () => {
  const members = new Map<string, string | null>([[workspace.ref.key, chat.ref.key]]);
  const lastChat = { key: chat.ref.key, byWorkspace: members };

  const withChildren = mountArchive(workspace, { descendants: 1, lastChat });
  withChildren.view().begin();
  assert.equal(withChildren.view().confirming, true);
  assert.deepEqual(withChildren.calls, []);

  const explicit = mountArchive(workspace);
  explicit.view().begin();
  assert.equal(explicit.view().confirming, true);
  assert.deepEqual(explicit.calls, []);

  const { archiveConfirmationReasons, shouldArchiveImmediately } = loadClient<typeof import("../client/archive")>("client/archive.tsx", [], {
    modules: {
      "@getpaseo/plugin/client": { usePaseo: () => ({}), useTranslation: () => ({ t: (k: string) => k }) },
      "@getpaseo/plugin/client/ui": { Icon: () => null, Modal: () => null, useToast: () => ({ show() {}, error() {} }) },
    },
  });
  assert.deepEqual([...archiveConfirmationReasons({ ...workspace, hasChanges: true }, 0, true)], []);
  assert.equal(shouldArchiveImmediately({ ...workspace, hasChanges: true }, 0, true), true);
  assert.deepEqual([...archiveConfirmationReasons(workspace, 2, true)], ["descendants"]);
  assert.deepEqual([...archiveConfirmationReasons(workspace, 0, false)], ["explicitWorkspace"]);
  assert.deepEqual([...archiveConfirmationReasons({ ...workspace, worktree: true, hasChanges: false }, 0, true)], ["worktree"]);
  assert.deepEqual([...archiveConfirmationReasons({ ...workspace, worktree: true, hasChanges: true }, 1, true)], ["worktreeChanges", "descendants"]);
  assert.deepEqual([...archiveConfirmationReasons(chat, 1, false)], ["descendants"]);
});

test("explicit workspace archive always confirms, then calls only the workspace API", async () => {
  const h = mountArchive(workspace);
  h.view().begin();
  assert.equal(h.view().confirming, true);
  assert.deepEqual(h.calls, [], "a clean non-worktree workspace still needs explicit confirmation");
  h.view().confirm();
  await setImmediate();
  assert.deepEqual(h.calls, [["workspace", workspace.ref.key]]);
  assert.deepEqual(h.notifications, [["ok", "archiveDone"]]);
});

test("an explicit workspace confirmation cannot archive after the workspace becomes busy", () => {
  const h = mountArchive(workspace);
  h.view().begin();
  const confirm = h.view().confirm;
  h.update({ enabled: false });
  confirm();
  assert.deepEqual(h.calls, []);
});

test("a clean worktree last chat still confirms and invokes only workspace archive", async () => {
  const h = mountArchive({ ...workspace, worktree: true }, {
    lastChat: { key: chat.ref.key, byWorkspace: new Map([[workspace.ref.key, chat.ref.key]]) },
  });
  h.view().begin();
  assert.equal(h.view().confirming, true);
  assert.deepEqual(h.calls, []);
  h.view().confirm();
  await setImmediate();
  assert.deepEqual(h.calls, [["workspace", workspace.ref.key]]);
  assert.deepEqual(h.notifications, [["ok", "archiveDone"]]);
});

test("a last-chat confirmation is invalid if a sibling appears, even before the row rerenders", async () => {
  const worktreeWorkspace = { ...workspace, worktree: true };
  const members = new Map<string, string | null>([[workspace.ref.key, chat.ref.key]]);
  const lastChat = { key: chat.ref.key, byWorkspace: members };
  const h = mountArchive(worktreeWorkspace, { lastChat });
  h.view().begin();
  assert.equal(h.view().confirming, true);
  const staleConfirm = h.view().confirm;
  members.set(workspace.ref.key, null);
  staleConfirm();
  assert.deepEqual(h.calls, []);

  h.update({ target: chat, lastChat: undefined });
  assert.equal(h.view().confirming, false);
  members.set(workspace.ref.key, chat.ref.key);
  h.update({ target: worktreeWorkspace, lastChat });
  assert.equal(h.view().confirming, false, "membership changes discard the old dialog permanently");
  h.view().begin();
  staleConfirm();
  assert.deepEqual(h.calls, []);
  h.view().confirm();
  await setImmediate();
  assert.deepEqual(h.calls, [["workspace", workspace.ref.key]]);
});

test("a last-chat confirmation cannot archive the workspace on behalf of a replacement chat", () => {
  const worktreeWorkspace = { ...workspace, worktree: true };
  const members = new Map([[workspace.ref.key, chat.ref.key]]);
  const h = mountArchive(worktreeWorkspace, { lastChat: { key: chat.ref.key, byWorkspace: members } });
  h.view().begin();
  const staleConfirm = h.view().confirm;
  const replacement = ref("agent", "replacement").key;
  members.set(workspace.ref.key, replacement);
  h.update({ lastChat: { key: replacement, byWorkspace: members } });
  assert.equal(h.view().confirming, false);
  staleConfirm();
  assert.deepEqual(h.calls, []);
});

test("workspaces that return no archive timestamp do not report success", async () => {
  const h = mountArchive(workspace, {}, { archivedAt: null, error: null });
  h.view().begin();
  h.view().confirm();
  await setImmediate();
  assert.deepEqual(h.notifications, [["error", "archiveFailed"]]);
});

test("a retained click rechecks children and activity and cannot target a replacement chat", () => {
  const h = mountArchive(chat);
  const { begin } = h.view();
  h.update({ descendants: 1 });
  begin();
  assert.equal(h.view().confirming, true, "a new child now requires confirmation");
  const { confirm } = h.view();
  h.update({ enabled: false, descendants: 1 });
  confirm();
  assert.deepEqual(h.calls, [], "the chat or a child is now running");
  h.update({ target: { kind: "agent", ref: ref("agent", "replacement") } });
  assert.equal(h.view().confirming, false);
  begin();
  confirm();
  assert.deepEqual(h.calls, [], "an old menu/confirmation cannot archive the replacement");
});

test("a retained menu callback cannot archive after its row unmounts", () => {
  const h = mountArchive(chat);
  const { begin } = h.view();
  h.unmount();
  begin();
  assert.deepEqual(h.calls, []);
});

test("a running linked grandchild blocks its ancestors' workspaces, not unrelated chats", () => {
  const group = (workspace: string, parent: string | null, ...ids: string[]) => ({
    key: JSON.stringify([workspace, parent]),
    items: ids.map((key) => ({ key })),
  });
  const scope = archiveScope([
    group("base", null, "carrier", "secondary"),
    group("branch", "secondary", "child"),
    group("grandchild", "child", "running"),
    group("elsewhere", "secondary", "other-child"),
    group("unrelated", null, "unrelated"),
    group("unrelated", "other-parent", "not-in-sidebar"),
    group("empty", null),
  ], [{ key: "running" }]);
  assert.deepEqual([...scope.childCounts], [["secondary", 2], ["child", 1], ["other-parent", 1]]);
  assert.deepEqual([...scope.activeAncestors.keys()], ["child", "secondary"]);
  assert.deepEqual([...scope.activeWorkspaces.keys()], ["grandchild", "branch", "base"]);
  assert.equal(scope.workspaceChats.get("base"), null);
  assert.equal(scope.workspaceChats.get("unrelated"), null, "counts hidden chats across parent groups");
  assert.equal(scope.workspaceChats.get("branch"), "child", "a chat in another workspace does not count as a sibling");
  assert.equal(scope.workspaceChats.get("empty"), undefined);
  assert.equal(scope.agentWorkspaces.get("child"), "branch");
  assert.equal(scope.agentWorkspaces.get("not-in-sidebar"), "unrelated");
  assert.equal(scope.agentWorkspaces.get("other-parent"), undefined);
});
