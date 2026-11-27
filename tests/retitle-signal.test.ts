import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRetitleMetadataPatch,
  requestAndConfirmAiRetitle,
  requestWorkspaceAiRetitle,
  retitleRequestTaken,
  RETITLE_REQUEST_META_KEY,
  waitForRetitleAck,
} from "../shared/retitle-signal.ts";

test("buildRetitleMetadataPatch builds zero-dependency retitle signal", () => {
  assert.deepEqual(buildRetitleMetadataPatch("ag_123", 1764160000), {
    [RETITLE_REQUEST_META_KEY]: { at: 1764160000, agentId: "ag_123" },
  });
  assert.deepEqual(buildRetitleMetadataPatch(null, 1764160000), {
    [RETITLE_REQUEST_META_KEY]: { at: 1764160000 },
  });
});

test("requestWorkspaceAiRetitle calls setMetadata and fails cleanly on older hosts", async () => {
  let received: Record<string, unknown> | null = null;
  await requestWorkspaceAiRetitle(
    {
      setMetadata: async (patch) => {
        received = patch;
      },
    },
    "ag_9",
  );
  assert.ok(received);
  const payload = (received as Record<string, { at: number; agentId?: string }>)[
    RETITLE_REQUEST_META_KEY
  ];
  assert.equal(typeof payload.at, "number");
  assert.equal(payload.agentId, "ag_9");

  await assert.rejects(
    () => requestWorkspaceAiRetitle({}),
    /does not support workspace metadata/,
  );
});

test("retitleRequestTaken tells a cleared or replaced request from a pending one", () => {
  assert.equal(retitleRequestTaken(null, 5), true);
  assert.equal(retitleRequestTaken({}, 5), true);
  assert.equal(retitleRequestTaken({ [RETITLE_REQUEST_META_KEY]: null }, 5), true);
  assert.equal(retitleRequestTaken({ [RETITLE_REQUEST_META_KEY]: { at: 6 } }, 5), true);
  assert.equal(retitleRequestTaken({ [RETITLE_REQUEST_META_KEY]: { at: 5, agentId: "a" } }, 5), false);
});

const noSleep = async () => {};

test("requestAndConfirmAiRetitle reports taken once a listener clears the key", async () => {
  let metadata: Record<string, unknown> = {};
  let reads = 0;
  const outcome = await requestAndConfirmAiRetitle(
    {
      setMetadata: async (patch) => {
        metadata = { ...metadata, ...patch };
      },
      refresh: async () => {
        reads += 1;
        if (reads === 2) metadata = { [RETITLE_REQUEST_META_KEY]: null };
        return { metadata };
      },
    },
    "ag_1",
    42,
    { timeoutMs: 5_000, pollMs: 500, sleep: noSleep },
  );
  assert.equal(outcome, "taken");
  assert.equal(reads, 2);
});

test("requestAndConfirmAiRetitle reports unanswered when nobody clears the key", async () => {
  let metadata: Record<string, unknown> = {};
  let reads = 0;
  const outcome = await requestAndConfirmAiRetitle(
    {
      setMetadata: async (patch) => {
        metadata = { ...metadata, ...patch };
      },
      refresh: async () => {
        reads += 1;
        return { metadata };
      },
    },
    null,
    7,
    { timeoutMs: 2_000, pollMs: 500, sleep: noSleep },
  );
  assert.equal(outcome, "unanswered");
  assert.equal(reads, 4);
});

test("waitForRetitleAck does not cry wolf when the host cannot be read back", async () => {
  assert.equal(await waitForRetitleAck({}, 1, { sleep: noSleep }), true);
  assert.equal(await waitForRetitleAck({ refresh: async () => null }, 1, { sleep: noSleep }), true);
  let calls = 0;
  const flaky = {
    refresh: async () => {
      calls += 1;
      if (calls === 1) throw new Error("transient");
      return { metadata: {} };
    },
  };
  assert.equal(await waitForRetitleAck(flaky, 1, { timeoutMs: 2_000, pollMs: 500, sleep: noSleep }), true);
});
