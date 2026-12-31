# Primitive forecast checks

- [ ] Run the registry doctor, regenerate the registry and inspect a dry run for collisions.
- [ ] Confirm both server key names appear with empty values in the environment example.
- [ ] Run the offline Node tests in a disposable target with no provider credentials.
- [ ] Verify the app binds owner and request on each transaction and commits one claim under concurrency.
- [ ] Drop the browser reply and read the same run. Drop the provider reply and stop for reconciliation.
- [ ] Confirm a second owner cannot start or read the first owner's job.
- [ ] Confirm low balances block the claim and an explicit rejection remains distinct from a lost response.
- [ ] Revoke access during the run lookup and confirm the owner receives no result.
