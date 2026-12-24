# Law Agent

AI-assisted insolvency intake for Austrian law firms (Kanzleien) and their clients (Mandanten). Case files are confidential, and lawyers rely on the output.

`PROJECT.md` holds scope, stack and branding. Read it before product work. Before changing files in an area it assigns to an agent, read that agent's brief in `AGENTS/`. Endpoints are defined in `docs/api-contracts.md`, the database in `docs/schema.sql`.

## Rules

- UI text is German (Austria). Code, commits and technical docs are English.
- AI output is a draft that a lawyer must check. Every screen that shows it carries the banner from `PROJECT.md`, and every report carries the disclaimer from `docs/prompts/report.md` word for word.
- Tenants are separated by Postgres row-level security. A new table needs its policies in the same change, or one firm could read another's cases.
- Secrets come from environment variables only. Add new names, without values, to `.env.example`.
- A push to `main` deploys to production (`.github/workflows/deploy.yml`), so changes reach `main` through a pull request.

## Checking your work

Use pnpm 9, as CI does. When a code change is finished, run `pnpm typecheck` and `pnpm build` once. Run them again only if you change code afterwards. Changes to documentation need neither.

A green CI run proves nothing yet: the workflow turns lint, typecheck and build failures into "skipped". `pnpm lint` has no ESLint config and stops at a setup prompt.
