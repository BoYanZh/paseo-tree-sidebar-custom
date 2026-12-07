import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { MutationObserver, QueryClient, type MutationObserverOptions } from "@tanstack/react-query";
import type { AgentRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { ChildChatTarget, NewChildChatState } from "../client/new-child-chat";
import { createReact, findAll, loadClient, plain } from "./helpers/client-sandbox";

const parent: AgentRef = { kind: "agent", hostId: "remote", id: "parent", key: '["remote","parent"]' };
const workspace: WorkspaceRef = { kind: "workspace", hostId: "remote", id: "work", key: '["remote","work"]' };
const target: ChildChatTarget = { parent, workspace, provider: "claude", model: "test-model" };
type Request = { config: { provider: string }; parent: { agentId: string; serverId: string }; title?: string; background: boolean; idempotencyKey: string };

function mountChild(initial = { target: target as ChildChatTarget | null, enabled: true }) {
  const requests: Array<{ workspace: WorkspaceRef; options: Request }> = [];
  const notifications: string[] = [];
  const opened: AgentRef[] = [];
  const openAgent = (ref: AgentRef) => { opened.push(ref); };
  let finish: (error?: Error) => void = () => {};
  const react = createReact();
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: 0 } } });
  let unsubscribe: (() => void) | undefined;
  let cleanup: (() => void) | undefined;
  const { useNewChildChat, NewChildChatModal } = loadClient<{
    useNewChildChat(target: ChildChatTarget | null, enabled: boolean, openAgent: (ref: AgentRef) => void): NewChildChatState;
    NewChildChatModal: (props: { state: NewChildChatState; title: string; p: object }) => unknown;
  }>("client/new-child-chat.tsx", [], {
    react: { ...react.react, useLayoutEffect: (effect: () => () => void) => { cleanup?.(); cleanup = effect(); } },
    modules: {
      "@getpaseo/plugin/client": {
        usePaseo: () => ({ workspaces: { ref: (ref: WorkspaceRef) => ({ agents: { create: (options: Request) => {
          requests.push({ workspace: ref, options });
          return new Promise<{ id: string }>((resolve, reject) => {
            finish = (error) => error ? reject(error) : resolve({ id: "child" });
          });
        } } }) } }),
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "@getpaseo/plugin/client/ui": {
        Icon: "Icon", Modal: Object.assign(function Modal() {}, { Content: "Modal.Content" }), TextInput: "TextInput",
        useToast: () => ({ show: (s: string) => notifications.push(`ok:${s}`), error: (s: string) => notifications.push(`error:${s}`) }),
      },
      "@tanstack/react-query": { useMutation: (options: MutationObserverOptions<AgentRef, Error, { target: ChildChatTarget; title: string; providerModel: string; idempotencyKey: string }>) => {
        const slot = react.react.useRef<MutationObserver<AgentRef, Error, { target: ChildChatTarget; title: string; providerModel: string; idempotencyKey: string }> | null>(null);
        if (!slot.current) slot.current = new MutationObserver(queryClient, options);
        const observer = slot.current;
        observer.setOptions(options);
        const [result, setResult] = react.react.useState(() => observer.getCurrentResult());
        if (!unsubscribe) unsubscribe = observer.subscribe(setResult);
        return { ...result, mutate: (request: { target: ChildChatTarget; title: string; providerModel: string; idempotencyKey: string }) => { void observer.mutate(request).catch(() => {}); } };
      } },
      "./rename": { MAX_NAME_LENGTH: 80 },
    },
  });
  const view = react.mount((props: typeof initial) => useNewChildChat(props.target, props.enabled, openAgent), initial);
  return {
    state: (): NewChildChatState => view.tree(),
    update: (patch: Partial<typeof initial>) => view.update({ ...initial, ...patch }),
    unmount: () => { cleanup?.(); unsubscribe?.(); },
    requests, notifications, opened, finish: (error?: Error) => finish(error),
    modal: () => NewChildChatModal({ state: view.tree(), title: "Parent", p: { foreground: "fg", muted: "muted", background: "bg", guide: "guide", danger: "red" } }),
    renders: view.renders,
  };
}

const flush = async () => { await setImmediate(); await setImmediate(); };

test("creates one idle child on the parent's remote workspace, then opens it", async () => {
  const h = mountChild();
  h.state().begin();
  h.state().setDraft("  Worker  ");
  assert.equal(h.state().providerModel, "claude/test-model");
  assert.equal(h.state().canCreate, true);
  assert.equal(h.requests.length, 0);
  const modal = h.modal();
  assert.equal(findAll(modal, (el) => el.type === "TextInput").length, 2);
  assert.equal((modal as { props: { open: boolean } }).props.open, true);
  h.state().create();
  h.state().create();
  assert.equal(h.state().pending, true);
  h.state().cancel();
  assert.equal(h.state().editing, true, "creation cannot be cancelled in flight");
  await flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0]?.workspace, workspace);
  assert.deepEqual(plain({ ...h.requests[0]!.options, idempotencyKey: undefined }), {
    config: { provider: "claude/test-model" }, parent: { agentId: "parent", serverId: "remote" },
    title: "Worker", background: false,
  });
  assert.match(h.requests[0]!.options.idempotencyKey, /^sidebar-child-/);
  h.finish();
  await flush();
  assert.equal(h.state().editing, false);
  assert.equal(h.state().pending, false);
  assert.deepEqual(h.notifications, ["ok:newChildChatDone"]);
  assert.deepEqual(plain(h.opened), [{ kind: "agent", hostId: "remote", id: "child", key: '["remote","child"]' }]);
});

test("no model from the parent requires an explicit provider/model; blank title is allowed", async () => {
  const h = mountChild({ target: { ...target, model: null }, enabled: true });
  h.state().begin();
  assert.equal(h.state().canCreate, false);
  h.state().create();
  assert.equal(h.requests.length, 0);
  h.state().setProviderModel("codex/model-x");
  h.state().create();
  await flush();
  assert.equal(h.requests[0]?.options.config.provider, "codex/model-x");
  assert.equal("title" in h.requests[0]!.options, false);
  h.finish();
  await flush();
});

test("cancel, changed target, and unmount invalidate retained menu actions", () => {
  const h = mountChild();
  const begin = h.state().begin;
  begin();
  const stale = h.state().create;
  h.state().cancel();
  stale();
  begin();
  stale();
  assert.equal(h.requests.length, 0);
  h.update({ target: { ...target, parent: { ...parent, id: "other", key: '["remote","other"]' } } });
  assert.equal(h.state().editing, false);
  stale();
  begin();
  h.update({ target });
  stale();
  h.unmount();
  h.state().begin();
  assert.equal(h.requests.length, 0);
});

for (const item of [
  { target: null, enabled: true },
  { target: { ...target, workspace: { ...workspace, hostId: "other" } }, enabled: true },
  { target, enabled: false },
]) {
  test(`unavailable or disabled target cannot create (${item.target?.workspace.hostId ?? "none"}, ${item.enabled})`, () => {
    const h = mountChild(item);
    h.state().begin();
    assert.equal(h.state().editing, false);
    assert.equal(h.requests.length, 0);
  });
}

test("failure stays open, reuses idempotency key on retry and accepts a new model", async () => {
  const h = mountChild();
  h.state().begin();
  h.state().create();
  await flush();
  h.finish(new Error("host disconnected"));
  await flush();
  assert.equal(h.state().editing, true);
  assert.equal(h.state().error, "host disconnected");
  assert.deepEqual(h.notifications, ["error:host disconnected"]);
  h.state().create();
  await flush();
  assert.equal(h.requests[0]!.options.idempotencyKey, h.requests[1]!.options.idempotencyKey);
  h.finish(new Error("still disconnected"));
  await flush();
  h.state().setProviderModel("claude/other-model");
  h.state().create();
  await flush();
  assert.notEqual(h.requests[1]!.options.idempotencyKey, h.requests[2]!.options.idempotencyKey);
  assert.equal(h.requests[2]!.options.config.provider, "claude/other-model");
  h.finish();
  await flush();
  assert.equal(h.state().editing, false);
});

test("a replacement parent during creation must not receive the new child's focus", async () => {
  const h = mountChild();
  h.state().begin();
  h.state().create();
  await flush();
  h.update({ target: { ...target, parent: { ...parent, id: "replacement", key: '["remote","replacement"]' } } });
  assert.equal(h.state().editing, false);
  h.state().begin();
  assert.equal(h.state().editing, false, "a second request cannot begin while the original is pending");
  h.finish();
  await flush();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.notifications, ["ok:newChildChatDone"]);
  h.state().begin();
  assert.equal(h.state().editing, true);
  h.state().cancel();
});

for (const invalid of ["", "claude/", "/model", "claude", "claude/model with spaces"]) {
  test(`invalid provider/model ${JSON.stringify(invalid)} cannot submit`, () => {
    const h = mountChild();
    h.state().begin();
    h.state().setProviderModel(invalid);
    assert.equal(h.state().canCreate, false);
    h.state().create();
    assert.equal(h.requests.length, 0);
    assert.equal(findAll(h.modal(), (el) => el.type === "Pressable" && el.props.accessibilityLabel === "create")[0]?.props.disabled, true);
    h.state().cancel();
  });
}

test("disabling a row while its dialog is open blocks retained submit callbacks", () => {
  const h = mountChild();
  h.state().begin();
  const create = h.state().create;
  h.update({ enabled: false });
  create();
  assert.equal(h.requests.length, 0);
  assert.equal(h.state().canCreate, false);
  assert.equal(findAll(h.modal(), (el) => el.type === "TextInput")[0]?.props.editable, false);
  h.state().cancel();
  assert.equal(h.state().editing, false);
});

for (const error of [undefined, new Error("host disconnected")]) {
  test(`creation ${error ? "failure" : "success"} after row unmount only shows a toast`, async () => {
    const h = mountChild();
    h.state().begin();
    h.state().create();
    await flush();
    h.unmount();
    const renders = h.renders();
    h.finish(error);
    await flush();
    assert.equal(h.renders(), renders);
    assert.deepEqual(h.opened, []);
    assert.deepEqual(h.notifications, [error ? "error:host disconnected" : "ok:newChildChatDone"]);
  });
}
