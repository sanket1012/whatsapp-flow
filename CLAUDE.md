# Claude Code Instructions

## Project Context
docs/system-overview.md 

## Do NOT Read
- node_modules/, build/, dist/, .git/, __pycache__/, .next/, coverage/
- auth_store/, message_cache/
- *.csv, *.xlsx, *.env

## Code Change Discipline
- Make the **minimal change** that fixes the problem. If deleting one line fixes it, delete one line — do not build new abstractions around it.
- Never introduce new infrastructure (new fields, new Sets, new interfaces) to work around something that should simply be removed.
- Always be **deterministic**. If you need additional information, write a script to verify, add a log, or ask me to show output. **Guessing is the last option.**

## How to Work
- **Small change**: Implement directly.
- **Multi-file change**: State plan → wait for approval → implement.
- **New file or module**: Implement → propose a 1.architecture.md update (show diff, don't auto-apply).
- **Unclear requirement**: Ask me. Don't guess.

## File Hygiene
- `docs/` — All reusable reference files: LLD, feature PRDs, debugging checklists, architecture notes.
- `z.misc/` — Throwaway / one-time-use files: test scripts, scratch files, temp outputs. Assume these can be deleted anytime.

## Logging Changes
When asked to log changes, do all of the following in one go:

1. **Update `Functional_changes_log.md`** with:
   - **Feature**: [what we built]
   - **What Changed**: [files/components modified]
   - **Intent/Decision**: [why this change, what problem it solves]
   - **Impact**: [how it affects the system]

2. **Propose updates to project docs** — only if the session's changes warrant it. Show diffs for each, don't auto-apply:
   Skip for bugfixes, refactors, and performance improvements that don't change behavior.

3. If no doc updates are needed, say so explicitly. Don't read the files just to confirm nothing changed.

## Model Preferences
- Sonnet: implementation, refactoring, tests (default)
- Opus: architecture decisions, complex multi-file debugging
- Haiku: docs, commit messages, changelogs, logging changes

## Maintenance
All doc updates (PRD, architecture, LLD) happen during "log changes" at end of session. See Logging Changes section above.
