import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { cancelAgent, markAgentsRead, markWorkspaceUnread, renameAgent } from "../shared/agent-rpc.ts";
import {
  MAX_SAVED_NODE_GROUPS,
  capNodeOrders,
  getProjectOrder,
  pruneNodeOrders,
  rootsGroup,
  setNodeOrder,
  staleNodeOrderGroups,
} from "../shared/project-order.ts";
import * as projectRpc from "../shared/project-rpc.ts";
import { worktreeKey, type WorktreeInfo } from "../shared/project-rpc.ts";
import * as sidebarPerf from "../shared/sidebar-perf.ts";
import * as sidebarLogic from "../shared/sidebar-logic.ts";
import {
  sameBranchList,
  sameGitWorktree,
  sameLane,
  sameTerminalBucket,
  shareUnchanged,
} from "../shared/sidebar-perf.ts";
import { computeGeometry, DEFAULT_SIDEBAR_SETTINGS, HOVER_ACTIONS } from "../shared/sidebar-settings.ts";
import { EMPTY_KEYED_STORE } from "../client/keyed-store.ts";
import * as look from "../client/look.ts";
import * as sessionLayout from "../client/tree/session-layout.ts";
import { clearOwnHostId } from "../server/core/host-id.ts";
import { createLocalDaemonPool, type LocalDaemon } from "../server/core/local-daemon.ts";
import { clearWorktreeCache, getWorktreeInfo } from "../server/core/worktree.ts";
import { registerAgent } from "../server/agent.ts";
import { GENERATED_AT_META_KEY, registerTitleFollow } from "../server/title-follow.ts";
import { createReact, findAll, loadClient, plain, textOf, typeName } from "./helpers/client-sandbox.ts";

const { worktreeBarColorKey } = look;

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (input: Any, context?: Any) => Promise<Any>;

describe("1. shared local daemon connection replaces paseo CLI subprocesses", () => {
  test("paseo-bin.ts is gone and no server module invokes paseo CLI", () => {
    const root = resolve(import.meta.dirname, "..");
    assert.equal(existsSync(join(root, "server/core/paseo-bin.ts")), false);
    for (const rel of ["server/agent.ts", "server/project.ts", "server/title-follow.ts", "index.server.ts"]) {
      const code = readFileSync(join(root, rel), "utf8");
      assert.doesNotMatch(code, /paseo-bin|resolvePaseoCommand/);
    }
  });

  test("agent.rename and mark-read share one LocalDaemonPool and enforce host identity", async () => {
    clearOwnHostId();
    const calls: unknown[] = [];
    let serverId = "srv_self";
    const pool = createLocalDaemonPool(async (): Promise<LocalDaemon> => {
      calls.push("connect");
      return {
        connect: async () => {},
        close: async () => { calls.push("close"); },
        getLastServerInfoMessage: () => ({ serverId }),
        clearAgentAttention: async (ids) => { calls.push(["clear", ids]); },
        markWorkspaceUnread: async (wsId) => { calls.push(["unread", wsId]); },
        cancelAgent: async (id) => { calls.push(["cancel", id]); },
        updateAgent: async (id, updates) => { calls.push(["update", id, updates]); },
        renameProject: async () => ({ customName: null }),
        setProjectIcon: async () => {},
        createTerminal: async () => ({ terminal: { id: "term_1" } }),
        removeProject: async () => ({ removedWorkspaceIds: [] }),
      };
    });
    const handlers = new Map<string, Handler>();
    const server = { handle(c: { name: string }, h: Handler) { handlers.set(c.name, h); } } as unknown as PluginServerContext;
    const stop = registerAgent(server, pool);
    const ctxSelf = { paseo: { hosts: { list: async () => ({ self: { serverId: "srv_self" } }) } } };

    await assert.rejects(
      handlers.get(renameAgent.name)!({ agentId: "a1", hostId: "srv_other", name: "New" }, ctxSelf),
      /own host/,
    );
    assert.deepEqual(calls, [], "refused before opening local daemon connection");

    const renamed = await handlers.get(renameAgent.name)!({ agentId: "a1", hostId: "srv_self", name: "Renamed" }, ctxSelf);
    assert.deepEqual(renamed, { ok: true });
    const marked = await handlers.get(markAgentsRead.name)!({ hostId: "srv_self", agentIds: ["a1", "a1", "a2"] });
    assert.deepEqual(marked, { done: true });
    await assert.rejects(
      handlers.get(cancelAgent.name)!({ hostId: "srv_other", agentId: "a1" }, ctxSelf),
      /own host/,
    );
    await assert.rejects(
      handlers.get(markWorkspaceUnread.name)!({ hostId: "srv_other", workspaceId: "ws1" }, ctxSelf),
      /own host/,
    );
    assert.deepEqual(await handlers.get(cancelAgent.name)!({ hostId: "srv_self", agentId: "a1" }, ctxSelf), { ok: true });
    assert.deepEqual(await handlers.get(markWorkspaceUnread.name)!({ hostId: "srv_self", workspaceId: "ws1" }, ctxSelf), { ok: true });
    assert.deepEqual(calls, [
      "connect",
      ["update", "a1", { name: "Renamed" }],
      ["clear", ["a1", "a2"]],
      ["cancel", "a1"],
      ["unread", "ws1"],
    ]);

    serverId = "srv_mismatch";
    await assert.rejects(
      handlers.get(renameAgent.name)!({ agentId: "a1", hostId: "srv_self", name: "Again" }, ctxSelf),
      /own host/,
    );

    await stop();
    clearOwnHostId();
  });

  test("registerTitleFollow renames carrier agents through the shared daemon pool", async () => {
    const updates: Array<[string, { name?: string }]> = [];
    const pool = createLocalDaemonPool(async (): Promise<LocalDaemon> => ({
      connect: async () => {},
      close: async () => {},
      getLastServerInfoMessage: () => ({ serverId: "srv_self" }),
      clearAgentAttention: async () => {},
      markWorkspaceUnread: async () => {},
      cancelAgent: async () => {},
      updateAgent: async (id, patch) => { updates.push([id, patch]); },
      renameProject: async () => ({ customName: null }),
      setProjectIcon: async () => {},
      createTerminal: async () => ({ terminal: { id: "term_1" } }),
      removeProject: async () => ({ removedWorkspaceIds: [] }),
    }));
    const hooks = new Map<string, (event: unknown, ctx: Any) => Promise<void>>();
    const server = {
      addHook(name: string, fn: (event: unknown, ctx: Any) => Promise<void>) {
        hooks.set(name, fn);
      },
    } as unknown as PluginServerContext;
    const stop = registerTitleFollow(server, pool);
    let subHandlers: { update(m: unknown): void } | null = null;
    const paseo = {
      workspaces: {
        list: async () => ({
          entries: [],
          subscription: { subscribe: (h: typeof subHandlers) => (subHandlers = h), release() {} },
        }),
      },
      agents: {
        list: async () => ({
          entries: [{ agent: { id: "carrier-1", workspaceId: "ws-1", createdAt: "2026-12-01T00:00:00Z", title: "old" } }],
        }),
      },
    };
    await hooks.get("agent.turn.after")!({}, { paseo });
    await new Promise((r) => setTimeout(r, 10));
    subHandlers!.update({
      type: "workspace_update",
      payload: {
        kind: "upsert",
        workspace: { id: "ws-1", title: "Daemon Title", metadata: { [GENERATED_AT_META_KEY]: new Date().toISOString() } },
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(updates, [["carrier-1", { name: "Daemon Title" }]]);
    stop();
    await pool.stop();
  });
});

describe("2. node-order group capping and archived-session pruning", () => {
  test("capNodeOrders deduplicates items, drops empty groups, and keeps the newest groups up to cap", () => {
    const raw: Record<string, string[]> = {
      g1: ["a", "a", "b"],
      empty: [],
      g2: ["c"],
      g3: ["d", ""],
    };
    assert.deepEqual(capNodeOrders(raw, 2), { g2: ["c"], g3: ["d"] });
    assert.equal(MAX_SAVED_NODE_GROUPS, 500);
  });

  test("staleNodeOrderGroups prunes archived session groups on online hosts only", () => {
    const online = new Set(["srv_online"]);
    const live = new Set([JSON.stringify(["srv_online", "live_parent"])]);
    const nodes = {
      [rootsGroup(JSON.stringify(["srv_online", "/repo"]))]: ["x"],
      "/legacy/root": ["y"],
      [JSON.stringify(["srv_offline", "offline_parent"])]: ["z"],
      [JSON.stringify(["srv_online", "live_parent"])]: ["a"],
      [JSON.stringify(["srv_online", "archived_parent"])]: ["b"],
    };
    assert.deepEqual(staleNodeOrderGroups(nodes, online, live), [
      JSON.stringify(["srv_online", "archived_parent"]),
    ]);
  });

  test("pruneNodeOrders RPC removes stale groups and skips disk writes when nothing matched", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "tree-sidebar-prune-order-")));
    const prevHome = process.env.PASEO_HOME;
    process.env.PASEO_HOME = dir;
    try {
      const handlers = new Map<string, Handler>();
      const server = { handle(c: { name: string }, h: Handler) { handlers.set(c.name, h); } } as unknown as PluginServerContext;
      const { registerProjectOrder } = await import("../server/project-order.ts");
      registerProjectOrder(server);
      // Note: server/project-order.ts uses isolatedHome from first import; verify via getProjectOrder.
      await handlers.get(setNodeOrder.name)!({ group: "keep", order: ["a", "b"] });
      await handlers.get(setNodeOrder.name)!({ group: "stale_1", order: ["c"] });
      await handlers.get(pruneNodeOrders.name)!({ groups: ["stale_1", "missing"] });
      const after = await handlers.get(getProjectOrder.name)!({});
      assert.equal("keep" in after.nodes, true);
      assert.equal("stale_1" in after.nodes, false);
    } finally {
      process.env.PASEO_HOME = prevHome;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("3 & 5. AgentRow worktree cleanup, needs_input hover mark, pin order, and PointedAgentRow menu", () => {
  const statusMarks = loadClient<typeof import("../client/marks")>("client/marks.tsx");
  const palette = {
    muted: "m",
    foreground: "f",
    background: "bg",
    accent: "a",
    accentTint: "at",
    accentBorder: "ab",
    success: "s",
    danger: "d",
    dangerTint: "dt",
    warning: "w",
    warningTint: "wt",
    running: "r",
    hover: "h",
    pressed: "p",
    guide: "g",
    worktrees: ["c1", "c2"],
  };

  test("AgentRow keeps workspace facts and a stable title height, without changing worktree actions", async (t) => {
    const descriptors = new Map<string, Any>();
    const workspaceRenames: Array<{ ref: Any; current: string | null }> = [];
    let capturedEffects: Array<() => void> = [];
    let archivePending = false;
    let explicitWorkspaceConfirming = false;
    const archiveCalls: Any[] = [];
    let detachPending = false;
    const detachCalls: Any[] = [];
    const childChatCalls: Any[] = [];
    const parentJumps: Any[] = [];
    let childChatPending = false;
    const baseReact = createReact();
    const customReact = {
      ...baseReact.react,
      useEffect(fn: () => void) {
        capturedEffects.push(fn);
      },
    };

    const agentSnap = {
      label: "Sub-agent Worker",
      title: "Sub-agent Worker",
      provider: "claude",
      model: "test-model",
      workspace: { kind: "workspace", key: '["h1","ws_sub1"]', id: "ws_sub1", hostId: "h1" },
      status: "idle",
      requiresAttention: false,
      attentionReason: null as "finished" | null,
      parentAgent: { key: '["h1","parent"]', hostId: "h1" } as { key: string; hostId: string } | null,
      cwd: "/repo-wt-1",
      lastActivityAt: "2026-12-05T00:30:00Z",
    };
    const wsSnap = {
      title: "Workspace title",
      name: "Shared workspace",
      hostId: "h1",
      directory: "/repo-wt-1",
      kind: "worktree",
      indicator: "idle",
      pinnedAt: null,
      statusEnteredAt: "2026-12-05T01:30:00Z",
      branch: "feat/sub",
      projectDisplayName: "repo",
      labels: [],
      diffStat: { additions: 12, deletions: 4 },
    };

    const { AgentRow, WorkspaceRow } = loadClient<Any>("client/tree/session-rows.tsx", [], {
      react: customReact,
      modules: {
        "../../shared/project-rpc": projectRpc,
        "../../shared/sidebar-logic": sidebarLogic,
        "@getpaseo/plugin/client": {
          useAgent: (ref: unknown, sel: (a: Any) => Any) => typeof ref === "object" && ref ? sel(agentSnap) : null,
          useWorkspace: (ref: unknown, sel: (w: Any) => Any) => typeof ref === "object" && ref ? sel(wsSnap) : null,
          usePaseo: () => ({}),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": {
          Icon: "Icon",
          copyText: async () => {},
          useToast: () => ({ show() {}, error() {} }),
        },
        "../archive": {
          ArchiveModal: "ArchiveModal",
          WorkspaceArchiveModal: "WorkspaceArchiveModal",
          useArchive: (target: Any, options: Any) => ({
            confirming: explicitWorkspaceConfirming && target?.kind === "workspace" && !options.lastChat,
            pending: archivePending, target, options,
            begin: () => archiveCalls.push({ target, options }), cancel() {}, confirm() {},
          }),
        },
        "../detach": {
          DetachModal: "DetachModal",
          useDetach: (ref: Any, parentKey: string | null, enabled: boolean) => ({
            available: !!ref && !!parentKey, enabled, confirming: false, pending: detachPending,
            begin: () => detachCalls.push({ ref, parentKey }),
          }),
        },
        "../new-child-chat": {
          NewChildChatModal: "NewChildChatModal",
          useNewChildChat: (target: Any, enabled: boolean, openAgent: Any) => ({
            available: !!target, enabled, editing: false, pending: childChatPending,
            begin: () => childChatCalls.push({ target, openAgent }),
          }),
        },
        "../rename": {
          RenameModal: "RenameModal",
          renameFallback: () => ({ kind: "folder", name: "repo" }),
          useAgentRename: (ref: Any) => ({ available: ref?.hostId === "h1", editing: false, begin() {} }),
          useCanRenameAgent: (ref: Any) => ref?.hostId === "h1",
          useCarrierRename: () => ({ available: true, editing: false, begin() {} }),
          useWorkspaceRename: (ref: Any, current: string | null) => ({
            available: !!ref, editing: false, begin: () => workspaceRenames.push({ ref, current }),
          }),
        },
        "../session-actions": {
          useCancelAgent: () => ({ canCancel: () => true, run() {} }),
          useMarkWorkspaceUnread: () => ({ canMark: () => true, run() {} }),
          useReloadAgent: () => () => {},
          useOpenNewTerminal: () => ({ canOpen: () => true, open() {} }),
        },
        "../keyed-store": {
          useKeyed: (store: Any, key: string) => store.get(key),
        },
        "../marks": {
          ProviderMark: "ProviderMark",
          StatusMark: "StatusMark",
          WorktreeBadge: "WorktreeBadge",
          WorktreeBar: "WorktreeBar",
          WorktreeBranchText: "WorktreeBranchText",
          WorktreeMark: "WorktreeMark",
          agentBucket: statusMarks.agentBucket,
          isAgentTurnActive: statusMarks.isAgentTurnActive,
        },
        "../look": {
          worktreeBadge: (info: Any) => (info ? { label: info.branch, folder: "wt-1", detached: false, tone: "linked" } : null),
          worktreeBarColorKey,
          statusSlotWidth: look.statusSlotWidth,
          worktreeColor: () => "c1",
        },
        "./hover-card": { CardDiff: "CardDiff", CardLine: "CardLine", CardTitle: "CardTitle" },
        "./row-details": { RowHostBadges: "RowHostBadges", WorkspaceRowDetails: "WorkspaceRowDetails", WorkspaceTrailing: "WorkspaceTrailing" },
        "./session-layout": sessionLayout,
        "./row": {
          ForeignProjectChip: "ForeignProjectChip",
          PinnedProjectChip: () => null,
          ProjectName: "ProjectName",
          SubLine: "SubLine",
          pinnedProject: () => undefined,
          readSelectionModifiers: () => ({}),
          Row: "Row",
          RowCapsule: "RowCapsule",
          HoverActions: "HoverActions",
          levelPinItem: () => ({ id: "level-pin", label: "pinLevel", icon: "Pin", onPress() {} }),
          PinMark: "PinMark",
          titleStyle: () => ({}),
          Glyph: "Glyph",
        },
      },
    });

    const storeOf = <V>(entries: Array<[string, V]>) => {
      const m = new Map(entries);
      return { get: (k: string) => m.get(k), subscribe: () => () => {} };
    };

    const menus: Any[] = [];
    const settings = { ...DEFAULT_SIDEBAR_SETTINGS, rowLayout: "single" as const, worktreeBadgeMode: "icon" as const };
    const agentKey = '["h1","sub1"]';
    const wsKey = '["h1","ws_sub1"]';
    const ctx: Any = {
      view: { active: { agent: null, workspace: null }, navigation: { openAgent: (ref: Any) => parentJumps.push(ref) } },
      p: palette,
      g: computeGeometry(settings),
      settings,
      agentRefs: new Map([[agentKey, { key: agentKey, id: "sub1", hostId: "h1" }]]),
      workspaceRefs: new Map([[wsKey, { key: wsKey, id: "ws_sub1", hostId: "h1" }]]),
      projectRefs: new Map(),
      agentWorkspace: new Map([[agentKey, wsKey]]),
      statusAgentWorkspaces: new Map([['["h1","parent"]', wsKey]]),
      descendantSummary: storeOf([]),
      archiveChildCounts: storeOf([]),
      activeArchiveAncestors: storeOf([]),
      activeArchiveWorkspaces: storeOf([]),
      soleArchiveChats: storeOf([]),
      selectedRows: storeOf([]),
      workspaceTerminals: storeOf([]),
      worktrees: storeOf([[worktreeKey("h1", "/repo-wt-1"), { kind: "git", worktreePath: "/repo-wt-1", mainWorktreePath: "/repo", isMain: false, branch: "feat/sub", defaultBranch: "main", head: "1234567", detached: false }]]),
      branchesBelow: storeOf([]),
      isTopPinned: () => true,
      isLevelPinned: () => false,
      includesHost: () => true,
      retitleAvailable: () => true,
      guard: (fn: Any) => fn,
      hasPendingPermission: () => true,
      unreadUnder: () => [],
      markRead() {},
      setTopPinned() {},
      toggleSelectRow() {},
      handleRowSelect: () => true,
      setRowDescriptor: (k: string, d: Any) => descriptors.set(k, d),
      openContextMenu: (_title: string, _x: number, _y: number, items: Any, details: Any) => menus.push({ items, details }),
      openBatchContextMenu() {},
    };

    capturedEffects = [];
    const node = { kind: "agent" as const, key: agentKey, ownsWorkspace: true, children: [] };
    const out = AgentRow({ node, depth: 1, open: true, away: wsKey, lane: null, runningBadge: null, ctx });
    for (const eff of capturedEffects) eff();

    // Descriptor reports worktree + uncommitted changes for batch archive warnings.
    const desc = plain(descriptors.get(agentKey));
    assert.equal(desc.worktree, true);
    assert.equal(desc.hasChanges, true);

    // The owning row exposes separate chat and workspace actions.
    const rowEl = findAll(out, (el) => el.type === "Row")[0]!;
    rowEl.props.onLongPress();
    assert.equal(menus.length, 1);
    assert.ok(menus[0].items.some((i: Any) => i.id === "archive" && i.label === "archiveChat" && !i.disabled));
    assert.ok(menus[0].items.some((i: Any) => i.id === "archive-workspace" && i.label === "archiveWorkspace" && i.danger && !i.disabled));
    for (const id of ["reload-agent", "mark-unread", "ai-retitle", "new-terminal"]) {
      assert.ok(menus[0].items.some((i: Any) => i.id === id), `expected ${id} in AgentRow context menu`);
    }
    assert.ok(menus[0].details, "compact long-press receives detail lines");

    // Hovering preserves the needs_input StatusMark alongside HoverActions.
    const hoverMarks = findAll(rowEl.props.children(true), (el) => typeName(el) === "StatusMark");
    assert.equal(hoverMarks.length, 1);
    assert.equal(hoverMarks[0]!.props.bucket, "needs_input");

    // At rest in single layout, PinMark comes before WorktreeMark (matching WorkspaceRow).
    const typesAtRest = findAll(
      rowEl.props.children(false),
      (el) => typeName(el) === "PinMark" || typeName(el) === "WorktreeMark",
    ).map(typeName);
    assert.deepEqual(typesAtRest, ["PinMark", "WorktreeMark"]);

    await t.test("folded workspace and chat rows fit branch summaries in the existing detail line", () => {
      const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
      const branches = [{ label: "feat/child", count: 2 }];
      const branchesBelow = storeOf([[agentKey, branches], [wsKey, branches]]);
      for (const rowLayout of ["two-line", "single", "quiet"] as const) {
        const prefs = { ...settings, rowLayout, rowDisplay: { ...settings.rowDisplay, branch: true } };
        for (const open of [false, true]) {
          const props = { depth: 1, open, lane: null, runningBadge: null, ctx: { ...ctx, settings: prefs, branchesBelow, retitleAvailable: () => false } };
          for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: wsKey })]) {
            const [frame] = findAll(result, (el) => el.type === "Row");
            const body = frame.props.children(false);
            const details = findAll(body, (el) => el.props.style === sessionLayout.sessionDetailLine);
            const summaries = (tree: unknown) => findAll(tree, (el) => typeName(el) === "BranchesBelow");
            assert.equal(frame.props.withDetails, rowLayout === "two-line");
            assert.equal(details.length, rowLayout === "two-line" ? 1 : 0);
            assert.equal(summaries(body).length, !open && rowLayout !== "quiet" ? 1 : 0);
            if (!open && rowLayout === "two-line") assert.equal(summaries(details[0]).length, 1);
            assert.equal(summaries(frame.props.card()).length, open ? 0 : 1);
          }
        }
      }
    });

    await t.test("only child chats offer detach on carrier and agent menus, including remote and running chats", () => {
      const previousParent = agentSnap.parentAgent;
      const previousStatus = agentSnap.status;
      try {
        for (const parent of [null, { key: '["devbox","parent"]', hostId: "devbox" }]) {
          agentSnap.parentAgent = parent;
          agentSnap.status = "running";
          const props = { depth: 1, open: true, lane: null, runningBadge: null, ctx: { ...ctx, retitleAvailable: () => false } };
          const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
          for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: wsKey })]) {
            const row = findAll(result, (el) => el.type === "Row")[0]!;
            for (const openMenu of [() => row.props.onContextMenu(1, 2), () => row.props.onLongPress()]) {
              openMenu();
              const action = menus.at(-1)!.items.find((i: Any) => i.id === "detach");
              assert.equal(!!action, !!parent);
              if (action) {
                assert.equal(action.disabled, false, "running is not a detach blocker");
                action.onPress();
                assert.equal(detachCalls.at(-1).ref, ctx.agentRefs.get(agentKey));
                assert.equal(detachCalls.at(-1).parentKey, parent!.key);
                assert.equal(findAll(result, (el) => el.type === "DetachModal")[0]!.props.state.begin, action.onPress);
              }
            }
          }
        }
        const result = WorkspaceRow({ depth: 0, open: false, lane: null, runningBadge: null, ctx: { ...ctx, retitleAvailable: () => false },
          node: { kind: "workspace", key: wsKey, agentKey: null, children: [] } });
        findAll(result, (el) => el.type === "Row")[0]!.props.onLongPress();
        assert.equal(menus.at(-1)!.items.some((i: Any) => i.id === "detach"), false, "empty workspaces are not chats");
      } finally {
        agentSnap.parentAgent = previousParent;
        agentSnap.status = previousStatus;
      }
    });

    await t.test("normal rows open the immediate parent and create children on their actual workspace in every grouping", () => {
      const previousParent = agentSnap.parentAgent;
      const previousStatus = agentSnap.status;
      try {
        for (const grouping of ["project", "status", "host"]) {
          for (const parent of [null, { kind: "agent", key: '["devbox","parent"]', hostId: "devbox", id: "parent" }]) {
            agentSnap.parentAgent = parent;
            agentSnap.status = "running";
            const props = { depth: 1, open: true, lane: null, runningBadge: null, ctx: { ...ctx, retitleAvailable: () => false, settings: { ...settings, grouping } } };
            for (const result of [WorkspaceRow({ ...props, node: { kind: "workspace", key: wsKey, agentKey, children: [] } }), AgentRow({ ...props, node, away: wsKey })]) {
              const row = findAll(result, (el) => el.type === "Row")[0]!;
              for (const openMenu of [() => row.props.onContextMenu(1, 2), () => row.props.onLongPress()]) {
                openMenu();
                const items = menus.at(-1)!.items;
                const jump = items.find((i: Any) => i.id === "jump-parent");
                assert.equal(!!jump, !!parent);
                if (jump) { jump.onPress(); assert.equal(parentJumps.at(-1), parent); }
                const create = items.find((i: Any) => i.id === "new-child-chat");
                assert.equal(create.disabled, false, "running parents can create a blank child");
                create.onPress();
                assert.equal(childChatCalls.at(-1).target.parent, ctx.agentRefs.get(agentKey));
                assert.equal(childChatCalls.at(-1).target.workspace, agentSnap.workspace);
                assert.equal(childChatCalls.at(-1).target.model, agentSnap.model);
                assert.equal(childChatCalls.at(-1).openAgent, ctx.view.navigation.openAgent);
                assert.equal(findAll(result, (el) => el.type === "NewChildChatModal")[0]!.props.state.begin, create.onPress);
              }
            }
          }
        }
        const result = WorkspaceRow({ depth: 0, open: false, lane: null, runningBadge: null, ctx: { ...ctx, retitleAvailable: () => false },
          node: { kind: "workspace", key: wsKey, agentKey: null, children: [] } });
        findAll(result, (el) => el.type === "Row")[0]!.props.onLongPress();
        assert.equal(menus.at(-1)!.items.some((i: Any) => i.id === "jump-parent" || i.id === "new-child-chat"), false, "empty workspaces are not chats");
        assert.equal((HOVER_ACTIONS as readonly string[]).includes("new-child-chat"), false);
        assert.equal((HOVER_ACTIONS as readonly string[]).includes("jump-parent"), false);
      } finally { agentSnap.parentAgent = previousParent; agentSnap.status = previousStatus; }
    });

    await t.test("pending child creation disables duplicate creates and archive; pending archive disables creates", () => {
      const props = { depth: 0, open: false, lane: null, runningBadge: null, ctx: { ...ctx, retitleAvailable: () => false } };
      try {
        for (const pending of ["create", "archive"]) {
          childChatPending = pending === "create";
          archivePending = pending === "archive";
          for (const result of [WorkspaceRow({ ...props, node: { kind: "workspace", key: wsKey, agentKey, children: [] } }), AgentRow({ ...props, node, away: wsKey })]) {
            findAll(result, (el) => el.type === "Row")[0]!.props.onLongPress();
            const items = menus.at(-1)!.items;
            assert.equal(items.find((i: Any) => i.id === "new-child-chat").disabled, true);
            assert.equal(items.find((i: Any) => i.id === "archive").disabled, true);
            assert.equal(items.find((i: Any) => i.id === "archive-workspace").disabled, true);
          }
        }
      } finally { childChatPending = false; archivePending = false; }
    });

    await t.test("pending detach blocks repeat detach and archive without adding a hover action", () => {
      detachPending = true;
      try {
        const props = { depth: 0, open: false, lane: null, runningBadge: null, ctx: { ...ctx, retitleAvailable: () => false } };
        for (const result of [WorkspaceRow({ ...props, node: { kind: "workspace", key: wsKey, agentKey, children: [] } }), AgentRow({ ...props, node, away: wsKey })]) {
          findAll(result, (el) => el.type === "Row")[0]!.props.onLongPress();
          const items = menus.at(-1)!.items;
          assert.equal(items.find((i: Any) => i.id === "detach").disabled, true);
          assert.equal(items.find((i: Any) => i.id === "archive").disabled, true);
          assert.equal(items.find((i: Any) => i.id === "archive-workspace").disabled, true);
        }
        assert.equal((HOVER_ACTIONS as readonly string[]).includes("detach"), false);
      } finally { detachPending = false; }
    });

    await t.test("a same-workspace agent in Project grouping still shows branch, project and host", () => {
      const sharedCtx = {
        ...ctx,
        settings: { ...settings, grouping: "project", rowLayout: "two-line" },
        worktrees: storeOf([]),
      };
      const sharedRow = AgentRow({ node: { ...node, ownsWorkspace: false }, depth: 0, open: true, away: wsKey, lane: null, runningBadge: null, ctx: sharedCtx });
      const row = findAll(sharedRow, (el) => el.type === "Row")[0]!;
      const facts = findAll(row.props.children(false), (el) => el.type === "WorkspaceRowDetails")[0];
      assert.equal(facts?.props.fields.branch, "feat/sub");
      assert.equal(facts?.props.fields.project, "repo");
      assert.equal(facts?.props.fields.reference.hostId, "h1");
      assert.equal(facts?.props.includeRuntime, false);
      assert.equal(facts?.props.extra, null);
    });

    await t.test("workspace and agent rows put host after the status dot and capsule but keep activity at the right edge", () => {
      const previousParent = agentSnap.parentAgent;
      try {
        for (const parent of [null, { key: '["devbox","parent"]', hostId: "devbox" }]) {
          agentSnap.parentAgent = parent;
          const props = { depth: 1, open: false, lane: null, runningBadge: null, ctx: { ...ctx, retitleAvailable: () => false } };
          const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
          for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: wsKey })]) {
            const row = findAll(result, (el) => el.type === "Row")[0]!;
            const content = row.props.children(false);
            const badge = findAll(content, (el) => el.type === "RowHostBadges")[0]!;
            assert.equal(badge.props.hostId, "h1");
            assert.equal(badge.props.detailHostId, "h1");
            assert.equal(badge.props.parentHostId, parent?.hostId ?? null);
            const titleLine = findAll(content, (el) => el.props.children?.includes?.(badge))[0]!;
            const [status, host, trailing] = titleLine.props.children.slice(-3);
            assert.equal(host, badge);
            assert.deepEqual(findAll(status, (el) => el.type === "StatusMark" || el.type === "RowCapsule").map(typeName), ["RowCapsule", "StatusMark"]);
            assert.equal(trailing.type, "WorkspaceTrailing");
          }
        }
      } finally {
        agentSnap.parentAgent = previousParent;
      }
    });

    await t.test("workspace rename is separate on carrier, nested, and shared-workspace chats in every grouping", () => {
      const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
      for (const grouping of ["project", "status", "host"]) {
        const props = { depth: 0, open: true, lane: null, runningBadge: null, ctx: {
          ...ctx, retitleAvailable: () => false, settings: { ...settings, grouping },
        } };
        for (const [result, primaryLabel] of [
          [WorkspaceRow({ ...props, node: workspace }), "renameChatAndWorkspace"],
          [AgentRow({ ...props, node, away: wsKey }), "renameChat"],
          [AgentRow({ ...props, node: { ...node, ownsWorkspace: false }, away: null }), "renameChat"],
        ]) {
          const row = findAll(result, (el) => el.type === "Row")[0]!;
          for (const openMenu of [() => row.props.onContextMenu(12, 34), () => row.props.onLongPress()]) {
            openMenu();
            const { items } = menus.at(-1)!;
            assert.equal(items.find((i: Any) => i.id === "rename").label, primaryLabel);
            const action = items.find((i: Any) => i.id === "rename-workspace");
            assert.equal(action.label, "renameWorkspace");
            assert.ok(!action.disabled);
            action.onPress();
            assert.equal(workspaceRenames.at(-1)?.ref, ctx.workspaceRefs.get(wsKey));
            assert.equal(workspaceRenames.at(-1)?.current, wsSnap.title);
            const modal = findAll(result, (el) => el.type === "RenameModal" && el.props.title === "renameWorkspace")[0]!;
            assert.equal(modal.props.state.begin, action.onPress);
            assert.equal(modal.props.onAiRetitle, undefined);
          }
        }
      }
    });

    await t.test("empty and remote carrier rows offer only one workspace rename", () => {
      for (const remote of [false, true]) {
        const reference = { ...ctx.agentRefs.get(agentKey), hostId: "remote-host" };
        const props = { depth: 0, open: true, lane: null, runningBadge: null, ctx: {
          ...ctx, retitleAvailable: () => false,
          agentRefs: remote ? new Map([[agentKey, reference]]) : ctx.agentRefs,
        } };
        const result = WorkspaceRow({ ...props, node: { kind: "workspace", key: wsKey, agentKey: remote ? agentKey : null, children: [] } });
        findAll(result, (el) => el.type === "Row")[0]!.props.onContextMenu(0, 0);
        const renames = menus.at(-1)!.items.filter((i: Any) => i.id.startsWith("rename"));
        assert.equal(renames.length, 1);
        assert.equal(renames[0].label, "renameWorkspace");
      }
    });

    await t.test("remote chats can rename their workspace even when chat rename is unavailable", () => {
      const reference = { ...ctx.agentRefs.get(agentKey), hostId: "remote-host" };
      const workspaceRef = { ...ctx.workspaceRefs.get(wsKey), hostId: "remote-host" };
      const result = AgentRow({ node, depth: 0, open: true, away: null, lane: null, runningBadge: null, ctx: {
        ...ctx, agentRefs: new Map([[agentKey, reference]]), workspaceRefs: new Map([[wsKey, workspaceRef]]),
      } });
      findAll(result, (el) => el.type === "Row")[0]!.props.onContextMenu(0, 0);
      const { items } = menus.at(-1)!;
      assert.equal(items.find((i: Any) => i.id === "rename").disabled, true);
      const action = items.find((i: Any) => i.id === "rename-workspace");
      assert.ok(action && !action.disabled);
      action.onPress();
      assert.equal(workspaceRenames.at(-1)?.ref, workspaceRef);
    });

    await t.test("a chat with no workspace does not offer workspace rename", () => {
      const result = AgentRow({ node, depth: 0, open: true, away: null, lane: null, runningBadge: null, ctx: {
        ...ctx, agentWorkspace: new Map(),
      } });
      findAll(result, (el) => el.type === "Row")[0]!.props.onContextMenu(0, 0);
      assert.equal(menus.at(-1)!.items.some((i: Any) => i.id === "rename-workspace"), false);
      assert.equal(menus.at(-1)!.items.some((i: Any) => i.id === "archive-workspace"), false);
    });

    await t.test("a running sibling blocks workspace archive but not chat archive", () => {
      const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
      const archiveCtx = {
        ...ctx, retitleAvailable: () => false, activeArchiveWorkspaces: storeOf([[wsKey, true]]),
        soleArchiveChats: storeOf([[wsKey, null]]),
      };
      const props = { depth: 0, open: true, lane: null, runningBadge: null, ctx: archiveCtx };
      for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: wsKey })]) {
        findAll(result, (el) => el.type === "Row")[0]!.props.onContextMenu(0, 0);
        const { items } = menus.at(-1)!;
        assert.equal(items.find((i: Any) => i.id === "archive").disabled, false);
        assert.equal(items.find((i: Any) => i.id === "archive-workspace").disabled, true);
        assert.equal(findAll(result, (el) => el.type === "ArchiveModal")[0]?.props.state.target.kind, "agent");
      }
    });

    await t.test("an empty row has one workspace action; secondary chats also offer explicit workspace archive", () => {
      const props = { depth: 0, open: true, lane: null, runningBadge: null, ctx: { ...ctx, retitleAvailable: () => false } };
      const workspace = { kind: "workspace", key: wsKey, agentKey: null, children: [] };
      for (const [result, label] of [
        [WorkspaceRow({ ...props, node: workspace }), "archiveWorkspace"],
        [AgentRow({ ...props, node: { ...node, ownsWorkspace: false }, away: wsKey }), "archiveChat"],
        [AgentRow({ ...props, node: { ...node, ownsWorkspace: false }, away: null }), "archiveChat"],
      ]) {
        findAll(result, (el) => el.type === "Row")[0]!.props.onLongPress();
        const { items } = menus.at(-1)!;
        assert.equal(items.find((i: Any) => i.id === "archive").label, label);
        const explicit = items.find((i: Any) => i.id === "archive-workspace");
        assert.equal(!!explicit, label === "archiveChat");
        if (label === "archiveWorkspace") {
          items.find((i: Any) => i.id === "archive").onPress();
          assert.equal(archiveCalls.at(-1).options.emptyWorkspace, ctx.soleArchiveChats);
        }
        if (explicit) {
          assert.equal(explicit.label, "archiveWorkspace");
          assert.equal(explicit.disabled, false);
          explicit.onPress();
          assert.equal(archiveCalls.at(-1).target.ref, ctx.workspaceRefs.get(wsKey));
          assert.equal(archiveCalls.at(-1).options.lastChat, undefined, "explicit action always confirms");
        }
      }
    });

    await t.test("archiving the last chat uses its workspace action, even on a nested row", () => {
      const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
      const props = { depth: 0, open: true, lane: null, runningBadge: null, ctx: {
        ...ctx, retitleAvailable: () => false, soleArchiveChats: storeOf([[wsKey, agentKey]]),
      } };
      for (const [key, result] of [
        [wsKey, WorkspaceRow({ ...props, node: workspace })],
        [agentKey, AgentRow({ ...props, node, away: wsKey })],
        [agentKey, AgentRow({ ...props, node: { ...node, ownsWorkspace: false }, away: null })],
      ] as const) {
        for (const effect of capturedEffects.splice(0)) effect();
        const row = findAll(result, (el) => el.type === "Row")[0]!;
        row.props.onContextMenu(0, 0);
        const { items } = menus.at(-1)!;
        const action = items.find((i: Any) => i.id === "archive");
        assert.equal(action.label, "archiveChatAndWorkspace");
        assert.equal(action.disabled, false);
        const explicit = items.find((i: Any) => i.id === "archive-workspace");
        assert.ok(explicit && !explicit.disabled);
        assert.notEqual(explicit.onPress, action.onPress, "explicit workspace archive has its own confirmation");
        explicit.onPress();
        assert.equal(archiveCalls.at(-1).target.ref, ctx.workspaceRefs.get(wsKey));
        assert.equal(archiveCalls.at(-1).options.lastChat, undefined);
        const modal = findAll(result, (el) => el.type === "WorkspaceArchiveModal")[0]!;
        assert.equal(modal.props.state.target.ref.key, wsKey);
        assert.equal(modal.props.state.target.worktree, true);
        assert.equal(modal.props.state.target.hasChanges, true);
        assert.equal(action.onPress, modal.props.state.begin);
        const hover = findAll(row.props.children(true), (el) => el.type === "HoverActions")[0]!;
        assert.equal(hover.props.items.find((i: Any) => i.id === "archive").onPress, action.onPress);
        assert.equal(descriptors.get(key)?.archiveTarget.kind, "agent", "batch archive stays chat-only");
      }
    });

    await t.test("explicit workspace archive displays its own confirmation even on the last chat", () => {
      explicitWorkspaceConfirming = true;
      try {
        const props = { depth: 0, open: true, lane: null, runningBadge: null, ctx: {
          ...ctx, retitleAvailable: () => false, soleArchiveChats: storeOf([[wsKey, agentKey]]),
        } };
        const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
        for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: null })]) {
          findAll(result, (el) => el.type === "Row")[0]!.props.onContextMenu(0, 0);
          const explicit = menus.at(-1)!.items.find((i: Any) => i.id === "archive-workspace");
          assert.ok(explicit);
          const modal = findAll(result, (el) => el.type === "WorkspaceArchiveModal").find((el) => el.props.state.confirming);
          assert.ok(modal, "the explicit confirmation must not be hidden by the last-chat action");
          assert.equal(modal.props.state.begin, explicit.onPress);
          assert.equal(modal.props.title, wsSnap.title);
          assert.equal(modal.props.target.worktree, true);
          assert.equal(modal.props.target.hasChanges, true);
          assert.equal(modal.props.state.options.lastChat, undefined);
        }
      } finally { explicitWorkspaceConfirming = false; }
    });

    await t.test("shared and remote chats target their workspace and honor its running indicator", () => {
      const originalIndicator = wsSnap.indicator;
      const remoteWs = { key: '["remote","workspace"]', id: "workspace", hostId: "remote" };
      try {
        for (const indicator of ["idle", "running"]) {
          wsSnap.indicator = indicator;
          const result = AgentRow({ node: { ...node, ownsWorkspace: false }, depth: 0, open: true, away: null, lane: null, runningBadge: null, ctx: {
            ...ctx, agentWorkspace: new Map([[agentKey, remoteWs.key]]), workspaceRefs: new Map([[remoteWs.key, remoteWs]]),
          } });
          findAll(result, (el) => el.type === "Row")[0]!.props.onContextMenu(0, 0);
          const explicit = menus.at(-1)!.items.find((i: Any) => i.id === "archive-workspace");
          assert.ok(explicit);
          assert.equal(explicit.disabled, indicator === "running");
          const modal = findAll(result, (el) => el.type === "WorkspaceArchiveModal")[0]!;
          assert.equal(modal.props.target.ref, remoteWs);
          assert.equal(modal.props.state.options.enabled, indicator === "idle");
          assert.equal(modal.props.target.hasChanges, true);
        }
      } finally { wsSnap.indicator = originalIndicator; }
    });

    await t.test("the last chat cannot archive a busy workspace through the row", () => {
      const props = { depth: 0, open: true, lane: null, runningBadge: null, ctx: {
        ...ctx, retitleAvailable: () => false, soleArchiveChats: storeOf([[wsKey, agentKey]]),
        activeArchiveWorkspaces: storeOf([[wsKey, true]]),
      } };
      const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
      for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: wsKey })]) {
        findAll(result, (el) => el.type === "Row")[0]!.props.onContextMenu(0, 0);
        const action = menus.at(-1)!.items.find((i: Any) => i.id === "archive");
        assert.equal(action.label, "archiveChatAndWorkspace");
        assert.equal(action.disabled, true, "do not fall back to chat-only archive and leave an empty workspace");
      }
    });

    await t.test("a child outside the display tree still requires confirmation", () => {
      const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
      const props = { depth: 0, open: true, lane: null, runningBadge: null, ctx: {
        ...ctx, retitleAvailable: () => false, archiveChildCounts: storeOf([[agentKey, 1]]),
      } };
      const result = WorkspaceRow({ ...props, node: workspace });
      assert.equal(findAll(result, (el) => el.type === "ArchiveModal")[0]?.props.state.options.descendants, 1);
      findAll(result, (el) => el.type === "Row")[0]!.props.onLongPress();
      assert.equal(menus.at(-1)!.items.some((i: Any) => i.id === "toggle-children"), false);
    });

    await t.test("shared-workspace chats show their own timestamp in the trailing slot", () => {
      const sharedNode = { ...node, ownsWorkspace: false };
      const result = AgentRow({ node: sharedNode, depth: 0, open: true, away: wsKey, lane: null, runningBadge: null, ctx });
      const row = findAll(result, (el) => el.type === "Row")[0]!;
      const trailing = findAll(row.props.children(false), (el) => el.type === "WorkspaceTrailing")[0];
      assert.equal(trailing?.props.activityAt, agentSnap.lastActivityAt);
      assert.equal(trailing?.props.diff, null);
    });

    await t.test("the carrier chat's time is independent of its workspace's status time", () => {
      const ws = { kind: "workspace", key: wsKey, agentKey, children: [] };
      const statusCtx = { ...ctx, retitleAvailable: () => false, settings: { ...settings, rowLayout: "quiet" } };
      const timestamp = (key: string | null) => {
        const result = WorkspaceRow({ node: { ...ws, agentKey: key }, depth: 0, open: true, lane: null, runningBadge: null, ctx: statusCtx });
        const row = findAll(result, (el) => el.type === "Row")[0]!;
        return findAll(row.props.children(false), (el) => el.type === "WorkspaceTrailing")[0]?.props.activityAt;
      };
      assert.equal(timestamp(agentKey), agentSnap.lastActivityAt);
      assert.equal(timestamp(null), wsSnap.statusEnteredAt);
    });

    await t.test("the carrier chat's status mark ignores other running chats in the workspace", () => {
      const ws = { kind: "workspace", key: wsKey, agentKey, children: [] };
      const statusCtx = { ...ctx, hasPendingPermission: () => false, retitleAvailable: () => false };
      const bucket = () => {
        const result = WorkspaceRow({ node: ws, depth: 0, open: true, lane: null, runningBadge: null, ctx: statusCtx });
        const row = findAll(result, (el) => el.type === "Row")[0]!;
        return findAll(row.props.children(false), (el) => el.type === "StatusMark")[0]?.props.bucket;
      };
      wsSnap.indicator = "running";
      try {
        assert.equal(bucket(), "done");
        agentSnap.status = "running";
        assert.equal(bucket(), "running");
      } finally {
        agentSnap.status = "idle";
        wsSnap.indicator = "idle";
      }
    });

    await t.test("workspace and agent rows show delegated unread results until marked read", () => {
      const workspaceNode = { kind: "workspace", key: wsKey, agentKey, children: [] };
      const statusCtx = { ...ctx, hasPendingPermission: () => false, retitleAvailable: () => false,
        settings: { ...settings, hoverActions: [] }, statusAgentWorkspaces: new Map([[agentSnap.parentAgent!.key, "other-workspace"]]) };
      const buckets = () => [
        WorkspaceRow({ node: workspaceNode, depth: 0, open: true, lane: null, runningBadge: null, ctx: statusCtx }),
        AgentRow({ node, depth: 1, open: true, away: wsKey, lane: null, runningBadge: null, ctx: statusCtx }),
      ].map(result => {
        const row = findAll(result, element => element.type === "Row")[0]!;
        return findAll(row.props.children(false), element => element.type === "StatusMark")[0]?.props.bucket;
      });
      try {
        agentSnap.status = "closed";
        agentSnap.requiresAttention = true;
        agentSnap.attentionReason = "finished";
        assert.deepEqual(buckets(), ["attention", "attention"]);
        statusCtx.statusAgentWorkspaces = new Map([[agentSnap.parentAgent!.key, wsKey]]);
        assert.deepEqual(buckets(), ["done", "done"]);
        statusCtx.statusAgentWorkspaces = new Map();
        assert.deepEqual(buckets(), ["attention", "attention"]);
        agentSnap.requiresAttention = false;
        agentSnap.attentionReason = null;
        assert.deepEqual(buckets(), ["done", "done"]);
      } finally {
        agentSnap.status = "idle";
        agentSnap.requiresAttention = false;
        agentSnap.attentionReason = null;
      }
    });

    for (const symptom of ["archive slot", "persistent pins"]) {
      await t.test(`strict hover replacement: ${symptom}`, () => {
        const rowParts = loadClient("client/tree/row.tsx", [], { modules: {
          "../../shared/sidebar-settings": { HOVER_ACTIONS }, "../look": look,
        } });
        const { StatusMark } = loadClient("client/marks.tsx", [], { modules: {
          "./look": look, "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
        } });
        const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
        const statusCtx = { ...ctx, hasPendingPermission: () => false, retitleAvailable: () => false,
          isTopPinned: () => false, isLevelPinned: () => true,
          settings: { ...settings, hoverActions: ["archive"] },
        };
        const props = { depth: 0, open: false, lane: null, runningBadge: null, ctx: statusCtx };
        for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: wsKey })]) {
          const row = findAll(result, el => el.type === "Row")[0]!;
          const resting = row.props.children(false);
          const hovered = row.props.children(true);
          for (const [content, slot] of [[resting, "StatusMark"], [hovered, "HoverActions"]] as const) {
            const capsule = findAll(content, el => el.type === "RowCapsule")[0]!;
            const group = findAll(content, el => el.props.children?.includes?.(capsule))[0]!;
            assert.deepEqual(Array.from(group.props.children.filter(Boolean), typeName), ["RowCapsule", slot],
              "capsule stays to the left of both the status dot and its Archive replacement");
            assert.equal(group.props.style.gap, 4);
          }
          if (symptom === "persistent pins") {
            assert.equal(findAll(hovered, el => el.type === "PinMark" && el.props.level).length, 1,
              "hover must preserve the level pin in its original location");
          } else {
            const mark = findAll(resting, el => el.type === "StatusMark")[0]!;
            const actions = findAll(hovered, el => el.type === "HoverActions")[0]!;
            const archive = findAll(rowParts.HoverActions(actions.props), el => typeName(el) === "HoverButton" && el.props.icon === "Archive")[0]!;
            assert.equal(rowParts.HoverButton(archive.props).props.style.width, StatusMark(mark.props).props.style.width,
              "Archive must occupy the exact snug status slot");
          }
        }
      });
    }

    await t.test("bookmarked rows omit the sidebar bookmark mark and only show shortcut hover button when enabled", () => {
      const rowParts = loadClient("client/tree/row.tsx", [], { modules: {
        "../../shared/sidebar-settings": { HOVER_ACTIONS }, "../look": look,
        "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      } });
      const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
      for (const shortcut of [false, true]) for (const level of [false, true]) for (const hoverActions of [[], ["archive"], ["shortcut", "archive"]]) {
        const removed: unknown[] = [];
        const statusCtx = { ...ctx, hasPendingPermission: () => false, retitleAvailable: () => false,
          isTopPinned: () => shortcut, isLevelPinned: () => level,
          setTopPinned: (...args: unknown[]) => removed.push(args),
          settings: { ...settings, hoverActions },
        };
        const props = { depth: 0, open: false, lane: null, runningBadge: null, ctx: statusCtx };
        for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: wsKey })]) {
          const row = findAll(result, el => el.type === "Row")[0]!;
          const hovered = row.props.children(true);
          const restingPins = findAll(row.props.children(false), el => el.type === "PinMark")[0]!;
          const pins = findAll(hovered, el => el.type === "PinMark")[0]!;
          assert.equal(pins.props.level, restingPins.props.level);
          const renderedPins = rowParts.PinMark(pins.props);
          assert.equal(findAll(renderedPins, el => el.type === "Icon" && el.props.name === "Pin").length, level ? 1 : 0);
          assert.equal(findAll(renderedPins, el => el.type === "Icon" && el.props.name === "Bookmark").length, 0);
          assert.equal(findAll(renderedPins, el => typeName(el) === "HoverButton").length, 0);
          const actions = findAll(hovered, el => el.type === "HoverActions")[0]!;
          const shortcutButtons = findAll(rowParts.HoverActions(actions.props), el => typeName(el) === "HoverButton" && el.props.icon === "Bookmark");
          assert.equal(shortcutButtons.length, hoverActions.includes("shortcut") ? 1 : 0);
          if (shortcut && hoverActions.includes("shortcut")) {
            assert.equal(shortcutButtons[0]!.props.hoverIcon, "BookmarkMinus");
            const button = rowParts.HoverButton(shortcutButtons[0]!.props);
            const before = removed.length;
            let stopped = false;
            button.props.onPress({ stopPropagation() { stopped = true; } });
            assert.equal(stopped, true);
            assert.equal(removed.length, before + 1, "the shortcut-removal hover action remains usable when enabled");
          }
        }
      }
    });

    await t.test("idle parents retain their status on hover when a running descendant blocks archive", () => {
      const { HoverActions } = loadClient("client/tree/row.tsx", [], { modules: {
        "../../shared/sidebar-settings": { HOVER_ACTIONS },
      } });
      const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
      const statusCtx = { ...ctx, hasPendingPermission: () => false, retitleAvailable: () => false,
        settings: { ...settings, hoverActions: ["archive"] },
        descendantSummary: storeOf([
          [agentKey, { totalCount: 1, hasActiveDescendants: true }],
          [wsKey, { totalCount: 1, hasActiveDescendants: true }],
        ]),
      };
      const props = { depth: 0, open: false, lane: null, runningBadge: null, ctx: statusCtx };
      for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: wsKey })]) {
        const row = findAll(result, el => el.type === "Row")[0]!;
        assert.equal(findAll(row.props.children(false), el => el.type === "StatusMark")[0]?.props.bucket, "done");
        const hovered = row.props.children(true);
        const actions = findAll(hovered, el => el.type === "HoverActions")[0]!;
        const archive = actions.props.items.find((item: Any) => item.id === "archive");
        assert.equal(archive.disabled, true, "running descendants must still prevent archive");
        assert.equal(findAll(HoverActions(actions.props), el => typeName(el) === "HoverButton" && el.props.icon === "Archive").length, 0);
        assert.equal(findAll(hovered, el => el.type === "StatusMark")[0]?.props.bucket, "done",
          "hover must not leave an empty status slot when archive is unavailable");
      }
    });

    await t.test("idle status is replaced only by a visible archive hover button", () => {
      const { HoverActions } = loadClient("client/tree/row.tsx", [], { modules: {
        "../../shared/sidebar-settings": { HOVER_ACTIONS },
      } });
      const workspace = { kind: "workspace", key: wsKey, agentKey, children: [] };
      const cases = [
        { name: "available", hoverActions: ["archive"], indicator: "idle", linked: false, pending: false, archiveVisible: true },
        { name: "hover disabled", hoverActions: [], indicator: "idle", linked: false, pending: false, archiveVisible: false },
        { name: "copy only", hoverActions: ["copy-ref"], indicator: "idle", linked: false, pending: false, archiveVisible: false },
        { name: "busy workspace", hoverActions: ["archive"], indicator: "running", linked: false, pending: false, archiveVisible: false },
        { name: "remote child running", hoverActions: ["archive"], indicator: "idle", linked: true, pending: false, archiveVisible: false },
        { name: "archive pending", hoverActions: ["archive"], indicator: "idle", linked: false, pending: true, archiveVisible: false },
      ];
      try {
        for (const c of cases) {
          wsSnap.indicator = c.indicator;
          archivePending = c.pending;
          const statusCtx = { ...ctx, hasPendingPermission: () => false, retitleAvailable: () => false,
            settings: { ...settings, hoverActions: c.hoverActions },
            soleArchiveChats: storeOf([[wsKey, agentKey]]),
            activeArchiveAncestors: storeOf(c.linked ? [[agentKey, true]] : []),
          };
          const props = { depth: 0, open: false, lane: null, runningBadge: null, ctx: statusCtx };
          for (const result of [WorkspaceRow({ ...props, node: workspace }), AgentRow({ ...props, node, away: wsKey })]) {
            const row = findAll(result, el => el.type === "Row")[0]!;
            assert.equal(findAll(row.props.children(false), el => el.type === "StatusMark")[0]?.props.bucket, "done", c.name);
            const hovered = row.props.children(true);
            const actions = findAll(hovered, el => el.type === "HoverActions")[0]!;
            const buttons = findAll(HoverActions(actions.props), el => typeName(el) === "HoverButton");
            assert.equal(buttons.some(el => el.props.icon === "Archive"), c.archiveVisible, c.name);
            assert.equal(findAll(hovered, el => el.type === "StatusMark").length, c.archiveVisible ? 0 : 1, c.name);
          }
        }
      } finally {
        wsSnap.indicator = "idle";
        archivePending = false;
      }
    });

    await t.test("folded rows keep the parent's own mark beside running subtasks with details hidden", () => {
      const { RowCapsule, FoldCapsule } = loadClient("client/tree/row.tsx", [], { modules: {
        "../../shared/sidebar-perf": sidebarPerf,
        "../keyed-store": { useKeyed: (store: Any, key: string) => store.get(key) },
        "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string, { n }: { n: number }) => `${key}:${n}` }) },
        "@getpaseo/plugin/client/ui": { Icon: "Icon" },
      } });
      const renderCapsule = (props: Any) => FoldCapsule(RowCapsule(props).props);
      const ws = { kind: "workspace" as const, key: wsKey, agentKey, children: [] };
      for (const root of [node, ws]) {
        const summaries = sidebarPerf.computeDescendantSummaries([{ projectKey: "project", roots: [root] }], new Map(), new Map([[agentKey, 2]]));
        const statusCtx = { ...ctx, hasPendingPermission: () => false, retitleAvailable: () => false,
          descendantSummary: summaries, settings: { ...settings, showRunningItems: false } };
        const props = { node: root, depth: 0, open: false, lane: null, runningBadge: null, ctx: statusCtx };
        const tree = root.kind === "agent" ? AgentRow({ ...props, away: wsKey }) : WorkspaceRow(props);
        const children = findAll(tree, el => el.type === "Row")[0]!.props.children(false);
        const ownMark = findAll(children, el => el.type === "StatusMark")[0]!;
        assert.equal(ownMark.props.bucket, "done");
        assert.equal(ownMark.props.snug, true, "both row types trim status-slot whitespace");
        const capsule = findAll(children, el => el.type === "RowCapsule")[0]!;
        const statusGroup = findAll(children, el => el.type === "View" && Array.isArray(el.props.children) && el.props.children.includes(capsule))[0]!;
        assert.equal(statusGroup.props.style.gap, 4, "both row types leave breathing room beside the capsule");
        assert.equal(capsule.props.open, false);
        const badge = renderCapsule(capsule.props);
        assert.equal(findAll(badge, el => el.type === "Icon").length, 0, "only the blue count is shown");
        const count = findAll(badge, el => el.type === "Text" && el.props.accessibilityLabel === "runningSubtasks:2")[0]!;
        assert.equal(textOf(count), "2");
        assert.equal(count.props.style.color, ctx.p.running);
        assert.equal(findAll(badge, el => el.type === "Pressable").length, 0, "no empty fold button");
      }
      const child = { kind: "agent" as const, key: "unseen-child", ownsWorkspace: false, children: [] };
      const doneChild = { kind: "agent" as const, key: "done-child", ownsWorkspace: false, children: [] };
      const failedChild = { kind: "agent" as const, key: "failed-child", ownsWorkspace: false, children: [] };
      const parent = { kind: "agent" as const, key: "folded-parent", ownsWorkspace: false, children: [child, doneChild] };
      const summaries = sidebarPerf.computeDescendantSummaries(
        [{ projectKey: "project", roots: [parent] }],
        new Map([[child.key, { bucket: "attention" as const, activeTurn: false }]]),
      );
      const capsuleCtx = { ...ctx, descendantSummary: summaries };
      const folded = renderCapsule({ node: parent, open: false, running: null, ctx: capsuleCtx });
      const expanded = renderCapsule({ node: parent, open: true, running: null, ctx: capsuleCtx });
      const foldedButton = findAll(folded, el => el.type === "Pressable")[0]!;
      const expandedButton = findAll(expanded, el => el.type === "Pressable")[0]!;
      for (const [button, chevron] of [[foldedButton, "ChevronRight"], [expandedButton, "ChevronDown"]] as const) {
        const style = button.props.style({ pressed: false });
        assert.equal(style.backgroundColor, ctx.p.hover);
        assert.equal(button.props.style({ pressed: false, hovered: true }).backgroundColor, ctx.p.pressed);
        assert.equal(button.props.style({ pressed: true }).backgroundColor, ctx.p.pressed);
        assert.ok(!style.borderWidth, "the capsule has no outline");
        assert.equal(findAll(button, el => el.props.name === chevron)[0]?.props.color, ctx.p.muted);
      }
      assert.equal(textOf(foldedButton), "1/2",
        "folded unread count leads before '/ total' instead of trailing after total");
      const coloredCounts = (tree: Any, color: string) => findAll(tree, el => el.type === "Text" && el.props.style?.color === color).map(textOf);
      assert.deepEqual(coloredCounts(foldedButton, ctx.p.success), ["1"], "only the count carries the unread color");
      assert.deepEqual(coloredCounts(expandedButton, ctx.p.success), [], "expanded child already shows its own status");
      assert.equal(findAll(foldedButton, el => el.type === "View" && el.props.style?.backgroundColor === ctx.p.success).length, 0,
        "the capsule does not repeat the row's status dot");

      const runningChild = { kind: "agent" as const, key: "running-child", ownsWorkspace: false, children: [] };
      const mixedParent = { kind: "agent" as const, key: "mixed-parent", ownsWorkspace: false, children: [child, failedChild, runningChild, doneChild] };
      const mixedSummaries = sidebarPerf.computeDescendantSummaries(
        [{ projectKey: "project", roots: [mixedParent] }],
        new Map([
          [child.key, { bucket: "attention" as const, activeTurn: false }],
          [failedChild.key, { bucket: "failed" as const, activeTurn: false }],
          [runningChild.key, { bucket: "running" as const, activeTurn: true }],
        ]),
      );
      const mixedFolded = renderCapsule({ node: mixedParent, open: false, running: null, ctx: { ...ctx, descendantSummary: mixedSummaries } });
      const mixedButton = findAll(mixedFolded, el => el.type === "Pressable")[0]!;
      assert.equal(mixedButton.props.style({ pressed: false }).backgroundColor, ctx.p.hover,
        "mixed failed + unread + running statuses keep the capsule neutral");
      assert.deepEqual(findAll(mixedButton, el => el.type === "Icon").map(el => el.props.name), ["ChevronRight"],
        "the chevron is the capsule's only icon");
      assert.equal(textOf(mixedButton), "111/4",
        "running and alert counts all lead before '/ total'");
      assert.deepEqual(coloredCounts(mixedButton, ctx.p.running), ["1"]);
      assert.equal(textOf(findAll(mixedButton, el => el.props.accessibilityLabel === "runningSubtasks:1")[0]), "1");
      assert.deepEqual(coloredCounts(mixedButton, ctx.p.danger), ["1"]);
      assert.deepEqual(coloredCounts(mixedButton, ctx.p.success), ["1"]);
    });

    await t.test("workspace and chat rows show a worktree bar without Git RPC data", () => {
      const remoteCtx = { ...ctx, retitleAvailable: () => false, worktrees: storeOf([]), settings: { ...settings, worktreeBadgeMode: "full" } };
      const props = { depth: 0, open: true, lane: null, runningBadge: null, ctx: remoteCtx };
      const workspace = { kind: "workspace", key: wsKey, agentKey: null, children: [] };
      const focused = (active: Any) => ({ ...remoteCtx, view: { ...ctx.view, active } });
      const results = [
        WorkspaceRow({ ...props, node: workspace }),
        AgentRow({ ...props, node, away: wsKey }),
        WorkspaceRow({ ...props, node: workspace, ctx: focused({ workspace }) }),
        AgentRow({ ...props, node, away: wsKey, ctx: focused({ agent: node }) }),
      ];
      assert.deepEqual(results.map(result => findAll(result, el => el.type === "Row")[0]!.props.active), [false, false, true, true]);
      for (const result of results) {
        const row = findAll(result, (el) => el.type === "Row")[0]!;
        const bars = findAll(row.props.children(false), (el) => el.type === "WorktreeBar");
        assert.equal(row.props.hasWorktreeBar, true);
        assert.equal(bars.length, 1);
        assert.equal(bars[0].props.colorKey, worktreeKey(wsSnap.hostId, wsSnap.directory));
      }
    });

    await t.test("both chat row types keep a running mark in the same place on hover", () => {
      const statusCtx = { ...ctx, hasPendingPermission: () => false, retitleAvailable: () => false };
      const sharedProps = { depth: 0, open: true, lane: null, runningBadge: null, ctx: statusCtx };
      const statusPosition = (tree: Any) => {
        const row = findAll(tree, (el) => el.type === "Row")[0]!;
        const mark = (hovered: boolean) => {
          const rendered = row.props.children(hovered);
          const marks = findAll(rendered, (el) => el.type === "StatusMark");
          assert.equal(marks.length, 1, `one running mark with hovered=${hovered}`);
          assert.equal(marks[0].props.bucket, "running");
          const parent = findAll(rendered, (el) => Array.isArray(el.props.children) && el.props.children.includes(marks[0]))[0]!;
          return [parent.type, parent.props.children.indexOf(marks[0])];
        };
        assert.deepEqual(mark(true), mark(false), "hover does not move the mark into another subtree");
      };
      agentSnap.status = "running";
      try {
        statusPosition(AgentRow({ ...sharedProps, node, away: wsKey }));
        statusPosition(WorkspaceRow({ ...sharedProps, node: { kind: "workspace", key: wsKey, agentKey, children: [] } }));
      } finally {
        agentSnap.status = "idle";
      }
    });

    await t.test("status and hover controls occupy the same title-line height", () => {
      const titleHeight = (hovered: boolean) => {
        const titleLine = findAll(rowEl.props.children(hovered), (el) => el.type === "View" && Array.isArray(el.props.children) && el.props.children.some((child: Any) => child?.type === "Text" && textOf(child) === agentSnap.title))[0];
        return titleLine?.props.style.height;
      };
      assert.equal(titleHeight(false), ctx.g.titleLine);
      assert.equal(titleHeight(true), ctx.g.titleLine);
    });
  });

  test("4. ContextMenuHost renders details header on compact layouts and omits it on desktop popovers", () => {
    const { ContextMenuHost } = loadClient<Any>("client/sidebar/context-menu.tsx", [], {
      modules: {
        "react-native": {
          Modal: "RNModal",
          Platform: { OS: "web" },
          Pressable: "Pressable",
          Text: "Text",
          View: "View",
        },
        "@getpaseo/plugin/client/ui": {
          Icon: "Icon",
          Modal: Object.assign((props: Any) => ({ type: "SheetModal", props }), { Content: "ModalContent" }),
        },
      },
    });
    const menu = {
      title: "Session A",
      x: 20,
      y: 20,
      details: { type: "Text", props: { children: "feat/branch · +5 -1" } },
      items: [{ id: "copy", label: "Copy", onPress() {} }],
    };
    const compactTree = ContextMenuHost({ menu, compact: true, onClose() {}, p: palette });
    assert.match(textOf(compactTree), /feat\/branch · \+5 -1/);

    const desktopTree = ContextMenuHost({ menu, compact: false, onClose() {}, p: palette });
    assert.doesNotMatch(textOf(desktopTree), /feat\/branch · \+5 -1/);
  });

  test("5b. PointedAgentRow offers jump-parent, child creation, detach, mark-read, copy actions, and hover card", () => {
    const detachCalls: Any[] = [];
    const childChatCalls: Any[] = [];
    const workspace = { kind: "workspace", key: '["h1","ws1"]', id: "ws1", hostId: "h1" };
    let parent: { key: string; hostId: string } | null = { key: '["devbox","parent"]', hostId: "devbox" };
    let unread = false;
    const { PointedAgentRow } = loadClient<Any>("client/tree/project.tsx", [], {
      modules: {
        "@getpaseo/plugin/client": {
          useAgent: (_r: unknown, sel: (a: Any) => Any) =>
            sel({ title: "Cross-project Worker", provider: "claude", model: "test-model", workspace, status: "closed", requiresAttention: unread, attentionReason: unread ? "finished" : null, parentAgent: parent, cwd: "/other/repo" }),
          useWorkspace: (_r: unknown, sel: (w: Any) => Any) => sel({ branch: "feat/cross", additions: 3, deletions: 1 }),
          useHosts: () => [],
          useProject: () => ({ displayName: "Other", rootPath: "/other" }),
          useTranslation: () => ({ t: (k: string) => k }),
        },
        "@getpaseo/plugin/client/ui": {
          Icon: "Icon",
          copyText: async () => {},
          useToast: () => ({ show() {}, error() {} }),
        },
        "../detach": {
          DetachModal: "DetachModal",
          useDetach: (ref: Any, parentKey: string | null) => ({
            available: !!ref && !!parentKey, enabled: true, confirming: false, pending: false,
            begin: () => detachCalls.push({ ref, parentKey }),
          }),
        },
        "../new-child-chat": {
          NewChildChatModal: "NewChildChatModal",
          useNewChildChat: (target: Any, enabled: boolean, openAgent: Any) => ({
            available: !!target, enabled, editing: false, pending: false,
            begin: () => childChatCalls.push({ target, openAgent }),
          }),
        },
        "../keyed-store": { useKeyed: () => undefined },
        "../marks": { ProviderMark: "ProviderMark", StatusMark: "StatusMark", agentBucket: statusMarks.agentBucket },
        "../look": { worktreeBadge: () => null },
        "../hide-project": { DeleteProjectModal: "D", HideProjectModal: "H", useDeleteProject: () => ({}), useHideProject: () => ({}) },
        "../project-icon": { ProjectIconModal: "I", useProjectIcon: () => ({ available: true, editing: false, begin() {} }) },
        "../rename": { RenameModal: "R", renameFallback: () => ({ kind: "folder", name: "repo" }), useProjectRename: () => ({ available: true, begin() {} }) },
        "../session-actions": { useOpenNewTerminal: () => ({ canOpen: () => true, open() {} }) },
        "./hover-card": { CardDiff: "CardDiff", CardLine: "CardLine", CardTitle: "CardTitle" },
        "./session-rows": { CardBranch: "CardBranch", CardProject: "CardProject", CardTerminals: "CardTerminals" },
        "./row": {
          ProjectName: "ProjectName",
          DragItem: "DragItem",
          Row: "Row",
          titleStyle: () => ({}),
          Glyph: "Glyph",
          useDragSource: () => ({}),
        },
      },
    });

    const revealed: Array<[string, string]> = [];
    const marked: string[][] = [];
    let capturedMenu: Any = null;
    const agentKey = '["h1","pointed"]';
    const ctx: Any = {
      p: palette,
      view: { active: { agent: null }, navigation: { openAgent() {} } },
      agentRefs: new Map([[agentKey, { key: agentKey, id: "pointed", hostId: "h1" }]]),
      agentWorkspace: new Map([[agentKey, '["h1","ws1"]']]),
      statusAgentWorkspaces: new Map([[parent.key, '["devbox","ws1"]']]),
      workspaceRefs: new Map([['["h1","ws1"]', { key: '["h1","ws1"]', id: "ws1", hostId: "h1" }]]),
      worktrees: EMPTY_KEYED_STORE,
      hasPendingPermission: () => false,
      reveal: (proj: string, root: string) => revealed.push([proj, root]),
      unreadUnder: () => [agentKey],
      markRead: (keys: string[]) => marked.push(keys),
      openContextMenu: (_t: string, _x: number, _y: number, items: Any, details: Any) => {
        capturedMenu = { items, details };
      },
    };

    const props = { agentKey, rootProject: "proj_root", rootKey: "node_root", ctx };
    const result = PointedAgentRow(props);
    const row = findAll(result, (el) => el.type === "Row")[0]!;
    assert.equal(typeof row.props.card, "function", "hover card is wired");
    row.props.onContextMenu(10, 10);
    assert.ok(capturedMenu.details, "compact details are wired");
    const ids = capturedMenu.items.map((i: Any) => i.id);
    assert.deepEqual(plain(ids), ["jump-parent", "new-child-chat", "detach", "mark-read", "copy-path", "copy-ref"]);
    capturedMenu.items.find((i: Any) => i.id === "jump-parent").onPress();
    capturedMenu.items.find((i: Any) => i.id === "mark-read").onPress();
    for (const openMenu of [() => row.props.onContextMenu(10, 10), () => row.props.onLongPress()]) {
      openMenu();
      const action = capturedMenu.items.find((i: Any) => i.id === "detach");
      assert.equal(action.disabled, false);
      action.onPress();
      assert.equal(detachCalls.at(-1).ref, ctx.agentRefs.get(agentKey), "route to the child, not the pointer's parent");
      assert.equal(detachCalls.at(-1).parentKey, parent!.key);
      assert.equal(findAll(result, (el) => el.type === "DetachModal")[0]!.props.state.begin, action.onPress);
      const create = capturedMenu.items.find((i: Any) => i.id === "new-child-chat");
      assert.equal(create.disabled, false);
      create.onPress();
      assert.equal(childChatCalls.at(-1).target.parent, ctx.agentRefs.get(agentKey));
      assert.equal(childChatCalls.at(-1).target.workspace, workspace);
      assert.equal(childChatCalls.at(-1).openAgent, ctx.view.navigation.openAgent);
      assert.equal(findAll(result, (el) => el.type === "NewChildChatModal")[0]!.props.state.begin, create.onPress);
    }
    parent = null;
    findAll(PointedAgentRow(props), (el) => el.type === "Row")[0]!.props.onLongPress();
    assert.equal(capturedMenu.items.some((i: Any) => i.id === "detach"), false);
    parent = { key: '["devbox","parent"]', hostId: "devbox" };
    findAll(PointedAgentRow({ ...props, ctx: { ...ctx, agentRefs: new Map() } }), (el) => el.type === "Row")[0]!.props.onLongPress();
    assert.equal(capturedMenu.items.some((i: Any) => i.id === "detach"), false, "missing child refs cannot detach");
    assert.equal(capturedMenu.items.some((i: Any) => i.id === "new-child-chat"), false, "missing chat refs cannot create children");
    assert.deepEqual(revealed, [["proj_root", "node_root"]]);
    assert.deepEqual(marked, [[agentKey]]);
    const bucket = () => {
      const pointedRow = findAll(PointedAgentRow(props), element => element.type === "Row")[0]!;
      return findAll(pointedRow.props.children(false), element => element.type === "StatusMark")[0]?.props.bucket;
    };
    unread = true;
    assert.equal(bucket(), "attention");
    unread = false;
    assert.equal(bucket(), "done");
  });
});

describe("6. KeyedStore comparators and EMPTY_KEYED_STORE keep unchanged references stable", () => {
  test("EMPTY_KEYED_STORE never holds keys", () => {
    assert.equal(EMPTY_KEYED_STORE.get("anything"), undefined);
    const unsub = EMPTY_KEYED_STORE.subscribe(() => {});
    unsub();
  });

  test("sameGitWorktree, sameLane, sameBranchList, and sameTerminalBucket preserve map identity when equal", () => {
    const wtA: Extract<WorktreeInfo, { kind: "git" }> = {
      kind: "git",
      worktreePath: "/wt",
      mainWorktreePath: "/main",
      isMain: false,
      branch: "feat/a",
      defaultBranch: "main",
      head: "abcdef1",
      detached: false,
    };
    const m1 = new Map([["k", wtA]]);
    const m2 = new Map([["k", { ...wtA }]]);
    assert.equal(shareUnchanged(m1, m2, sameGitWorktree), m1);

    const l1 = new Map([["n", { joinAbove: true, joinBelow: false }]]);
    assert.equal(shareUnchanged(l1, new Map([["n", { joinAbove: true, joinBelow: false }]]), sameLane), l1);

    const b1 = new Map([["n", [{ label: "feat/a", worktreePath: "/wt", count: 2 }] as const]]);
    assert.equal(
      shareUnchanged(b1, new Map([["n", [{ label: "feat/a", worktreePath: "/wt", count: 2 }]]]), sameBranchList),
      b1,
    );

    const t1 = new Map([["ws", { terminals: [{ key: "t1" }], scripts: [] }]]);
    assert.equal(
      shareUnchanged(t1, new Map([["ws", { terminals: [{ key: "t1" }], scripts: [] }]]), sameTerminalBucket),
      t1,
    );
  });
});

describe("7. event-driven worktree refresh (throttle, merge, and server fresh bypass)", () => {
  const { dueWatchCwds, mergeWorktreeUpdates } = loadClient<Any>("client/worktrees.ts", [], {
    modules: {
      "../shared/project-rpc": projectRpc,
      "../shared/sidebar-perf": sidebarPerf,
    },
  });

  test("dueWatchCwds deduplicates, ignores unknown paths, and throttles per directory", () => {
    const known = new Set(["/a", "/b"]);
    const stamps = new Map<string, number>();
    assert.deepEqual(plain(dueWatchCwds(["/a", "/a", "/unknown", "/b"], known, stamps, 1000, 1500)), ["/a", "/b"]);
    assert.deepEqual(plain(dueWatchCwds(["/a", "/b"], known, stamps, 2000, 1500)), []);
    assert.deepEqual(plain(dueWatchCwds(["/a"], known, stamps, 2600, 1500)), ["/a"]);
  });

  test("mergeWorktreeUpdates preserves map identity on no-op, updates switched branches, and drops non-git", () => {
    const baseInfo: Extract<WorktreeInfo, { kind: "git" }> = {
      kind: "git",
      worktreePath: "/a",
      mainWorktreePath: "/a",
      isMain: true,
      branch: "main",
      defaultBranch: "main",
      head: "1111111",
      detached: false,
    };
    const prev = new Map([[worktreeKey("h1", "/a"), baseInfo]]);
    assert.equal(mergeWorktreeUpdates(prev, "h1", ["/a"], { "/a": { ...baseInfo } }), prev);

    const switched = mergeWorktreeUpdates(prev, "h1", ["/a"], { "/a": { ...baseInfo, branch: "feat/next" } });
    assert.notEqual(switched, prev);
    assert.equal(switched.get(worktreeKey("h1", "/a"))?.branch, "feat/next");

    const dropped = mergeWorktreeUpdates(switched, "h1", ["/a"], { "/a": { kind: "none" } });
    assert.equal(dropped.has(worktreeKey("h1", "/a")), false);
  });

  test("getWorktreeInfo({ fresh: true }) bypasses the 5-second cache right after a branch switch", async () => {
    clearWorktreeCache();
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "tree-sidebar-fresh-wt-")));
    mkdirSync(repo, { recursive: true });
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", repo, ...args], {
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
          },
          stdio: "ignore",
        });
      git("init", "-b", "main");
      git("commit", "--allow-empty", "-m", "init");

      const first = await getWorktreeInfo(repo);
      assert.equal(first.kind, "git");
      assert.equal(first.branch, "main");

      git("checkout", "-b", "feat/instant");

      // Within the 5s TTL, a routine poll still sees the cached branch.
      const cachedRes = await getWorktreeInfo(repo);
      assert.equal(cachedRes.kind, "git");
      assert.equal(cachedRes.branch, "main");

      // An event-triggered fresh lookup sees the new branch immediately.
      const freshRes = await getWorktreeInfo(repo, { fresh: true });
      assert.equal(freshRes.kind, "git");
      assert.equal(freshRes.branch, "feat/instant");
      assert.equal(statSync(repo).isDirectory(), true);
    } finally {
      clearWorktreeCache();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
