# ADR 0150 — Release notes name the release day in the reader's time zone

- Status — Accepted
- Date — 2026-12-18
- Amends — ADR 0106 (§3, release notes: title and release date)

## Context

QA run 419a3f8a (A17-8) released a milestone at 19:56 in UTC−6 on 17 December. The milestone list, which shows instants in the account's display time zone (ADR 0095), read "Released 2026-12-17"; the release notes, which the server rendered with the UTC date, read "Released 2026-12-18.". A release name equal to the milestone's name (the Release dialog suggests "for example a version", and milestones are often named after the version) also showed twice: "# 3.0.1 (3.0.1)".

## Decision

1. `GET …/milestones/{milestone}/release-notes` takes an optional `timeZone` query parameter (IANA name, at most 64 characters). The "Released YYYY-MM-DD." line names the release instant's calendar day in that zone; without it, UTC as before. An unknown zone (or `Local`) is 422 `validation_failed` with the field error `timeZone` / `invalid_time_zone`, as for the personal dashboard.
2. The notes' title is the release name, followed by the milestone's name in parentheses only when the two differ. The web's milestone list does the same.
3. The web sends its display time zone (Account › Appearance › Time zone, else the device's) and offers Copy Markdown beside Download Markdown.

## Consequences

- Contract: additive optional query parameter; Go server and TypeScript SDK regenerated. The Swift SDK is not regenerated (no Swift toolchain on the fix machine; iOS freeze): docs/IOS-DEBT.md.
- Notes fetched without the parameter are unchanged except for the title rule in 2.
