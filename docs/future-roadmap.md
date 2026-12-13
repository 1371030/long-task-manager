# Future Roadmap

English | [简体中文](future-roadmap.zh-CN.md)

This document describes the evolution of Long Task Manager after the MVP. Sections marked delivered describe implemented capabilities; later phases remain proposals without a fixed schedule.

## Long-Term Architecture

The long-term direction is organized around three layers:

```text
Planning and Strategy Engine
            ↓
Execution and State Management
            ↓
Data and Knowledge Foundation
```

### Planning and Strategy Engine

The planning layer should translate long-term goals into executable, reviewable structures.

Potential capabilities:

- Independent Work Breakdown Structure (WBS) planning trees (delivered in v0.3)
- Milestones with explicit criteria and node-derived status (delivered in v0.3)
- Time estimation based on historical execution data (delivered in v0.4)
- Project and feeding buffers for absorbing schedule variance (delivered in v0.4)
- Priority recalculation after review and progress feedback

### Execution and State Management

The execution layer should turn plans into durable actions while preserving human control and recoverability.

Potential capabilities:

- Periodic recursive reviews that compare the original goal with current progress
- Resource-aware scheduling and bottleneck warnings
- Parallelism recommendations based on dependencies, capacity, and rework probability
- Approval gates for high-impact transitions
- Explainable recommendations instead of opaque automatic reprioritization

### Data and Knowledge Foundation

The foundation should make execution history useful for future planning.

Potential capabilities:

- Planned versus actual duration for tasks and steps
- Resource calendars and skill profiles
- Delay reasons, review outcomes, and rework history
- Project-level memory and retrospective records
- Health, risk, and buffer-consumption metrics

## Proposed Evolution

### v0.2 — Recursive Reviews and Progress Variance (delivered)

**Goal:** Close the first feedback loop from execution history back into planning.

Delivered scope:

- Manually created task progress reviews with a user-entered expected percentage
- Canonical actual-progress snapshots and `ahead`, `on_track`, or `behind` classification using a ±5-point threshold
- Deterministic evidence and suggestions derived from step and run history
- Recursive history through `previous_review_id`
- One explicit `keep_plan` or `adjust_plan` decision per review
- Timeline and task-log audit events

The first release intentionally does not schedule reviews, estimate time, call an LLM for analysis, or automatically apply suggestions. Those require additional planning, scheduling, and approval semantics.

### v0.3 — WBS Task Trees and Milestones (delivered)

**Goal:** Add a multi-level planning structure without extending or changing the executable Step graph.

Delivered scope:

- Independent WBS nodes with stable depth-first ordering and optional unique links to execution Tasks
- Milestone titles and criteria with read-only status derived from the owning node
- Deterministic direct-child roll-up that excludes inactive, archived, cancelled, and non-reportable work
- Same-root acyclic dependencies, blocked-state derivation, and longest unfinished dependency-chain hints
- Immutable draft proposals for child and dependency changes, with one-time approve/reject decisions and root-version conflict checks
- Separate APIs, task-detail UI, timeline events, SQLite migration support, and regression coverage

This release intentionally does not add estimates, deadlines, resource scheduling, automatic reordering, LLM critical-path reasoning, or cross-root dependencies.

### v0.4 — Time Estimates and Project Buffers (delivered)

**Goal:** Make schedule variance visible and manageable instead of hiding it in fixed due dates.

Delivered scope:

- Explicit normalized estimate categories and accepted-only historical evidence with a minimum of three samples
- Nearest-rank p20/median/p80 historical estimates and manual immutable three-point revisions with manual precedence
- Decimal-hour input persisted as integer milliseconds and PERT expected duration
- Approved selected-mainline actual duration with hierarchy-aware Task/Step deduplication
- A separate duration-weighted main chain while the existing node-count `critical_path` remains unchanged
- RSS project and feeding buffers with explicit unavailable, zero-buffer, and consumption semantics
- Read-only estimate retrieval that creates no event and never mutates execution or WBS structure

This release intentionally does not add deadlines, calendars, resource scheduling, automatic reordering, LLM critical-path reasoning, or cross-root dependencies. Estimates remain explainable guidance and do not silently override commitments.

### v0.5 — Resource Calendars, Skills, and Bottlenecks

**Goal:** Match work to suitable capacity rather than assigning every task to whoever appears idle.

Delivered scope:

- Explicit planning-resource labels with default and UTC ISO-week capacity
- Skill and proficiency profiles on resources and active atomic WBS work
- Explicit weekly node/resource planned-hour allocations
- Cross-root workload and utilization summaries
- Explainable overload, missing-capacity, unassigned-work, and skill-gap warnings

**Principle:** The first slice provides visibility and recommendations only. It does not infer person-hours from duration estimates, promise completion dates, or automatically reassign work.

### v0.6 — Parallelism and Rework Decisions

**Goal:** Help users choose between fully parallel and partially serialized execution.

Potential scope:

- Dependency-aware parallelism analysis
- Capacity-aware completion-time estimates
- Rework-probability signals
- Comparison of parallel and serialized plans
- Human-approved changes to execution strategy

This phase builds on the current parallel step variants and comparison groups rather than replacing them.

### v0.7 — Progress Heatmaps and Risk Observability

**Goal:** Make long-running work understandable at a glance.

The first slice adds a read-only task-detail overview of blocked dependencies, milestones, project buffer, weekly capacity warnings, and the latest manual review. Missing data is identified as unavailable; no delay is inferred without due dates. Heatmaps and trends below remain potential scope.

Potential scope:

- Milestone health indicators
- Risk and delay heatmaps
- Step, task, and project trend views
- Buffer and workload visualizations
- Explainable status transitions and recommended next actions

The UI should show why an item is healthy, at risk, or delayed rather than relying on color alone.

### v0.8 — Focus Workspace

**Goal:** Support individual execution without turning the system into a notification-heavy productivity suite.

The first slice adds an optional focus mode in the task workflow. It follows the current step, reuses its existing controls, and keeps other steps needing review or recovery visible. It does not change workflow state.

Potential scope:

- A focused execution workspace for the active step
- Optional focus timers or Pomodoro-style sessions
- Suppression of non-urgent in-app notifications
- Clear boundaries between focus state and workflow state

Focus features should remain optional and should never hide urgent approval, failure, or security events.

## Hard Rules and Soft Guidance

The system should combine enforceable workflow rules with explainable recommendations.

### Hard rules

- Approval requirements for defined transitions
- Dependency constraints
- Valid task, step, and run state transitions
- Preservation of historical runs and decisions
- Safety boundaries for external execution integrations

### Soft guidance

- Time and resource estimates
- Bottleneck warnings
- Priority suggestions
- Recursive review reminders
- Parallelism and rework recommendations

Recommendations should expose their inputs and reasoning so a person can accept, modify, or reject them.

## Non-Goals

This roadmap does not promise immediate support for:

- Claude execution or generic CLI-agent execution
- Unrestricted shell execution
- Multi-tenant identity and authorization
- Billing
- A full enterprise project-management suite
- Opaque autonomous reprioritization

The current implementation remains the source of truth for supported behavior. Future roadmap items should be promoted into an implemented scope only after their data model, API behavior, safety boundaries, tests, and user experience are defined.
