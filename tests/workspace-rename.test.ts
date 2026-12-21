import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceRef } from "@getpaseo/plugin/client";
import type { RenameState } from "../client/rename.tsx";
import { sidebarText } from "../client/sidebar-strings.ts";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox.ts";

const workspace = (hostId: string): WorkspaceRef => ({
  kind: "workspace", hostId, id: "workspace-1", key: JSON.stringify([hostId, "workspace-1"]),
});
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness(ref: WorkspaceRef | null, current: string | null = "Original workspace") {
  const runtime = createReact();
  const calls: Array<{ ref: WorkspaceRef; title: string | null }> = [];
  const errors: string[] = [];
  let failure: Error | null = null;
  const module = loadClient("client/rename.tsx", ["RenameModalInner"], {
    react: runtime.react,
    modules: {
      "@getpaseo/plugin/client": {
        usePaseo: () => ({ workspaces: { ref: (target: WorkspaceRef) => ({
          setTitle: async (title: string | null) => {
            calls.push({ ref: target, title });
            if (failure) throw failure;
          },
        }) } }),
        useRpc: () => { throw new Error("Workspace-only rename must not use the agent RPC"); },
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "@getpaseo/plugin/client/ui": {
        Modal: { Content: "Modal.Content" }, Icon: "Icon", TextInput: "TextInput",
        useToast: () => ({ error: (message: string) => errors.push(message) }),
      },
    },
  });
  const mounted = runtime.mount(() => module.useWorkspaceRename(ref, current), {});
  const state = (): RenameState => mounted.tree();
  return { state, calls, errors, module, failWith: (error: Error | null) => { failure = error; } };
}

for (const hostId of ["local-host", "remote-host"]) {
  test(`workspace rename targets the owning ${hostId} and never renames a chat`, async () => {
    const ref = workspace(hostId);
    const { state, calls } = harness(ref);
    assert.equal(state().available, true);
    state().begin();
    assert.equal(state().draft, "Original workspace");
    assert.equal(state().editing, true);
    state().setDraft("  New workspace  ");
    state().save();
    assert.equal(state().pending, true);
    state().save(); // A pending save cannot issue a second update.
    await settle();
    assert.deepEqual(calls, [{ ref, title: "New workspace" }]);
    assert.equal(state().pending, false);
    assert.equal(state().editing, false);
  });
}

test("clearing a workspace name resets its title instead of writing an empty string", async () => {
  const { state, calls } = harness(workspace("local-host"));
  state().begin();
  state().setDraft("  ");
  state().save();
  await settle();
  assert.equal(calls[0]?.title, null);
  assert.equal(state().editing, false);
});

test("cancel and unchanged names do not write, and reopening restores the saved name", () => {
  const { state, calls } = harness(workspace("local-host"));
  state().begin();
  state().setDraft("Discard this");
  state().cancel();
  assert.equal(state().editing, false);
  state().begin();
  assert.equal(state().draft, "Original workspace");
  state().setDraft(" Original workspace ");
  state().save();
  assert.equal(state().editing, false);
  assert.equal(calls.length, 0);
});

test("failed workspace updates keep the draft open for retry and surface the error", async () => {
  const { state, calls, errors, failWith } = harness(workspace("remote-host"));
  failWith(new Error("Host is offline"));
  state().begin();
  state().setDraft("Keep my draft");
  state().save();
  await settle();
  assert.deepEqual(errors, ["Host is offline"]);
  assert.equal(state().editing, true);
  assert.equal(state().pending, false);
  assert.equal(state().draft, "Keep my draft");
  failWith(null);
  state().save();
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(state().editing, false);
});

test("a missing workspace has no rename action", () => {
  const { state, calls } = harness(null);
  assert.equal(state().available, false);
  state().begin();
  state().setDraft("No target");
  state().save();
  assert.equal(state().editing, false);
  assert.equal(calls.length, 0);
});

test("workspace rename dialog identifies the target and uses branch/folder fallback on every host", () => {
  const { state, module } = harness(workspace("remote-host"));
  state().begin();
  for (const [branch, directory, expected] of [
    ["feature/names", "/repo", { kind: "branch", name: "feature/names" }],
    [null, "C:\\projects\\my-repo", { kind: "folder", name: "my-repo" }],
  ] as const) {
    const fallback = module.renameFallback(branch, directory);
    assert.deepEqual(plain(fallback), expected);
    const title = sidebarText.resources.en.renameWorkspace;
    const outer = module.RenameModal({ state: state(), title, fallback, p: {} });
    const modal = module.RenameModalInner(outer.props);
    assert.equal(modal.props.title, title);
    const input = findAll(modal, (el) => typeName(el) === "TextInput")[0]!;
    assert.equal(input.props.placeholder, expected.name);
    assert.equal(input.props.maxLength, module.MAX_NAME_LENGTH);
    assert.equal(findAll(modal, (el) => el.props.accessibilityLabel === "aiRetitle").length, 0,
      "workspace-only rename must not offer the combined AI retitle action");
  }
  assert.equal(sidebarText.resources["zh-CN"].renameWorkspace, "重命名工作区");
  assert.notEqual(sidebarText.resources.en.renameWorkspace, sidebarText.resources.en.renameChat);
});

function projectHarness(ref: { kind: "project"; hostId: string; id: string; key: string } | null, ownHost: string | null, current: string | null = "my-repo") {
  const runtime = createReact();
  const calls: Array<{ projectId: string; hostId: string; customName: string | null }> = [];
  const errors: string[] = [];
  let failure: unknown = null;
  const module = loadClient("client/rename.tsx", [], {
    react: runtime.react,
    modules: {
      "@getpaseo/plugin/client": {
        usePaseo: () => { throw new Error("Project rename uses the project.rename RPC"); },
        useRpc: () => async (input: { projectId: string; hostId: string; customName: string | null }) => {
          calls.push(input);
          if (failure) throw failure;
          return { ok: true, customName: input.customName };
        },
        useTranslation: () => ({ t: (key: string) => key }),
      },
      "./own-host": { useOwnHost: () => ownHost },
      "@getpaseo/plugin/client/ui": {
        Modal: { Content: "Modal.Content" }, Icon: "Icon", TextInput: "TextInput",
        useToast: () => ({ error: (message: string) => errors.push(message) }),
      },
    },
  });
  const mounted = runtime.mount(() => module.useProjectRename(ref, current), {});
  const state = (): RenameState => mounted.tree();
  return { state, calls, errors, failWith: (error: unknown) => { failure = error; } };
}

test("project rename works on this host, trims names, clears to null, and falls back to renameProjectFailed", async () => {
  const ref = { kind: "project" as const, hostId: "local-host", id: "proj-1", key: '["local-host","proj-1"]' };
  const { state, calls, errors, failWith } = projectHarness(ref, "local-host", "my-repo");
  assert.equal(state().available, true);
  state().begin();
  state().setDraft("  Renamed App  ");
  state().save();
  await settle();
  assert.deepEqual(plain(calls), [{ projectId: "proj-1", hostId: "local-host", customName: "Renamed App" }]);
  assert.equal(state().editing, false);

  state().begin();
  state().setDraft("   ");
  state().save();
  await settle();
  assert.deepEqual(plain(calls[1]), { projectId: "proj-1", hostId: "local-host", customName: null });

  failWith("non-error");
  state().begin();
  state().setDraft("Will Fail");
  state().save();
  await settle();
  assert.deepEqual(errors, ["renameProjectFailed"]);
  assert.equal(state().editing, true);

  const remote = projectHarness({ ...ref, hostId: "other-host" }, "local-host", "my-repo");
  assert.equal(remote.state().available, false);
  remote.state().begin();
  remote.state().setDraft("Nope");
  remote.state().save();
  assert.equal(remote.calls.length, 0);
  assert.equal(remote.state().editing, false);
  assert.equal(sidebarText.resources["zh-CN"].renameProject, "重命名项目");
});
