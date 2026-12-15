# Pre-production QA fleet run, 2026-12-14, `develop` at `f4ac7355`

- `release-qa-report-f4ac7355.md`: the report (verdict, confirmed findings, upgrade rehearsal and runbook, coverage, gaps).
- `findings.json`: all findings, duplicates merged (160 reported, 144 merged).
- `agents/A00.md` to `A17.md`: each agent's findings and coverage table. `agents/C01.md`: independent confirmation of the six findings reported as Major.
- `production-config-audit.md`: read-only audit of production's container layout.

Result: 0 Blocker, 2 Major (A05-1, A15-1), 55 Minor, 58 Polish, 29 Question.

Not in the repository: the run's evidence directory (screenshots, traces, server logs), referenced as `$RUN/evidence/...`. Private network addresses, the production host name and local paths are replaced with placeholders.
