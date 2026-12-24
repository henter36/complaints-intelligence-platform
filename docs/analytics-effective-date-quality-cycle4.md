# Data quality cycle — effective complaint date

## Verified discrepancy

A complaint's analytical date is defined as its stored `complaintDate`, or its
stored `receivedAt` only if `complaintDate` is null. Report comparison, report
timeline and pattern analysis already use that definition. The central complaint
query had filtered only `complaintDate`: a dated request silently discarded
otherwise valid missing-complaintDate rows in complaint lists, KPI analytics,
operational analytics and repeat analysis.

A real, migrated temporary SQLite fixture (seven purely synthetic rows)
reproduced the discrepancy: the current report comparison counted 2 while the
complaint list counted 1. The two one-sided date range tests also failed before
the fix. This is not evidence of the extent of missing dates in live data.

## Change

- Central effective-date filter: `(complaintDate within range) OR
  (complaintDate IS NULL AND receivedAt within range)`, combined through AND.
  The start and inclusive end-day semantics, region/status and other filters,
  deleted-row exclusion and pagination still apply.
- Do not substitute receivedAt for a present but out-of-range complaintDate.
  Prevent double counting and respect exactly the exclusive midnight boundary.
- Validate ISO calendar prefixes before accepting JS Date parsing: impossible
  dates such as 2026-02-30 now fail validation rather than silently rolling into
  a different month. Valid leap dates and timezone offsets still work.
- No stored dates are generated, rewritten, or backfilled. Due-date, closure,
  SLA and freshness filter rules are unchanged. This change fixes cohort
  membership, not the existing SQL complaintDate-only ordering for mixed null
  and non-null dates. The latter remains a separate presentation concern.

## Verification

- New SQLite regression compares the report comparison, complaint list,
  current and previous KPI totals, operational total and repeat input rows.
  Current and previous each count 2 on the fixture; excluded next-day, deleted
  and other-region rows cannot leak into the current cohort.
- One-sided dates, same-day end boundary, valid/invalid date strings, query
  AND composition and existing report/repeat/operational integration tests.
- Before: the three new SQLite regression cases failed; after: all 207 focused
  tests (8 files) passed, TypeScript clean. Full CI is required before merge.
- The documented whitespace-padded categorical drilldown discrepancy is a
  separate cross-cutting issue and is not silently changed in this PR.
