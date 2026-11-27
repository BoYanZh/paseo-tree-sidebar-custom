import assert from "node:assert/strict";
import test from "node:test";
import {
  carrierAgent,
  createTitleFollower,
  followName,
  GENERATED_AT_META_KEY,
  type FollowAgent,
  type FollowWorkspace,
} from "../server/title-follow.ts";

const agent = (id: string, workspaceId: string, createdAt: string, extra: Partial<FollowAgent> = {}): FollowAgent => ({
  id,
  workspaceId,
  createdAt,
  title: `title ${id}`,
  ...extra,
});

test("carrierAgent picks the earliest live root agent of the workspace", () => {
  const agents = [
    agent("late", "w1", "2026-11-02T00:00:00Z"),
    agent("early", "w1", "2026-11-01T00:00:00Z"),
    agent("child", "w1", "2026-10-01T00:00:00Z", { labels: { "paseo.parent-agent-id": "early" } }),
    agent("gone", "w1", "2026-09-01T00:00:00Z", { archivedAt: "2026-11-01T00:00:00Z" }),
    agent("helper", "w1", "2026-09-01T00:00:00Z", { background: true }),
    agent("other", "w2", "2026-01-01T00:00:00Z"),
  ];
  assert.equal(carrierAgent(agents, "w1")?.id, "early");
  assert.equal(carrierAgent(agents, "w3"), null);
});

test("carrierAgent counts an agent whose parent is gone as a root", () => {
  const agents = [
    agent("orphan", "w1", "2026-10-01T00:00:00Z", { labels: { "paseo.parent-agent-id": "archived-parent" } }),
    agent("root", "w1", "2026-11-01T00:00:00Z"),
  ];
  assert.equal(carrierAgent(agents, "w1")?.id, "orphan");
});

test("followName skips a matching or empty title and caps the length", () => {
  const a = agent("a", "w1", "2026-11-01T00:00:00Z", { title: "Same" });
  assert.equal(followName({ id: "w1", title: " Same " }, a), null);
  assert.equal(followName({ id: "w1", title: "  " }, a), null);
  assert.equal(followName({ id: "w1", title: "New" }, null), null);
  assert.equal(followName({ id: "w1", title: "New" }, a), "New");
  assert.equal(followName({ id: "w1", title: "x".repeat(100) }, a)?.length, 80);
});

function fakePaseo(initial: FollowWorkspace[], agents: FollowAgent[]) {
  let handlers: { snapshot(s: unknown): void; update(m: unknown): void } | null = null;
  const paseo = {
    workspaces: {
      list: async () => ({
        entries: initial,
        subscription: { subscribe: (h: typeof handlers) => (handlers = h), release: () => (handlers = null) },
      }),
    },
    agents: { list: async () => ({ entries: agents.map((a) => ({ agent: a })) }) },
  };
  return {
    paseo: paseo as never,
    upsert: (workspace: FollowWorkspace) => handlers!.update({ type: "workspace_update", payload: { kind: "upsert", workspace } }),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the follower renames the carrier when a new AI title is stamped, and only then", async () => {
  const renames: Array<[string, string]> = [];
  const follower = createTitleFollower(async (id, name) => {
    renames.push([id, name]);
  });
  const old = { [GENERATED_AT_META_KEY]: "2020-01-01T00:00:00Z" };
  const fake = fakePaseo(
    [{ id: "w1", title: "Old title", metadata: old }],
    [agent("a1", "w1", "2026-11-01T00:00:00Z", { title: "first message" })],
  );
  await follower.start(fake.paseo);
  await settle();
  // An old stamp at start is left alone.
  assert.deepEqual(renames, []);
  // A manual workspace rename carries no new stamp.
  fake.upsert({ id: "w1", title: "Manual", metadata: old });
  await settle();
  assert.deepEqual(renames, []);
  fake.upsert({ id: "w1", title: "AI title", metadata: { [GENERATED_AT_META_KEY]: new Date().toISOString() } });
  await settle();
  await settle();
  assert.deepEqual(renames, [["a1", "AI title"]]);
  follower.dispose();
});

test("a stamp written just before the follower started still counts", async () => {
  const renames: string[] = [];
  const follower = createTitleFollower(async (_id, name) => {
    renames.push(name);
  });
  const fake = fakePaseo(
    [{ id: "w1", title: "Fresh", metadata: { [GENERATED_AT_META_KEY]: new Date().toISOString() } }],
    [agent("a1", "w1", "2026-11-01T00:00:00Z")],
  );
  await follower.start(fake.paseo);
  await settle();
  await settle();
  assert.deepEqual(renames, ["Fresh"]);
  follower.dispose();
});

test("a workspace first seen in an update counts only a fresh stamp", async () => {
  const renames: string[] = [];
  const follower = createTitleFollower(async (_id, name) => {
    renames.push(name);
  });
  const fake = fakePaseo([], [agent("a1", "w9", "2026-11-01T00:00:00Z"), agent("a2", "w8", "2026-11-01T00:00:00Z")]);
  await follower.start(fake.paseo);
  // Past the first page: an old stamp is history, not news.
  fake.upsert({ id: "w9", title: "Old AI", metadata: { [GENERATED_AT_META_KEY]: "2020-01-01T00:00:00Z" } });
  // A brand-new workspace titled right away.
  fake.upsert({ id: "w8", title: "New AI", metadata: { [GENERATED_AT_META_KEY]: new Date().toISOString() } });
  await settle();
  await settle();
  assert.deepEqual(renames, ["New AI"]);
  follower.dispose();
});

test("the follower pages through every live agent", async () => {
  const renames: Array<[string, string]> = [];
  const follower = createTitleFollower(async (id, name) => {
    renames.push([id, name]);
  });
  const pages = [
    { entries: [{ agent: agent("x", "w0", "2026-01-01T00:00:00Z") }], pageInfo: { hasMore: true, nextCursor: "c1", prevCursor: null } },
    { entries: [{ agent: agent("target", "w1", "2026-01-01T00:00:00Z") }], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } },
  ];
  const cursors: unknown[] = [];
  let handlers: { update(m: unknown): void } | null = null;
  const paseo = {
    workspaces: {
      list: async () => ({ entries: [{ id: "w1", title: "t", metadata: {} }], subscription: { subscribe: (h: typeof handlers) => (handlers = h), release() {} } }),
    },
    agents: {
      list: async (options: { page: { cursor?: string } }) => {
        cursors.push(options.page.cursor);
        return pages[cursors.length - 1];
      },
    },
  };
  await follower.start(paseo as never);
  handlers!.update({ type: "workspace_update", payload: { kind: "upsert", workspace: { id: "w1", title: "AI", metadata: { [GENERATED_AT_META_KEY]: new Date().toISOString() } } } });
  for (let i = 0; i < 4; i++) await settle();
  assert.deepEqual(cursors, [undefined, "c1"]);
  assert.deepEqual(renames, [["target", "AI"]]);
  follower.dispose();
});
