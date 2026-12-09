---
name: bump-deps
description: Bump, update or upgrade dependencies, the PocketBase server, Bun or Docker base images, then fix the fallout and report what changed.
---

# Bump dependencies

## Steps

1. Check `bump-deps.sh` still covers everything it is meant to update before running it:
   - every `package.json` in the repo (currently only the root one; `browser-host/` has no own manifest),
   - the PocketBase server binary in `pocketbase/` and `ARG PB_VERSION` in `Dockerfile.pb` (kept in sync with the latest release),
   - the Bun minor tag in `Dockerfile` (`oven/bun:1.x`) against the local `bun --version`; bump it by hand when a new minor is out,
   - the `--reject` list: drop entries whose blocker is resolved.
2. Run `./bump-deps.sh`. It resolves from scratch (deletes `bun.lock` and `node_modules`), runs `biome migrate --write` and stops at `bun audit` when there are advisories.
3. Fix everything it breaks until these pass with zero errors and warnings:
   - `bun run lint` (`bun run lint -- --fix` for auto-fixes)
   - `bun run check`
   - `bun run test` (Vitest, includes `browser-host/`) and `bun run test:orca`
   - `bun run build`
4. Read the changelogs of every bumped package in the installed range and check our call sites against them, majors first. Delegate this to parallel agents when many packages moved.
5. Adopt the advantages that are useful to us: new APIs, fields or fixes that let us drop a workaround or cast, report data we currently lose (usage, cache tokens, error details), or replace hand-rolled code. Implement them as part of the bump, verify again (step 3) and list them under **Advantages** as adopted. Only leave an advantage for later when it needs a product decision, a schema or data migration, or touches something listed under "Ask before" in AGENTS.md; put those under **Still open** with the reason.
6. Report to the user.

## Report

End every bump with these sections:

- **Upgraded**: every notable version change (old → new), majors first, including Docker base images, the PocketBase server binary (local and `Dockerfile.pb`) and Bun.
- **What's new**: features and behavior changes in those upgrades that matter to this codebase, taken from the changelogs and release notes, not guessed.
- **What was fixed**: bugs and security issues fixed upstream that affect us, plus problems the bump surfaced in our code and how they were fixed.
- **Advantages**: what we concretely gain, such as performance, security, new APIs we could adopt, or removed workarounds.
- **Still open**: skipped or rejected upgrades and why, new warnings, deprecations, follow-up work, and deploy steps such as backing up `pb_data` before a PocketBase server upgrade and rebuilding both Docker images.

## Pitfalls

- **Rejected upgrades**: `typescript` stays on 6 because svelte-check crashes on TS 7 (sveltejs/language-tools#3063). Check the issue each bump and remove the `--reject` once it is fixed.
- **Mocked or cast AI SDKs hide API changes**: `openai` is mocked in `chatgpt.test.ts` and `openrouter.test.ts`, Mistral has no tests, and `providers/mistral.ts` casts its stream params. Passing typecheck and tests proves nothing for those paths; compare every field we send and read against the new type definitions and changelog, especially across majors.
- **PocketBase server drift**: dev runs the binary from `bump-deps.sh`, production runs `Dockerfile.pb`. If they diverge, the JS SDK is tested against a different server than production. New server versions can migrate `pb_data` on first start, so list the backup in **Still open**. Re-apply the schema with `bun run pb:schema` after a server bump (ask the user to run it; it writes to the database).
- **PocketBase defaults change silently**: fields relying on a default (`maxSize: 0`) inherit whatever the new server picks. 0.28 cut the JSON default from 5 MB to 1 MB, which would have rejected large `messages.images` and tool results, so JSON fields now pin `maxSize` explicitly in `pb_schema.json`. Read the server release notes for changed defaults, not just breaking changes, and edit `pb_schema.json` with targeted replacements; re-serializing it rewrites the whole file.
- **PocketBase release source**: 0.40.6 announced it is likely the last GitHub release; later versions are published on ganigeorgiev.com. When the GitHub `releases/latest` lookup stops moving, update `bump-deps.sh`, `scripts/setup-pocketbase.sh` and the download URL in `Dockerfile.pb`.
- **Audit gate**: `bun audit` exits non-zero on any advisory and stops the script before the final `bun update`. Transitive pins we cannot bump directly go in `overrides` in `package.json` (currently `postcss-selector-parser`, pinned exactly by `@tailwindcss/typography`). Drop an override once the parent package ships the fix.
- **Biome migrate side effects**: `biome migrate --write` rewrites `biome.json` (at minimum the `$schema` version, sometimes renamed rules or options). Review the diff; a renamed rule can silently change what lint enforces. New Biome versions can also start formatting new file types: 2.6 formats Markdown and inserts a blank line after the opening `---`, which breaks skill frontmatter, so `.agents` and `.claude` are excluded in `files.includes`.
- **`bun test` is not the test runner**: test files import from `vitest` (`vi.hoisted`, browser mode). Running them with `bun test` fails spuriously; use `bun run test` or `bunx vitest run <path>`.
- **Cooldown**: `ncu --cooldown 1d` may write a range one patch below latest; `bun install` still resolves the newest match.
