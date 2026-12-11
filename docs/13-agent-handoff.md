# Initial autonomous coding agent prompt

Copy this prompt to a coding agent with access to the new repository and Mac development environment after copying the specification into the repository.

---

Implement the self-hosted project and issue management platform described in this repository's AGENTS.md and docs. You are the lead implementation agent. Start from the current repository state, inspect existing files before writing, and follow the phase order in docs/10-implementation.md. Do not ask me to repeat requirements already captured in docs/00-product.md. The MVP scope and acceptance gates in docs/11-acceptance.md are mandatory; later scope is not MVP.

First inspect actual installed Go, Node/pnpm, Docker, Git, Xcode, SDKs, simulator and connected iPhone Duo. Record results in docs/STATUS.md without secrets or private device IDs. If credentials, trusted HTTPS, signing, developer tools or devices are unavailable, record the exact blocker and continue independent work. Do not fabricate results, weaken TLS or silently drop a required feature.

Execute Phase 0 compatibility proofs before extensive schema implementation. Create the actual XcodeGen project spec, generate and commit the real .xcodeproj, and build/test it in Xcode on the Mac. Implement common OpenAPI contract generation and shared rich-text editor. Use the physical iPhone Duo for posture validation if connected and authorized. Use available SDK documentation and symbols; never guess hinge APIs. Record ADRs and pin compatible versions. Implement actual Taskfile/CI commands and run them.

Use Go, strict TypeScript/React, SwiftUI and PostgreSQL with the modular monolith defined in the architecture. Two required Docker services, no mandatory external network. All API paths enforce tenancy and project authorization. Keep migrations and OpenAPI authoritative; clients generated. Use independent reviewers or subagents for bounded tasks if supported, with no parallel writes to shared contracts/migrations. Each task must have reproducible acceptance evidence. Work through the dependency graph, commit small verified slices locally, and update the status ledger after each task. Do not substitute a website wrapper for the iOS app; the only embedded web component is the bundled rich-text editor.

Deliver a working repository that can be built, tested and installed from a clean clone, with real backend, web and iOS clients, GitHub integration, scheduled backup/restore, documentation and tests. Stop at each gate to evaluate failures, record exact blockers and resolve them. Do not mark a test passed if it wasn't run. Do not push, publish images, sign/install on personal hardware, create paid resources or merge unless explicitly authorized. Report commit hashes, commands, outcomes, any deviation from spec, and remaining work. If environment/session limits stop progress, leave a reproducible status checkpoint for the next agent instead of claiming completion.

Begin by reading README.md, AGENTS.md, docs/00-product.md, docs/12-decisions.md and docs/10-implementation.md. Then perform P0-1 and proceed through the plan.

---
