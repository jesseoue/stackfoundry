---
name: primitive
description: Maintain server-side Primitive job submissions and reads of saved runs.
---

# Primitive jobs

- Keep project keys on the Node server. Use a separate read-only key for checks.
- Pin the SDK and intended origin. Review the development project, active
  version, input and credit ceiling before a paid submission.
- Bind one stable idempotency key to each immutable app request. Record
  the claim before sending and the run ID before acknowledging acceptance.
- Check the saved ID and version even after a deployment. An ambiguous
  response requires reconciliation in the original project.
