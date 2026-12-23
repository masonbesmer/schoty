# Page-load performance evidence (ADR 0164)

Measured 2026-12-21 by Claude Code on claudebox (Intel i3-8100T, 4 cores, 7 GiB, Debian 13), a shared host (load
average about 2.5 from other work during the runs), so single numbers move by 10–20 ms; compare the medians.

## Setup

- One local instance per build, same PostgreSQL 18 database (`deploy/compose.test.yaml`'s image), `SCHOTY_DB_MAX_CONNS=50`.
- Data: the QA seed kit (`qa/seed/seed.mjs`), then 3,000 more issues through the API (2,000 in Atlas Platform, the
  rest spread over the other projects): 3,150 issues, 5 projects, 15 people. The seed's plugin points at an
  unreachable endpoint, so about 2,000 deliveries kept retrying in the background during every run (both builds).
- Before: `develop` at 58e75be. After: this branch. Each build's web app is embedded in its binary.

## API: `cmd/pagebench` (`task bench-pages`)

Signed in as the workspace owner, each request a page makes, one at a time, after one untimed warm-up; before 5
rounds, after 10. `pagebench-before.json`, `pagebench-after.json`.

| Page | API time before (sum of p50, ms) | after |
|---|---:|---:|
| board | 23238 | 292 |
| home | 73 | 43 |
| issue | 78 | 76 |
| issues | 1105 | 203 |
| search | 290 | 251 |
| shell | 80 | 75 |

| Page | Request | p50 before (ms) | p50 after (ms) | wire bytes before | after |
|---|---|---:|---:|---:|---:|
| shell | me | 5.7 | 1.4 | 145 | 145 |
| shell | instance | 3.7 | 1.2 | 217 | 217 |
| shell | me/notices | 2.8 | 1.6 | 13 | 13 |
| shell | me/preferences | 2.8 | 1.0 | 47 | 47 |
| shell | workspaces | 6.0 | 6.1 | 199 | 199 |
| shell | projects | 11.0 | 8.4 | 625 | 625 |
| shell | views | 26.6 | 28.0 | 10926 | 1921 |
| shell | notifications unread | 11.2 | 15.1 | 470 | 470 |
| shell | approvals pending | 10.7 | 12.6 | 739 | 739 |
| home | me/dashboard | 73.5 | 42.6 | 66191 | 9727 |
| board | people | 7.2 | 12.4 | 1580 | 561 |
| board | issue-types | 26.0 | 32.8 | 26374 | 1677 |
| board | assignable-users | 8.6 | 24.3 | 826 | 826 |
| board | labels | 8.4 | 18.0 | 1787 | 562 |
| board | epics | 22.1 | 36.9 | 11368 | 2251 |
| board | milestones | 12.9 | 20.3 | 2647 | 861 |
| board | board columns | 714.7 | 28.1 | 3615 | 508 |
| board | board cards column 1 | 5504.9 | 24.4 | 31520 | 4788 |
| board | board cards column 2 | 7442.6 | 29.8 | 48451 | 7017 |
| board | board cards column 3 | 3434.2 | 21.9 | 26345 | 3960 |
| board | board cards column 4 | 5342.4 | 23.3 | 8830 | 1909 |
| board | board cards unmapped | 713.5 | 19.9 | 6199 | 1623 |
| issues | people | 6.1 | 6.4 | 1580 | 561 |
| issues | issue-types | 21.6 | 13.8 | 26374 | 1677 |
| issues | assignable-users | 15.7 | 11.2 | 826 | 826 |
| issues | labels | 12.7 | 6.7 | 1787 | 562 |
| issues | epics | 21.0 | 21.8 | 11368 | 2251 |
| issues | issue list backlog | 211.8 | 28.0 | 53842 | 6894 |
| issues | issue list todo | 195.4 | 22.4 | 34005 | 5037 |
| issues | issue list active | 208.5 | 29.1 | 52885 | 7521 |
| issues | issue list done | 191.6 | 16.0 | 28339 | 4199 |
| issues | issue list canceled | 189.3 | 14.9 | 9163 | 1934 |
| issues | issue list all | 31.5 | 32.9 | 72301 | 8382 |
| search | search | 290.5 | 250.6 | 3438 | 886 |
| issue | issue | 8.4 | 9.3 | 2084 | 1053 |
| issue | comments | 6.9 | 9.5 | 13 | 13 |
| issue | activity | 7.3 | 6.7 | 873 | 873 |
| issue | transitions | 18.3 | 16.1 | 646 | 646 |
| issue | children | 20.0 | 15.5 | 23787 | 2781 |
| issue | relations | 8.8 | 8.9 | 13 | 13 |
| issue | attachments | 7.8 | 10.2 | 13 | 13 |
## Browser: cold-cache page loads (`browser-bench.mjs`)

Chrome (Playwright), a new context per run (no cache), signed in; time from navigation until the page shows its data
(board: every column has its count and a card; issues: more than ten rows and no loading status; home: content and
no loading status). Requests and kB counted until 1.5 s after that. Median of 3. "remote" emulates 40 ms latency,
10 Mbit/s down. `browser-before.json`, `browser-after.json`.

| Profile and page | Ready before (median ms) | after | Requests before | after | kB before | after |
|---|---:|---:|---:|---:|---:|---:|
| lan home | 708 | 516 | 22 | 17 | 537 | 248 |
| lan board | 12719 | 1396 | 37 | 30 | 587 | 269 |
| lan issues | 991 | 827 | 39 | 32 | 665 | 275 |
| remote home | 1087 | 875 | 22 | 17 | 537 | 248 |
| remote board | 13894 | 1476 | 37 | 29 | 587 | 268 |
| remote issues | 1455 | 1164 | 39 | 32 | 665 | 275 |

The request counts fall because a page's queries no longer all run twice when the event stream subscribes.

## Bundle (`vite build`)

| Chunk | Before | After |
|---|---:|---:|
| index (first script) | 1,234 KB (358 KB gzip) | 714 KB (208 KB gzip) |
| Settings (incl. automation graph) | in index | 180 KB (42 KB gzip), on first open |
| StageGraph (`@xyflow/react`) | in index | 248 KB (85 KB gzip), on first open |
| Account, Instance admin, Seed, Schedule, Dashboards, Agents | in index | 10–22 KB each, on first open |

## Loading states

Captured with every API answer delayed (Playwright route), light and dark:

- `board-columns-loading.png`: a board waiting for its columns.
- `board-cards-loading-dark.png`: columns known, cards loading (dark theme).
- `issues-loading.png`: a project's issue list loading.

## Checks

- `go test -tags integration ./...` on PostgreSQL 18: every package ok (`internal/httpserver` 826 s, run alone with
  `-timeout 40m`: the default 10 minutes ran out on this host with all packages in parallel). New:
  `TestStatusCategoryFilterMatchesFunction` (the set-based filter against `schoty_status_category` row by row,
  with a status missing from its workflow, under `not`, `or` and `and`).
- `go test -short` for the gzip middleware (`apigzip_test.go`); `BenchmarkCompressAPI`: 0.2 ms per 64 KB answer.
- Web: `tsc`, `eslint` clean; `vitest` 36 files, 192 tests (two new: the first-load gate, with and without the
  subscription in time).
- The set-based expression was also compared with the function over all 3,150 seeded issues for todo/active/done/
  canceled (0 differences), and My work's open-issue set against the old join (3,114 issues, 0 differences).
