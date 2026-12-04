# Schoty v0.5.0 — release report

Date: 2026-12-04. Prepared by Claude Code for operator review (docs/17-v0.5.md, task V5-6). Built by a lead agent with one implementer subagent per task and a separate reviewer subagent per slice, per docs/13.

**Verdict: v0.5 acceptance passed (D01–D06), with gaps that need operator credentials.** Calendar, timeline and reschedule, dashboards, push delivery, widgets and Live Activities are verified against the product server, a fake HTTP/2 APNs server and the iPhone Duo simulator. Real APNs delivery and real-device push, Live Activity and widget runs need the operator's Apple team, signing and APNs key and have not been done. All release commands below exit 0 on `release/0.5.0`; `make test-ios-product` needed one rerun (see "Remaining defects and notes"). Pushing, the pull request into `main`, the merge and the `v0.5.0` tag are being done by the lead with the operator's authorization.

## Scope delivered

| Task | Delivered | Merge |
|---|---|---|
| V5-1 Calendar, timeline, reschedule (server) | `GET /schedule` over saved-view filters (≤ 400 days, ≤ 2,000 issues, truncation flag), `blocks` relations and milestones; reschedule preview (breadth-first successor shift, cycle-safe, conflicts `closed`/`other_project`/`no_dates`/`cycle`/`blocked_by_cycle`) and plan-token apply through the ordinary issue update path in one transaction (ADR 0049, migration 00035) | `a51ba97` |
| V5-2 Dashboards, board backgrounds (server) | Personal/project/organization dashboards with saved-view widgets (`view_list`, `view_count`, `calendar`, `my_work`) on a 12-column grid, per-widget authorization (`forbidden` per widget), versions, audit and events; validated board background presets (ADR 0050, migration 00036) | `a2377ab` |
| V5-3 Push and Live Activities (server) | Direct APNs (HTTP/2, ES256 provider token from `SCHOTY_APNS_KEY_FILE`), push devices and Live Activity tokens owned by one user and session, push channel per kind, River delivery job with access recheck, text-free payloads, token cleanup on APNs errors (ADR 0051, migration 00037) | `ed32d3c` |
| V5-4 Web | Calendar (month, week), timeline with zoom and dependency arrows, drag or date-field reschedule through the preview dialog, dashboards with keyboard layout editing, board background picker, push column in notification settings | `79a7d6c` |
| V5-5 iOS | Agenda and read-only timeline, reschedule preview sheet, read-only dashboards, push registration from a user action, `SchotyWidgets` (My work, Upcoming deadlines) from an App Group snapshot, agent-run Live Activity | `b5eef5d` |
| Reviews | Per-slice reviews (V5-1…V5-5) and the V5-6 security review (V56-1…V56-4): all findings fixed | `48b4062` |

## Build identity

| Item | Value |
|---|---|
| Branch | `release/0.5.0` from `develop` at `48b4062`, plus the INSTALL update (`8fec231`) and this report |
| Migration range | `00001` … `00038` (v0.5 adds 00035–00038) |
| New dependencies | `vitest` 5.1.2 (dev dependency of `apps/web`, calendar and grid unit tests). No Go module changes (APNs uses the standard library). |
| New targets | iOS widget extension `SchotyWidgets` (`$(SCHOTY_BUNDLE_ID_PREFIX).schoty.widgets`, App Group `group.$(SCHOTY_BUNDLE_ID_PREFIX).schoty`) |
| Versions | Unchanged, as in earlier releases: the server version comes from the image build argument, `MARKETING_VERSION` stays 0.1.0 and `apps/web` 0.0.1 |

## Test commands

| Command | Exit | Result |
|---|---|---|
| `make verify` | 0 | check-generated, lint, unit (TS SDK 13, editor 31 passed and 3 skipped, web 11), contract (Go, TS 13, Swift 15), integration (281 test and subtest results passed, 0 failed, 0 skipped), `make test-agent` (27 passed), browser E2E 34 passed, iOS build and suite (70 tests: 44 passed, 0 failed, 26 skipped without a product server), build |
| `make test-ios-product` | 0 | iPhone Duo simulator, iOS 27.2: 70 tests, 66 passed, 0 failed, 4 opt-in skips; web/iOS editor round trip 3/3. The first run exited 2 (65 passed, 1 failed); see notes |
| `SCHOTY_UPGRADE_FROM=v0.4.0 make test-upgrade` | 0 | v0.4.0 tree (`7c68bd0`, schema 34) → this tree (schema 38); old image refuses the new schema; old backup restores into a new install |
| `make compose-smoke` | 0 | fresh install |
| `make test-restore` | 0 | backup, verify, clean-instance restore |
| `make scan` | 0 | govulncheck (server and adapter) and pnpm audit: no known vulnerabilities |

## Acceptance

| Gate | Evidence |
|---|---|
| D01 Calendar | `TestScheduleAndReschedule` (range and filter, unreadable projects excluded, other organization 404, truncation), `TestCostLimits`; web "calendar shows dated issues, moves one by drag and by date fields"; iOS `testAgendaShowsDatedIssues` |
| D02 Timeline and reschedule | `TestPlanReschedule…` (chain keeps length, diamond, cycles, already satisfied, locked reasons), `TestScheduleAndReschedule` (preview never writes, all or none, stale 409, expired or other user's token, viewer 403, cross-project and done issues not moved, audit and events); web "timeline drag previews a successor change and a locked conflict, survives a stale plan, applies"; iOS `testReschedulePreviewAndApply` |
| D03 Dashboards | `TestDashboards`, `TestDashboardEventFollowsScope`, `TestDashboardStoredDataRobustness`, `TestBoardBackground`, `TestValidWidget`, `TestWidgetOverlap`; web "dashboard built with the keyboard; a hidden view's widget is forbidden for others" and "board background applied from view settings"; iOS `testDashboardRenders` |
| D04 Push | `TestProviderToken`, `TestPayloadsHaveNoText`, `TestSend`, `TestAPNs` (config), `TestPushDevices`, `TestPushDelivery`, `TestPushDisabled` against a fake HTTP/2 TLS APNs; iOS `testNoPermissionPromptAndNoPushSettingsWithoutAPNs`, `testTappedPushOpensItsIssue`, `testPushForUnknownInstanceIsIgnored`, `pushOpensOnlyItsOwnAccountAndOrganization`. **Real APNs delivery not done (no operator credentials).** |
| D05 Widgets and Live Activities | iOS `snapshotRoundTripsThroughTheAppGroupAndTurnsStaleAfterAnHour`, `snapshotHoldsOnlyKeysTitlesAndDueDates`, `snapshotSurvivesTheSameScopeAndIsClearedOnSwitchAndLogout`, `testLiveActivityStartsAndEnds`, `liveActivitiesEndOnSwitchAndLogoutButSurviveTheSameScope`, `liveActivityContentStateMatchesTheServer`; server `TestLiveActivityPush`, `TestLiveActivityContentStateFixture` |
| D06 Regression | `make verify` (includes `make test-e2e`), `make test-ios-product`, upgrade from v0.4.0, smoke, restore |

## Security review

Per-slice reviews and the release review found 0 critical and 0 high issues. The V5-6 review found 1 medium (the APNs topic was chosen by the client; now limited to `SCHOTY_APNS_TOPICS`) and 3 low (tokens of expired sessions never deleted; schedule, dashboard data and preview cost caps; one instance saved under two addresses on iOS); all fixed with regression tests (STATUS "V5-6 — security review").

## Remaining defects and notes

- Real APNs delivery, and push, Live Activity push updates and widgets on a real device, need the operator's Apple team, signing and APNs key; they are verified only against the fake APNs server and the simulator. Push taps are tested by injecting the payload into the app's handler, not with `xcrun simctl push`; widgets were not placed on a Home Screen in a recorded run.
- The hosted APNs relay is deferred (docs/12): push works only for app builds signed by the team that owns the key.
- Dashboard layout editing by pointer drag is not covered by E2E (the keyboard path is).
- A screen-reader pass of the new screens is waived per ADR 0024; axe runs on the calendar, timeline and dashboard pages.
- The schedule, dashboard data and reschedule preview rate limits are in-process; several replicas would each allow their own budget.
- `make test-ios-product` is timing-sensitive in `CollaborationUITests.testRichDescriptionCommentMentionAndAttachment`. In the first release run the app stopped going idle after the comment mention was picked, each UI step waited 60 s, and after 28 minutes the access token had expired, the event stream reported the organization as revoked and the Send button was gone (1 failure, 65 passed). Run alone it then failed once ("workspace did not open": the scripted sign-in had not finished within 20 s) and passed once; the full rerun passed 66/66. No code changed between runs.
- Earlier notes still apply: no live issue-to-PR demonstration (v0.4 C07), no live GitLab evidence (v0.3), and `v0.1.0`-tagged (Atlas) installs need a rename before upgrading.
