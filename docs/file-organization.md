# File Organization & Directory Structure — `agy-memory-layer`

This document defines the structural boundaries, directory organization, and module responsibilities for `agy-memory-layer`.

---

## 📁 Repository Directory Layout

```text
learn-letta-code/
├── AGENTS.md                                # Root rules and engineering contract
├── README.md                                # Public quickstart and showcase
├── INSTALLATION_DETAILS.md                  # Thai lifecycle installation guide
├── CONTRACT.md                              # Formal architecture & schema specification
├── TEST_REPORT.md                           # Automated test execution report
├── package.json                             # Root Node.js manifest
│
├── assets/                                  # Legacy pre-parity architecture illustrations (not current owners)
│   ├── architecture-flow.jpg
│   ├── subagents-architecture.jpg
│   └── semantic-recall-lifecycle.jpg
│
├── docs/                                    # Modular developer documentation family
│   ├── agy-host-e2e-2026-08-20.md           # Real interactive AGY host evidence and cleanup
│   ├── agy-main-phase4a-external-product-attribution-2026-09-13.md # Historical attribution baseline
│   ├── agy-main-phase4b-readiness-2026-09-13.md # Retained v1.20.0 pre-release readiness evidence
│   ├── evidence/agy-main-phase4b-canary-2026-09-13/ # Retained bounded canary packet
│   ├── onboarding.md                        # Day 1 setup and verification
│   ├── project-overview.md                  # Architecture and subsystem overview
│   ├── execution-continuity-pilot.md        # Stage 0 plus audited Stage 1 decision owner
│   ├── execution-continuity-stage1-evidence-2026-09-11.md # Exact scored receipts and no-advance evidence
│   ├── letta-parity.md                      # Canonical Letta behavior/adaptation/status matrix
│   ├── layered-memory.md                    # Focused layout, curation, migration, and rollback contract
│   ├── v1.15-layered-memory-evidence.md     # v1.15 plan/apply/rollback and host evidence
│   ├── releases/v1.12.1.md                  # Historical v1.12.1 evidence
│   ├── releases/v1.13.0.md                  # Prior scoped-health release evidence
│   ├── releases/v1.14.0.md                  # Superseded Evidence Controller release evidence
│   ├── releases/v1.14.1.md                  # Prior installed-hook runtime patch evidence
│   ├── releases/v1.15.0.md                  # Initial layered-memory release evidence
│   ├── releases/v1.15.1.md                  # Runtime spec-id validation patch
│   ├── releases/v1.15.2.md                  # Prior descendant-safe rollback release
│   ├── releases/v1.15.3.md                  # Prior layered Palace topology release
│   ├── releases/v1.15.4.md                  # Prior model-guided authority boundary release
│   ├── releases/v1.19.0.md                  # Approval-bound contract snapshot and alignment release
│   ├── releases/v1.20.0.md                  # Interactive Agy Main guard and claim-review release
│   ├── releases/v1.21.0.md                  # Cross-project dream daemon release
│   ├── releases/v1.22.0.md                  # Lossless memory transport and curation safety release
│   ├── releases/v1.23.0.md                  # Human-gated Dream v2 reflection release
│   ├── releases/v1.24.0.md                  # Optional shared communication adapter release
│   ├── releases/v1.25.0.md                  # Tiered v2 MemFS, MCP server & offline Palace release
│   ├── releases/v1.25.1.md                  # Complete v1.25 documentation, migration & MCP alignment release
│   ├── releases/v1.26.0.md                  # Runtime hardening across hooks, stdio MCP, doctor & ACP installers
│   ├── development-commands.md              # CLI and daemon commands
│   ├── file-organization.md                 # Directory structure and module roles
│   ├── best-practices.md                    # Engineering principles and memory hygiene
│   ├── commit-guide.md                      # Git commit rules and review workflow
│   ├── code-style/
│   │   ├── typescript.md                    # Strict `type` alias conventions
│   │   ├── imports.md                       # Native ESM and Node.js import rules
│   │   └── formatting.md                    # Code formatting and markdown standards
│   └── patterns/
│       └── services-pattern.md              # Daemon, hook, and recall service patterns
│
├── plugins/agy-memory-layer/                # Core Antigravity Plugin bundle
│   ├── plugin.json                          # Plugin manifest and metadata
│   ├── hooks.json                           # Lifecycle hook registration (PreInvocation, PreToolUse, Stop)
│   ├── mcp_config.json                      # Bundled stdio MCP server registration
│   ├── agents/                              # Declarative Subagent Role Manifests (9 JSON specs)
│   │   ├── evidence_reviewer_agent.json
│   │   ├── repo_scout_agent.json
│   │   ├── bounded_writer_agent.json
│   │   ├── dream_agent.json
│   │   ├── recall_agent.json
│   │   ├── onboarding_agent.json
│   │   ├── memory_agent.json
│   │   ├── history_analyzer_agent.json
│   │   └── skill_creator_agent.json
│   │
│   ├── prompts/                             # Prompt Warehouse (System, Personas, Subagents)
│   │   ├── system/                          # Benchmarks & core system prompts
│   │   ├── persona/                         # 6 personality presets (memo, linus, tutor, architect, kawaii, blank)
│   │   ├── human/                           # User profile templates
│   │   └── subagents/                       # System prompts for all 9 subagents
│   │
│   ├── rules/
│   │   └── AGENTS.md                        # In-Context autonomous memory directives
│   │
│   ├── skills/                              # 20 Slash command skill definitions
│   │   ├── context-doctor/SKILL.md
│   │   ├── contract-align/SKILL.md
│   │   ├── contract-refine/SKILL.md
│   │   ├── creating-skills/SKILL.md
│   │   ├── evidence-controller/SKILL.md
│   │   ├── init/SKILL.md
│   │   ├── initializing-memory/SKILL.md
│   │   ├── maintaining-core-memory/SKILL.md
│   │   ├── maintaining-deferred-memory/SKILL.md
│   │   ├── memory/SKILL.md
│   │   ├── recall/SKILL.md
│   │   ├── remember/SKILL.md
│   │   ├── persona/SKILL.md
│   │   ├── dream/SKILL.md
│   │   ├── doctor/SKILL.md
│   │   ├── palace/SKILL.md
│   │   ├── sync/SKILL.md
│   │   ├── sync-letta/SKILL.md
│   │   ├── syncing-memory-filesystem/SKILL.md
│   │   └── update/SKILL.md
│   │
│   └── scripts/                             # Runtime scripts and executables
│       ├── hook-io.ts                       # Shared bounded stdin/exit I/O, workspace fallback & rule-cap audit
│       ├── hook-inject-memory.sh            # Strict PreInvocation wrapper
│       ├── hook-inject-memory.ts            # Committed-HEAD projection owner
│       ├── hook-pre-tool-use.sh             # Strict PreToolUse wrapper
│       ├── hook-pre-tool-use.ts             # PreToolUse entrypoint and dispatcher
│       ├── tool-guard.ts                    # Atomic confirmation-request classifier; no authorization authority
│       ├── material-claim-review.ts         # Current-byte claim/review packet verifier; no semantic proof
│       ├── hook-memory-status.sh             # Strict Stop wrapper
│       ├── hook-memory-status.ts             # Non-mutating Stop status owner
│       ├── active-learning.ts                 # Canonical committed working-hypothesis selector
│       ├── cli-entrypoint.ts                  # Direct CLI invocation detector
│       ├── contract-ledger.ts                 # Contract compiler and deterministic evaluator core
│       ├── contract-ledger-cli.ts             # Snapshot-bound compile/verify/eval/verdict CLI
│       ├── contract-matching.ts               # Stable rule IDs and scope matching
│       ├── contract-snapshot.ts               # Proposal/approval, owner, target, and snapshot identity
│       ├── mcp-server.sh                      # Bundled stdio MCP server launcher
│       ├── memory-mcp-server.ts               # Zero-dependency stdio MCP server (agent_memory_*)
│       ├── memory-schema.ts                   # Tiered v2 layout, path hierarchy & frontmatter schema
│       ├── memory-engine.ts                   # Tiered v2 memory read/edit/history/doctor operations
│       ├── memory-retrieval.ts                # Ranked Thai/English MemFS retrieval helpers
│       ├── memory-reflect.ts                  # Reflection workflow helpers
│       ├── reflection-policy.ts               # Deterministic reflection cadences and budget rules
│       ├── layered-memory.ts                  # Committed layered/legacy projection compiler
│       ├── layered-memory-migration.ts        # Lossless legacy migration planner/apply/rollback
│       ├── memory-paths.ts                    # Shared MemFS and state path resolution
│       ├── memory-repository.ts              # Containment, Git state, atomic write, targeted commit
│       ├── memory-write-lock.ts              # External cross-process MemFS writer lock
│       ├── memory-curation.ts                # Receipt-led curation proposal and approval
│       ├── process-liveness.ts               # Process liveness and orphan detection utilities
│       ├── shared-memory.ts                  # Opt-in shared communication adapter and proposal queue
│       ├── workspace-identity.ts             # Shared project scope and conversation workspace resolution
│       ├── dream-daemon.ts                  # Regex Dream archive plus opt-in LLM proposals; schedule status not inspected
│       ├── dream-reflector.ts               # Pure reflection prompt, schema, and operation planner
│       ├── dream-reflection-transport.ts    # Fake and bounded Agy adapter; host isolation unverified
│       ├── dream-reflection-reservation.ts  # One external reflection reservation; no automatic delete
│       ├── dream-reflection-schedule.ts     # Regex cron and guarded LLM cron preview/install
│       ├── recall-engine.ts                 # Subword N-Gram Vector & BM25 hybrid recall
│       ├── memory-search.ts                 # MemFS status and ranked text search
│       ├── init-project-memory.ts           # Codebase onboarding and memory seeding
│       ├── agent-launcher.ts                # Dynamic subagent resolver
│       ├── palace-generator.ts              # Legacy Memory Palace HTML generator (--legacy)
│       ├── palace-render.ts                 # Default offline Letta-grammar Memory Palace renderer
│       ├── switch-persona.ts                # Persona preset switcher
│       ├── letta-sync.ts                    # Letta payload extraction and MemFS import
│       ├── memory-approval.ts               # Optional proposal/approval workflow
│       ├── memory-compactor.ts              # Read-only Markdown maintenance analysis
│       ├── skill-synthesizer.ts             # Repeated-pattern skill drafts
│       ├── cross-project-synapse.ts         # Cross-project learning retrieval
│       ├── ts-inspector.ts                  # In-memory TypeScript language service
│       ├── worktree-manager.ts              # Isolated worktree utilities
│       ├── install.sh                       # Installer script
│       └── uninstall.sh                     # Uninstaller script
│
├── tools/
│   ├── host-evidence-contract.ts             # Manifest, aggregate evidence, scoring, and accounting owner
│   ├── host-evidence-direct-cli.ts           # Phase 3 Direct CLI callback receipt and invariance verifier
│   ├── host-evidence-receipts.ts             # Pure exact receipt parser, replay, admission, and derivation
│   ├── host-evidence-store.ts                # POSIX system-temp immutable run store and sealing boundary
│   ├── memory-backup.ts                      # Complete verified backup/restore bundle
│   └── memory-health.ts                      # Deterministic active-memory health gate
│
└── tests/                                   # Automated test harness
    ├── test-environment.ts                  # Disposable HOME/MemFS fixture
    ├── run-test-suite.ts                    # Integration scenario runner and report generator
    ├── test-memory-backup.ts                # Backup integrity and path-containment tests
    ├── layered-memory.test.ts               # Projection, migration, rollback, curation, and lock cases
    ├── shared-memory.test.ts                # Opt-in shared communication adapter and proposal cases
    ├── mahiro-pi-memory.test.ts             # Tiered v2 MemFS, MCP tools, reflection, and Palace render cases
    ├── contract-ledger.test.ts              # Contract ledger, snapshot, evaluation, and verdict cases
    ├── dream-reflector.test.ts              # Pure reflection prompt, schema, and planner regressions
    ├── dream-reflection.test.ts             # Dream v2 state, backoff, and proposal regressions
    ├── dream-reflection-phase4.test.ts      # Reservation, schedule, and envelope boundary regressions
    ├── execution-continuity.test.ts         # Disposable Stage 0 mission/lifecycle and C1-C5 fixtures
    ├── execution-continuity-stage1.test.ts  # Stage 1 root safety, scoring, fingerprint, and finalization guards
    ├── host-evidence.test.ts                 # Phase 1 manifest, aggregate evidence, and scorer contract
    ├── host-evidence-lifecycle.test.ts       # Pure receipt parsing, replay, lifecycle, and derivation cases
    ├── host-evidence-store.test.ts           # Immutable system-temp persistence, seal, and tamper cases
    ├── host-evidence-direct-cli.test.ts      # Phase 3 Direct CLI callback receipt and invariance cases
    ├── tool-guard.test.ts                    # Atomic gate, malformed/bundled, and protected-target regressions
    ├── material-claim-review.test.ts         # Packet binding, counterexample, freshness, and exit-code regressions
    ├── support/
    │   ├── host-evidence-fixtures.ts         # Frozen Phase 1 manifest/evidence fixtures
    │   ├── host-evidence-fake-transport.ts   # Offline deterministic transport with zero live capabilities
    │   ├── execution-continuity-state.ts    # Persisted schema, budgets, evidence, and terminal decisions
    │   ├── execution-continuity-harness.ts  # Closed dispatcher, lock, fingerprint, and disposable roots
    │   └── execution-continuity-fixtures.ts # Fixed C1-C5 defects, probes, repairs, and outcomes
    └── unit-coverage.test.ts                # Focused engine unit cases
```

The repository root `scripts/execution-continuity-stage1.ts` creates, scores, and removes only
prefix-bound disposable Stage 1 Git fixtures under the system temporary directory. It is test and
evidence tooling, not a production supervisor.
