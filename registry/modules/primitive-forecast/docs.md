# Forecast four weeks of demand

Already tried to start a forecast? Call `checkForecast(store)` with the original
app request. If the browser missed a reply, you may already have a run ID.
If the provider reply was lost, leave the request in `sending`. A similar
entry in Runs cannot prove which request created it. Reconcile with a trusted
record linking that request to its receipt. Never start a run to check one.

Use this optional adapter when a batch forecast needs to outlive a Next.js
request. Keep small calculations local. The sample uses synthetic weekly counts.

## Try the adapter offline

From the StackFoundry checkout, preview the files and the `background-jobs`
dependency in a disposable app. Apply the same command without `--dry-run`
after review.

```sh
pnpm stackfoundry add primitive-forecast --target ../my-app --dry-run
```

In the target's `apps/web` package, use Node 24.20+ on 24.x. Install the two
dependencies if needed. Only the install needs network access.

```sh
pnpm add -E --ignore-scripts @primitivesystemsdev/sdk@0.2.4 server-only@0.0.1
node --conditions=react-server --test tests/primitive-forecast.test.mjs
```

The test replaces HTTP and uses an in-memory store. Two clicks send one run.
A new reader sees `pending`, then `completed` with a simulated p90 of 199.
At least 90% of the simulated four-week totals fit within 199 units.

## Connect the existing app

Use `src/lib/primitive-forecast.ts` only on the Node server. No route, webhook
or schedule is installed. Keep credentials out of the browser and job input.

1. Review the [forecast job and its development setup](https://github.com/primitivesystemsdev/typescript-sdk/tree/7be977238425be2fa5eb7e381ed07a56724c5ade/examples/forecast#run-the-forecast-in-development).
   Stop before the guide’s own submit step. Use a development project with
   `PRIMITIVE_READ_KEY` (read) and `PRIMITIVE_RUN_KEY` (read and run).
2. Before any paid send, show the owner the weekly counts, horizon 4, 5,000
   trials, seed 7, workspace, project, version and maximum credit hold.
   Persist the approved revision as a `ForecastJob` with its own UUID,
   status `approved` and `maxAttempts: 1`. Keep it out of generic queue pickup.
   The provider job allows two attempts of 120 seconds and reserves up to
   360 seconds including overhead. The cap is in millionths of a US dollar.
   Both estimated cost and maximum hold must fit the approved amount.
   The workspace and project each need at least 360 available seconds.
   Pause deployments during submission. The SDK sends by job name.
   Version, price and balance can change after the checks. Skip submission
   if you need a guaranteed limit.
3. Implement `ForecastStore` for one signed-in owner and request. The base
   table has no owner column. Join the app's ownership record and enforce
   current access on every read and update. Use conditional updates that
   commit before returning true. `claim` compares the full approved snapshot
   and moves that row from `approved` to `sending` once. `record` updates only
   the same sending row. Save the run ID in `payload.externalId` for
   `accepted` or `mismatch`. Only an explicit rejection can set `rejected`.
   Never reuse an ID or edit the input. Record who approved the send and when.
4. Only a deliberate approval action calls `startApprovedForecast(store)`.
   For a refresh, rebuild the store and call `checkForecast(store)` once.
   The store must return a fresh row on each read, including the second
   access check after contacting the provider. Keep responses private and
   uncached. `blocked` stops before a send.
   `check` means read the same request. If no run ID was saved, keep the
   row for reconciliation. A missing result or revoked access never grants
   permission to try a new run.
