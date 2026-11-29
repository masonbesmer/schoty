# ADR 0000 — initial architecture baseline
Status: proposed implementation baseline; user requirements agreed, implementation unverified.

Use Go modular monolith, PostgreSQL, TypeScript/React and SwiftUI, with contract-generated clients. Two required services. External agent execution only; online-only native client; bundled WebView editor. Reasons: small deployment scale, native client quality, portability, configurable relational domain and AI-agent implementation discipline. Avoid Redis, microservices, internal code runner and offline sync. Risks and remaining POCs in docs/12-decisions.md. Changes require new ADR with context, options, chosen decision, consequences and test evidence.
