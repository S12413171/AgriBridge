# AgriBridge Future Implementation Gaps

This is a list of work not completed by the repository stabilization audit. Existing demo screens or heuristic calculations do not count as production implementations.

## Product and intelligence

- Train, evaluate, version, monitor, and serve a real agricultural price-prediction model using verified datasets and transparent uncertainty.
- Implement computer-vision produce grading with documented model provenance, representative validation data, and human review.
- Build a retrieval-augmented assistant using Gemini only after defining source curation, grounding, privacy, abuse controls, and operational limits.
- Integrate production-grade live commodity/market and weather data with attribution, freshness indicators, caching, and outage behavior.
- Replace the current demand-forecasting and route heuristics with validated model/provider integrations where required. Clearly identify all demo outputs.

## Trust, traceability, and transactions

- Implement physical verification workflows with documented evidence, reviewer roles, appeal handling, and audit history.
- Add batch/lot-level traceability from farm harvest through order fulfilment, including schema, lifecycle rules, and access control.
- Integrate a blockchain audit layer only after transaction semantics, data minimization, key custody, correction/retention policy, and off-chain/on-chain boundaries are defined.
- Add buyer/seller reviews, dispute intake, evidence handling, resolution states, and abuse controls.
- Redesign and test order creation/status transitions as authenticated, authorization-checked, idempotent PostgreSQL transactions that atomically reserve/restore stock and write order records.
- Reconcile the UUID schema with demo seed identifiers; test RLS, auth-profile provisioning, and migration compatibility using disposable databases.

## Deployment and operations

- Replace client-provided IDs/local-only demo identity with request-bound authenticated server identity and enforce roles/ownership on every protected API operation.
- Validate all API request and response contracts; apply service timeouts, structured non-sensitive error handling, request limits, and observability.
- Define secrets management, environment separation, key rotation, database backup/recovery, dependency update policy, and deployment rollback procedures.
- Establish automated unit, integration, end-to-end, accessibility, and security regression testing, including isolated Supabase coverage.
- Configure production CORS, rate limiting, monitoring, alerting, privacy/retention policy, and incident response.
- Validate responsive/accessibility behavior across browsers and devices; resolve current lint errors/warnings.

## Explicitly not implemented or claimed complete

The audit did not add a price-prediction model, computer vision, RAG/Gemini, physical verification, batch-level traceability, blockchain audit integration, reviews/disputes, payment provider, or production deployment hardening.
