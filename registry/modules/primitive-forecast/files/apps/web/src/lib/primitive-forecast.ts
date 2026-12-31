import "server-only";
import { Jobs, JobsError, type Receipt } from "@primitivesystemsdev/sdk";
import type { BackgroundJobInput } from "./background-jobs";

// One immutable, owner-approved revision of a background_jobs row.
export type ForecastJob = BackgroundJobInput & {
  id: string;
  ownerId: string; // from the app’s ownership relation
  name: "forecast";
  maxAttempts: 1;
  status: "approved" | "sending" | "accepted" | "rejected" | "mismatch";
  payload: {
    history: number[];
    workspaceId: string;
    projectId: string;
    versionId: string;
    maxCreditMicroUsd: number;
    externalId?: string;
  };
};

// Bind to the signed-in owner and one request. Recheck access in each transaction.
export type ForecastStore = {
  readonly ownerId: string;
  readonly jobId: string;
  read: () => Promise<ForecastJob | null>;
  // Compare against the exact approved snapshot. Only one transaction can claim it.
  claim: (approved: ForecastJob) => Promise<boolean>;
  record: (id: string, decision:
    | { status: "rejected" }
    | { status: "accepted" | "mismatch"; runId: string }
  ) => Promise<boolean>;
};

type Reader = Pick<ForecastStore, "ownerId" | "jobId" | "read">;

async function ownedJob(store: Reader) {
  const job = await store.read();
  if (store.ownerId && job?.ownerId === store.ownerId && job.id === store.jobId && job.name === "forecast") {
    return job;
  }
}

async function connect(job: ForecastJob, start: boolean) {
  const apiKey = start ? process.env.PRIMITIVE_RUN_KEY : process.env.PRIMITIVE_READ_KEY;
  if (!apiKey || !/^ws_[a-f0-9]{32}$/.test(job.payload.workspaceId) ||
      !/^prj_[a-f0-9]{32}$/.test(job.payload.projectId) ||
      !/^ver_[a-f0-9]{32}$/.test(job.payload.versionId)) return;
  const sdk = new Jobs({ apiKey, baseUrl: "https://primitivesystems.dev", retries: 0, timeoutMs: 2_000 });
  const me = await sdk.me();
  if (
    me.environment === "development" && me.backend === "aws" &&
    me.workspaceId === job.payload.workspaceId &&
    me.projectId === job.payload.projectId &&
    Array.isArray(me.scopes) && me.scopes.includes("read") &&
    (start ? me.scopes.length === 2 && me.scopes.includes("run") : me.scopes.length === 1)
  ) return sdk;
}

// Call only from an explicit approval action. Never poll or retry this function.
export async function startApprovedForecast(store: ForecastStore) {
  try {
    const job = await ownedJob(store);
    if (!job || job.status !== "approved" || job.payload.externalId != null) return "check";
    const { history, maxCreditMicroUsd, versionId } = job.payload;
    if (
      job.maxAttempts !== 1 ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.id) ||
      (job.runAfter && !(job.runAfter.getTime() <= Date.now())) ||
      !Number.isSafeInteger(maxCreditMicroUsd) || maxCreditMicroUsd <= 0 ||
      !Array.isArray(history) || history.length < 4 || history.length > 520 ||
      ![...history].every(n => Number.isInteger(n) && n >= 0 && n <= 1_000_000)
    ) return "blocked";
    const input = { history: [...history], horizon: 4, trials: 5000, seed: 7 };
    const sdk = await connect(job, true);
    if (!sdk) return "blocked";
    const target = (await sdk.jobs.list()).items.find(item => item.name === "forecast");
    const active = target?.versions.find(v => v.active === true && v.id === versionId);
    if (target?.activeVersionId !== versionId || active?.name !== "forecast" ||
      active.timeoutSeconds !== 120 || active.maxAttempts !== 2) return "blocked";

    const quote = await sdk.estimate({ timeoutSeconds: 120, maxAttempts: 2 });
    if (quote.reservedSeconds !== 360 || ![quote.costMicroUsd, quote.maxCreditMicroUsd].every(
      n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= maxCreditMicroUsd
    )) return "blocked";
    const usage = await sdk.usage();
    if (![usage.availableSeconds, usage.remainingProjectSeconds].every(
      n => Number.isSafeInteger(n) && n >= quote.reservedSeconds
    )) return "blocked";

    if (await store.claim(job) !== true) return "check";
    let run: Receipt;
    try {
      run = await sdk.runs.create("forecast", { input, idempotencyKey: `forecast:${job.id}` });
    } catch (error) {
      if (!(error instanceof JobsError && error.error.outcome === "rejected")) return "check";
      return await store.record(job.id, { status: "rejected" }) === true ? "rejected" : "check";
    }
    if (!/^run_[a-f0-9]{32}$/.test(run.id)) return "check";
    const status = run.job === "forecast" && run.versionId === versionId ? "accepted" : "mismatch";
    if (await store.record(job.id, { status, runId: run.id }) !== true) return "check";
    return status === "accepted" ? "accepted" : "check";
  } catch {
    return "check";
  }
}

// Reopen with the original app request. No start key, POST or automatic polling.
export async function checkForecast(store: Reader) {
  try {
    const job = await ownedJob(store);
    if (!job) return { status: "unavailable" };
    const { externalId: runId, versionId } = job.payload;
    if (job.status === "approved" && !runId) return { status: "approved" };
    if (job.status === "rejected" && !runId) return { status: "rejected" };
    if (job.status !== "accepted" || !runId || !/^run_[a-f0-9]{32}$/.test(runId)) {
      return { status: "check-runs" };
    }
    const sdk = await connect(job, false);
    if (!sdk) return { status: "unavailable" };
    const run = await sdk.runs.get(runId);
    // Access or the saved receipt may have changed while the network calls were in flight.
    const current = await ownedJob(store);
    if (current?.status !== "accepted" || current.payload.externalId !== runId ||
      current.payload.versionId !== versionId || current.payload.projectId !== job.payload.projectId ||
      current.payload.workspaceId !== job.payload.workspaceId) return { status: "unavailable" };
    if (run.id !== runId || run.job !== "forecast" || run.versionId !== versionId || run.lineage !== null) {
      return { status: "check-runs" };
    }
    if (run.status === "cancelled") return { status: "cancelled" };
    if (run.status === "failed" || run.status === "timed_out") return { status: "failed" };
    if (run.status !== "succeeded") return { status: "pending" };
    const result = run.output as { p90?: number; trials?: number; horizon?: number } | null;
    const p90 = result?.p90;
    if (result?.horizon === 4 && result.trials === 5000 && p90 != null &&
      Number.isSafeInteger(p90) && p90 >= 0 && p90 <= 4_000_000) {
      return { status: "completed", p90 };
    }
  } catch {
    // A lost read can be repeated without starting another run.
  }
  return { status: "unavailable" };
}
