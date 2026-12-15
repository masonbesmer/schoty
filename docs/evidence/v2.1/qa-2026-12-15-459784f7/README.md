# Pre-production QA fleet run, third pass, 2026-12-15, `develop` at `459784f7`

- `release-qa-report-459784f7.md`: the report (verdict, confirmed findings, upgrade rehearsal and runbook, coverage, gaps).
- `findings.json`: all findings (53 reported, 50 after merging duplicates).
- `agents/A00.md` to `A17.md` and `A07b.md`: each agent's findings, retest of the morning run's findings and coverage table. `agents/C01.md`: independent confirmation of the three findings reported as Major.

Result: 0 Blocker, 3 Major (A07-1, A05-20, A12-1), 18 Minor, 18 Polish, 11 Question. Upgrade rehearsal from `nightly-e0593e9` passed. The fixes are fix run 3 (batches G1 to G6, ADRs 0121, 0122, 0123, 0125, 0127, 0129, 0131); see `docs/STATUS.md`.

The morning run on `9582543d` (0 Blocker, 3 Major, 19 Minor, 20 Polish, 10 Question; fixed by fix run 2, ADRs 0114 to 0120) is not in the repository; this run's agent reports each carry a retest table of its findings.

Not in the repository: the run's evidence directory (screenshots, traces, server logs), referenced as `$RUN/evidence/...`. Private network addresses, host names and local paths are replaced with placeholders.
