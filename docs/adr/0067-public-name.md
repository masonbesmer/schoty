# ADR 0067 — Public name: keep "Schoty"

- Status — Accepted; signed by the operator 2026-12-06 (docs/evidence/v1.0/operator-signoff.md item 3.1; trademark search and domain waived post-1.0)
- Date — 2026-12-05

## Context

docs/12 records "Schoty" as a temporary codename that needs a name, trademark and domain check before the public repository and App Store registration. The check is in docs/evidence/v1.0/name-check.md: this search (web, App Store, third-party trademark aggregators) found no product, app, company or trademark named "Schoty"; the nearest marks (SCHOTTY, classes 32/33; MR. SHOTY, class 13) are outside the software classes 9 and 42; schoty.org and schoty.io are unregistered, schoty.com is parked for sale. The word transliterates the Russian generic noun for abacus (счёты).

## Decision

Keep "Schoty" as the public name of the project, server, web app and iOS app.

## Alternatives considered

- **Rename to a new coined name.** Rejected: no conflict was found, and a rename costs new bundle IDs, App Group and other identifiers, image and package names, and churn across every document.
- **"Schoty" with a suffix (for example "Schoty PM") as the App Store listing name.** Kept as the fallback if the plain name is taken in App Store Connect; the product name stays "Schoty".

## Consequences

- Operator steps before App Store registration: a USPTO and EUIPO search in classes 9 and 42, and buying a domain. Until a domain exists the support URL is the repository's `docs/SUPPORT.md`.
- An agent did the search, not a lawyer: it lowers the risk; it does not clear the name.
