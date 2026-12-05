# Repository issue cutover

Issues were exported from GitHub on 2026-10-27 into Markdown records and the repository became
the authority. Local readers never fall back to GitHub Issues; GitHub keeps pull requests,
reviews and checks.

- The export held 1,375 issues; the checksums of all imported files and the final reconciliation
  are sealed in `issues/archive/migration/verification.json`, and the original file checksums and
  historical specification diagnostics in `issues/archive/migration/manifest.json`.
- Closed issues, their handovers and decisions live under `issues/archive/`; `issues/items/`
  holds only open issues. `node .github/scripts/issues.mjs show <id>` and `handover <id>` read
  both, and `issues.mjs archive` moves what was closed since. See `issues/README.md`.
- The catalog preserves historical specification diagnostics (old model-tier lines, three
  malformed Touches sections). Validation exempts only an unchanged imported record with the
  same recorded diagnostic; it does not approve or rewrite that work.
- Backend and cross-cutting rules live in `docs/architecture/`; mobile and web ADRs keep
  permanent paths under `docs/adr/`.
