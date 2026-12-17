<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Bill Bouncer: project rules

Read `docs/design.md` first. It is the contract; shared types are in `src/lib/domain/types.ts`.

- **Stay in your module** (see the ownership table at the end of `docs/design.md`). Need a change to a shared type or another module? Don't edit it: write the request in your final report.
- **Don't run `npm install`.** Dependencies are pinned in `package.json`. Ask for anything missing.
- **Verify library APIs against `node_modules`** (type definitions, READMEs, `node_modules/next/dist/docs/`), not memory. Versions: Next 16.5, AI SDK (`ai`) 7.1, `@ai-sdk/openai` 4.0, zod 4, unpdf 3.1.
- **Explicit over magic.** Route handlers only (no server actions), no ORM, no hidden side effects at import time, no dynamic imports without a reason.
- **Unique, descriptive function names** (`computeLane`, `verifyPoMatch`, not `handle` or `process`), so a grep lands on one definition.
- **Money is integer cents** (`Cents`); dollars only in the model-facing extraction schema and UI formatting. Dates are ISO strings.
- **Plain English for owners.** UI copy and check details are written for a non-technical office manager. Engineering detail goes behind "Under the hood".
- **Tests**: vitest, colocated `*.test.ts`. Run `npx vitest run <path>` for your files, `npm run typecheck` for types. Tests must not call the network or a real model; use offline mode / `MockLanguageModelV4` from `ai/test`.
- **No bare catch-alls.** Catch the specific failure you can handle; let the rest surface.
- **Security invariants** in `docs/design.md` section 5 are non-negotiable.
