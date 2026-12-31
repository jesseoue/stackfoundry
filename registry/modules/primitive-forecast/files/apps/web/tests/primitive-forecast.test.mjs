import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { checkForecast, startApprovedForecast } from "../src/lib/primitive-forecast.ts";

function fixture(t) {
  const workspaceId = "ws_" + "a".repeat(32);
  const projectId = "prj_" + "b".repeat(32);
  const versionId = "ver_" + "c".repeat(32);
  const id = "run_" + "d".repeat(32);
  const history = [42, 38, 51, 47, 40, 55, 49, 44, 53, 46, 50, 41];
  const row = {
    id: "00000000-0000-4000-8000-000000000001",
    ownerId: "north",
    name: "forecast",
    maxAttempts: 1,
    status: "approved",
    payload: { workspaceId, projectId, versionId, maxCreditMicroUsd: 36000, history },
  };
  const run = { id, job: "forecast", versionId, lineage: null, status: "running" };
  const calls = [];
  const api = {
    projectId, versionId, lost: false, reject: false, afterRead: () => {}, beforeClaim: () => {},
    quote: { reservedSeconds: 360, maxCreditMicroUsd: 36000, costMicroUsd: 36000 },
    usage: { availableSeconds: 360, remainingProjectSeconds: 360 },
  };
  const store = (owner = "north") => ({
    ownerId: owner,
    jobId: row.id,
    async read() { return structuredClone(row); },
    async claim(approved) {
      api.beforeClaim();
      if (owner !== row.ownerId || row.status !== "approved" || !isDeepStrictEqual(approved, row)) return false;
      row.status = "sending";
      return true;
    },
    async record(key, decision) {
      if (owner !== row.ownerId || row.id !== key || row.status !== "sending") return false;
      if (decision.runId) row.payload.externalId = decision.runId;
      row.status = decision.status;
      return true;
    },
  });

  process.env.PRIMITIVE_READ_KEY = "sample-read";
  process.env.PRIMITIVE_RUN_KEY = "sample-start";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { method, headers, body } = options;
    const path = url.replace("https://primitivesystems.dev/v1/", "");
    calls.push({ method, path, key: headers.authorization, body, request: headers["idempotency-key"] });
    if (path === "me") {
      const scopes = headers.authorization === "Bearer sample-read" ? ["read"] : ["run", "read"];
      return Response.json({ workspaceId, projectId: api.projectId, environment: "development", backend: "aws", scopes });
    }
    if (path === "estimates") return Response.json(api.quote);
    if (path === "usage") return Response.json(api.usage);
    if (path === "jobs") return Response.json({ items: [{
      name: "forecast", activeVersionId: api.versionId,
      versions: [{ name: "forecast", active: true, id: api.versionId, timeoutSeconds: 120, maxAttempts: 2 }],
    }] });
    if (path === "jobs/forecast/runs") {
      if (api.reject) return Response.json({
        error: { message: "Insufficient balance", code: "INSUFFICIENT_CREDIT", outcome: "rejected" },
      }, { status: 402 });
      if (api.lost) throw new Error("lost provider reply");
      return Response.json(run, { status: 202 });
    }
    if (path === "runs/" + id) {
      api.afterRead();
      return Response.json(run);
    }
    throw new Error("unexpected call");
  });
  return { store, row, run, api, calls };
}

test("one submission, then reopen the owner's saved run with only the read key", async t => {
  const { store, row, run, calls } = fixture(t);
  assert.deepEqual(await checkForecast(store()), { status: "approved" });
  assert.equal(await startApprovedForecast(store("south")), "check");
  assert.equal(calls.length, 0);
  const starts = await Promise.all([startApprovedForecast(store()), startApprovedForecast(store())]);
  assert.deepEqual(starts.sort(), ["accepted", "check"]);
  const sends = calls.filter(c => c.path === "jobs/forecast/runs");
  assert.equal(sends.length, 1);
  assert.equal(sends[0].request, "forecast:" + row.id);
  assert.deepEqual(JSON.parse(sends[0].body), {
    input: { history: row.payload.history, horizon: 4, trials: 5000, seed: 7 },
  });
  calls.length = 0;
  assert.deepEqual(await checkForecast(store("south")), { status: "unavailable" });
  assert.equal(calls.length, 0);
  assert.deepEqual(await checkForecast(store()), { status: "pending" });
  run.status = "succeeded";
  run.output = { horizon: 4, trials: 5000, p90: 199, extra: "omitted" };
  assert.deepEqual(await checkForecast(store()), { status: "completed", p90: 199 });
  run.versionId = "other";
  assert.deepEqual(await checkForecast(store()), { status: "check-runs" });
  assert.equal(calls.length, 6);
  assert.ok(calls.every(c => c.key === "Bearer sample-read" && c.method === "GET" && !c.body));
});

test("a lost receipt requires reconciliation, never a second send", async t => {
  const { store, api, calls } = fixture(t);
  api.lost = true;
  assert.equal(await startApprovedForecast(store()), "check");
  assert.equal(await startApprovedForecast(store()), "check");
  assert.deepEqual(await checkForecast(store()), { status: "check-runs" });
  assert.deepEqual(calls.map(c => c.path), ["me", "jobs", "estimates", "usage", "jobs/forecast/runs"]);
});

test("wrong project, changed version and an excessive hold stop before claiming", async t => {
  const { store, row, api, calls } = fixture(t);
  api.projectId = "another-project";
  assert.equal(await startApprovedForecast(store()), "blocked");
  api.projectId = row.payload.projectId;
  api.versionId = "a-new-version";
  assert.equal(await startApprovedForecast(store()), "blocked");
  api.versionId = row.payload.versionId;
  row.payload.maxCreditMicroUsd = 1;
  assert.equal(await startApprovedForecast(store()), "blocked");
  assert.equal(row.status, "approved");
  assert.ok(!calls.some(c => c.path === "jobs/forecast/runs"));
});

test("both credit amounts and both time budgets must fit before a claim", async t => {
  const { store, row, api, calls } = fixture(t);
  for (const [object, key, value] of [
    [api.quote, "costMicroUsd", 36001], [api.quote, "maxCreditMicroUsd", 36001],
    [api.quote, "costMicroUsd", undefined], [api.quote, "maxCreditMicroUsd", undefined],
    [api.usage, "availableSeconds", 359], [api.usage, "remainingProjectSeconds", 359],
    [api.usage, "availableSeconds", undefined], [api.usage, "remainingProjectSeconds", undefined],
  ]) {
    const saved = object[key];
    object[key] = value;
    assert.equal(await startApprovedForecast(store()), "blocked");
    assert.equal(row.status, "approved");
    object[key] = saved;
  }
  assert.ok(!calls.some(c => c.path === "jobs/forecast/runs"));
  assert.equal(await startApprovedForecast(store()), "accepted");
});

test("a changed approval stops before sending", async t => {
  const { store, row, api, calls } = fixture(t);
  api.beforeClaim = () => { row.payload.history[0] += 1; };
  assert.equal(await startApprovedForecast(store()), "check");
  assert.equal(row.status, "approved");
  assert.ok(!calls.some(c => c.path === "jobs/forecast/runs"));
});

test("record an explicit rejection without another submission", async t => {
  const { store, row, api, calls } = fixture(t);
  api.reject = true;
  assert.equal(await startApprovedForecast(store()), "rejected");
  assert.equal(row.status, "rejected");
  assert.equal(await startApprovedForecast(store()), "check");
  assert.deepEqual(await checkForecast(store()), { status: "rejected" });
  assert.equal(calls.filter(c => c.path === "jobs/forecast/runs").length, 1);
});

test("withhold the result if access or the receipt changes during the read", async t => {
  const { store, row, api, run } = fixture(t);
  assert.equal(await startApprovedForecast(store()), "accepted");
  run.status = "succeeded";
  run.output = { horizon: 4, trials: 5000, p90: 199 };
  api.afterRead = () => { row.ownerId = "south"; };
  assert.deepEqual(await checkForecast(store()), { status: "unavailable" });
  row.ownerId = "north";
  api.afterRead = () => { row.payload.externalId = "run_" + "e".repeat(32); };
  assert.deepEqual(await checkForecast(store()), { status: "unavailable" });
});
