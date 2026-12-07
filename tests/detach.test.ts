import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { MutationObserver, QueryClient, type MutationObserverOptions } from "@tanstack/react-query";
import type { AgentRef } from "@getpaseo/plugin/client";
import type { DetachState } from "../client/detach";
import { createReact, findAll, loadClient } from "./helpers/client-sandbox";

const child = (hostId: string, id: string): AgentRef => ({ kind: "agent", id, hostId, key: JSON.stringify([hostId, id]) });
const remote = child("remote", "worker");
const parent = child("devbox", "parent");

function mountDetach(initial = { ref: remote as AgentRef | null, parentKey: parent.key as string | null, enabled: true }) {
  const calls: AgentRef[] = [];
  const notifications: string[] = [];
  let finish: (error?: Error) => void = () => {};
  const react = createReact();
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: 0 } } });
  let unsubscribe: (() => void) | undefined;
  let cleanup: (() => void) | undefined;
  const { useDetach, DetachModal } = loadClient<{
    useDetach(ref: AgentRef | null, parentKey: string | null, enabled: boolean): DetachState;
    DetachModal: (props: { state: DetachState; title: string; p: object }) => unknown;
  }>("client/detach.tsx", [], {
    react: { ...react.react, useLayoutEffect: (effect: () => () => void) => { cleanup?.(); cleanup = effect(); } },
    modules: {
      "@getpaseo/plugin/client": {
        usePaseo: () => ({ agents: { ref: (ref: AgentRef) => ({ detach: () => {
          calls.push(ref);
          return new Promise<void>((resolve, reject) => { finish = (error) => error ? reject(error) : resolve(); });
        } }) } }),
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "@getpaseo/plugin/client/ui": { useToast: () => ({ show: (s: string) => notifications.push(`ok:${s}`), error: (s: string) => notifications.push(`error:${s}`) }) },
      // Exercise TanStack's real async pending/error/callback behavior in the small hook runtime.
      "@tanstack/react-query": { useMutation: (options: MutationObserverOptions<void, Error, AgentRef>) => {
        const slot = react.react.useRef<MutationObserver<void, Error, AgentRef> | null>(null);
        if (!slot.current) slot.current = new MutationObserver(queryClient, options);
        const observer = slot.current;
        observer.setOptions(options);
        const [result, setResult] = react.react.useState(() => observer.getCurrentResult());
        if (!unsubscribe) unsubscribe = observer.subscribe(setResult);
        return { ...result, mutate: (ref: AgentRef) => { void observer.mutate(ref).catch(() => {}); } };
      } },
      "./archive": { ArchiveModal: "ArchiveModal" },
    },
  });
  const view = react.mount((props: typeof initial) => useDetach(props.ref, props.parentKey, props.enabled), initial);
  return {
    state: (): DetachState => view.tree(),
    update: (patch: Partial<typeof initial>) => view.update({ ...initial, ...patch }),
    unmount: () => { cleanup?.(); unsubscribe?.(); },
    calls, notifications, finish: (error?: Error) => finish(error),
    modal: () => DetachModal({ state: view.tree(), title: "worker", p: {} }),
    renders: view.renders,
  };
}

const flush = async () => { await setImmediate(); await setImmediate(); };

test("a cross-host child requires confirmation and only detaches the child once", async () => {
  const h = mountDetach();
  const oldBegin = h.state().begin;
  oldBegin();
  oldBegin();
  assert.equal(h.state().confirming, true);
  assert.deepEqual(h.calls, []);
  const modal = findAll(h.modal(), (el) => el.type === "ArchiveModal")[0]!;
  assert.equal(modal.props.warning, "detachBody");
  assert.equal(modal.props.labels.confirm, "detach");
  h.state().confirm();
  h.state().confirm();
  assert.equal(h.state().pending, true);
  h.state().cancel();
  assert.equal(h.state().confirming, true, "an in-flight detach cannot be cancelled");
  await flush();
  assert.deepEqual(h.calls, [remote], "only one host-aware child ref may be sent");
  h.finish();
  await flush();
  assert.equal(h.state().pending, false);
  assert.equal(h.state().confirming, false);
  assert.equal(h.modal(), null);
  assert.deepEqual(h.notifications, ["ok:detachDone"]);
});

test("cancellation and an old confirm cannot detach after reopening", () => {
  const h = mountDetach();
  h.state().begin();
  const stale = h.state().confirm;
  h.state().cancel();
  stale();
  h.state().begin();
  stale();
  assert.deepEqual(h.calls, []);
  assert.equal(h.state().confirming, true);
});

test("a changed parent, replacement child, or unmount invalidates retained actions", () => {
  const h = mountDetach();
  const menuClick = h.state().begin;
  menuClick();
  const confirm = h.state().confirm;
  h.update({ parentKey: child("devbox", "other").key });
  confirm();
  menuClick();
  assert.equal(h.state().confirming, false);
  h.update({ parentKey: parent.key });
  confirm();
  assert.deepEqual(h.calls, [], "restoring the parent does not restore an old confirmation");
  h.state().begin();
  h.update({ ref: child("remote", "replacement") });
  confirm();
  assert.deepEqual(h.calls, []);
  h.unmount();
  h.state().begin();
  assert.deepEqual(h.calls, []);
});

for (const initial of [
  { ref: remote, parentKey: null, enabled: true },
  { ref: null, parentKey: parent.key, enabled: true },
]) {
  test(`a missing ${initial.ref ? "parent" : "child ref"} has no detach action`, () => {
    const h = mountDetach(initial);
    assert.equal(h.state().available, false);
    h.state().begin();
    assert.equal(h.state().confirming, false);
    assert.equal(h.modal(), null);
    assert.deepEqual(h.calls, []);
  });
}

test("disabled confirmation cannot run", () => {
  const h = mountDetach();
  h.state().begin();
  const confirm = h.state().confirm;
  h.update({ enabled: false });
  assert.equal(findAll(h.modal(), (el) => el.type === "ArchiveModal")[0]?.props.confirmHidden, true);
  confirm();
  assert.deepEqual(h.calls, []);
});

test("failed detach reports an error and keeps confirmation open for retry or cancel", async () => {
  const h = mountDetach();
  h.state().begin();
  h.state().confirm();
  await flush();
  h.finish(new Error("host disconnected"));
  await flush();
  assert.deepEqual(h.notifications, ["error:host disconnected"]);
  assert.equal(h.state().confirming, true);
  assert.equal(h.state().pending, false);
  assert.equal(h.state().error, "host disconnected");
  assert.equal(findAll(h.modal(), (el) => el.type === "ArchiveModal")[0]!.props.error, "host disconnected");
  h.state().confirm();
  await flush();
  assert.deepEqual(h.calls, [remote, remote]);
  h.finish();
  await flush();
  assert.equal(h.state().confirming, false);
});

for (const error of [undefined, new Error("host disconnected")]) {
  test(`detach ${error ? "failure" : "success"} after regrouping unmounts the row does not update it`, async () => {
    const h = mountDetach();
    h.state().begin();
    h.state().confirm();
    await flush();
    h.unmount();
    const renders = h.renders();
    h.finish(error);
    await flush();
    assert.equal(h.renders(), renders);
    assert.deepEqual(h.notifications, [error ? "error:host disconnected" : "ok:detachDone"]);
  });
}
