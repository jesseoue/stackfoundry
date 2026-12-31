---
name: primitive-forecast
description: Maintain the approved four-week forecast adapter and its offline checks.
---

# Primitive forecast

The installed server module is `apps/web/src/lib/primitive-forecast.ts`.
The app owns signed-in access, approval and conditional writes to the
background job row. Preserve the single claim before sending, the saved
external ID and a read path that never submits. Keep the response limited
to status and a validated p90.

Use the installed `.stackfoundry/skills/primitive/SKILL.md` and
`.stackfoundry/skills/nextjs/SKILL.md` for provider and server boundaries.
From `apps/web`, run
`node --conditions=react-server --test tests/primitive-forecast.test.mjs`
after changing the adapter.
