# Portfolio visitor activity (local candidate)

POST /visitor-activity/record is a bounded, private signed relay from the
Veloura Vercel production function. Public clients must never know the separate
VISITOR_ACTIVITY_SECRET. Capture is unavailable unless VISITOR_ACTIVITY_ENABLED=true and the secret is configured; no raw network
header is trusted by Render. Verify signature and minimal fixed payload before
a DB write. Approved fields are UTC minute (not exact request time), coarse page category, referral label,
country or null, and network /24 or /48 or null. No identity, account,
checkout, query or full IP. Events are observations, not unique people.

GET /visitor-activity/admin uses the existing current-account verifying
RolesGuard with ADMIN role and no-store response. The latest 100 retained
observations are returned, not a full traffic ledger. While disabled, no visitor collection/index creation, reads or writes occur (retained historical buckets remain subject to TTL). Each UTC day has at most 500 accepted appends; atomic Mongo predicates also
cap 20/minute and 100/hour across instances with replay deduplication, expiring through a TTL index by
seven days; the TTL index is created lazily on the first authorized enabled write and failed initialization refuses the append. No new paid services. Server rejects attempts exceeding 20 per
minute per instance; public relay requests can still be automated and the
frontend also rate limits. No auto-polling or provider/model calls. Storage caps, timeouts, cold starts, privacy suppression and page navigation may drop observations.

Deploy together with the companion frontend only after release approval and
the CI reset. Keep both collection flags OFF. A separate admin-authenticated signed GET /visitor-activity/admin/relay can verify the shared-secret challenge while OFF without reading or writing Mongo or changing provider state. A successful probe demonstrates relay authentication only, not real metadata, DB activation or quota. Verify the TTL index on the new collection and real provider
header behavior using a non-sensitive synthetic check before enabling.
Never set provider credentials in tests. No production configuration
or migration executed in this candidate.

Local tests: npm test -- --runInBand (Mongo integration tests require the
guarded disposable loopback instance). See visitor-policy.spec.ts and
visitor-http.spec.ts for payload, quota and actual HTTP authorization tests.

Opt-in Mongo integration: only a newly created disposable loopback database
`mongodb://127.0.0.1:38174/veloura_visitor_isolated_v2_20261230` is accepted.
Set VISITOR_TEST_MONGO to this exact URI and run Jest with
`--runTestsByPath apps/veloura-api/src/components/visitor-activity/visitor-mongo-integration.spec.ts`.
CI also requires this test against its already-started disposable replica set on 127.0.0.1:27017/veloura_visitor_ci, with exact allowlisted URI. Verifies OFF leaves no collections, replay against the signed day, minute/hour/day concurrent caps, TTL index,
and no replay digest returned in admin. Never reuse a real database.
