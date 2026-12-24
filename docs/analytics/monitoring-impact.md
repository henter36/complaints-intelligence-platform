# Monitoring and descriptive intervention measurement

The **المتابعة وقياس الأثر** screen is separate from complaint status management.
Open it from the sidebar or from a finding that supplies both a facility and
classification. The latter preselects the two scope fields; it never creates a
case automatically. The measurement intentionally covers all complaints in
that facility/classification, not person, wing, channel, or other finding filters.

- Cases reference existing registered facilities and classifications. Scope is
  immutable after creation; archive and create a new case for a different scope.
- A case may be registered before an intervention. Its title, action, action
  date, reference, notes, and confirmed coverage can be edited with optimistic
  version checks. Archive is reversible; no complaints are written or deleted.
- Input dates are UTC calendar days, matching the shared complaint-list date
  rule. The action day is excluded. Select 7, 14 or 30 days. There are three
  equal baseline windows and six equal follow-up windows.
- The user explicitly confirms continuous data coverage. A calendar window
  ending today/future, outside the confirmed range, or extending past a
  facility's closure cannot be measured. Missing coverage is null, never zero.
  The system cannot independently verify complete imports, so the confirmation
  is an operational assertion, not proof.
- SQL counts reuse the complaint query builder (effective complaint date, with
  receivedAt as fallback; non-deleted rows; facility normalized key; classification).
  Complaint status is irrelevant. At most nine count queries for a selected
  case inside one transaction; paged case lists do not calculate every case.
  Period links open the same cohort in the complaint explorer.
- Relative change compares the latest consecutive complete after-window with
  the mean of all three complete baseline windows. No percentage when that
  mean is zero. Missing baseline or a gap in follow-up blocks classification.
  A minimum of nine baseline complaints, a 20% relative and two-complaint
  absolute decline are required for the last three consecutive after-windows
  to be labeled sustained decline. A return to baseline or above after a
  material decline is a descriptive relapse; fewer than three post-windows
  otherwise yield an early signal. See IMPACT_SETTINGS for thresholds.
- Results are live recomputations of the current database, not immutable
  historical snapshots; classification corrections, late imports, and actual
  population/contact-channel changes can alter comparability. They do not prove
  causality. No population denominator or control group is claimed.
- Selected-case PDF uses the same detail result, local RTL fonts, explicit
  missing-coverage labels, and pagination. Current authentication and export
  permissions are unchanged. No complainant identities are fetched by this unit.
- The additive migration creates only MonitoringCase. Restrict deletes
  of referenced facility/classification rows; the destructive local demo seed
  now refuses to run at all if monitoring records exist. Use a fresh DB for seed.
  Existing backup/restore copies the SQLite database including this table.
- Audit captures creation/update actor, IDs, version, archive status and
  measurement-date changes without copying free-text notes into logs. The
  free-text fields are current records, not a full historical event journal.

## Acceptance

Synthetic SQLite tests exercise effective-date boundaries, omitted intervention
day, deleted and unrelated rows, closed status, missing coverage, genuine zero,
partial facility closure, drillthrough, persistence, stale versions, archive,
audit, seed protection, and PDF generation. Unit tests cover the thresholds,
zero denominator, leap day, and incomplete/nonconsecutive windows.
No real complaint data is used. Production adoption requires an authorized local
review of the selected scope and confirmation of actual import coverage.

## Leadership dashboard (phase 2)

The default monitoring view is now **لوحة قياس أثر المعالجات**, with the existing
registry still available. The region/facility, 7/14/30-day window and
current/archived filters persist in the page URL. Region/facility rows narrow
the scope; case rows open the actual record and preserve the original
period-specific complaint drillthrough. The case-only outcome selector does
not change the global summary or full-scope PDF export.

- Count *monitoring cases*, not underlying complaints, in every summary,
  because several case records may reference overlapping cohort windows. Case
  outcome categories are mutually exclusive. The attention total combines
  relapse, increase and no clear sustained change. Pending includes early
  signals, low volume, missing baseline, missing intervention and incomplete
  follow-up, not evidence of improvement. The number of regions excludes the
  unspecified-region bucket, which remains visible in the table.
- Region / facility rankings show numbers of monitored cases requiring
  attention; the optional decline view ranks by number of sustained-decline
  cases and then their share of judged cases. These are not rankings of
  whole-facility performance, rates per population, or causal effects.
- The selected-case view and dashboard reuse the same period builder, shared
  complaint predicate and impact evaluator. Dashboard measurement groups by
  normalized facility, classification and recorded date; null recorded dates
  use a separate received-date aggregation. Up to 25 unique cohort envelopes
  per batch and two grouped queries per batch, rather than nine queries per
  record. Date-only count buckets are reused across overlapping cases.
- Dashboard and PDF share a single loader in a read transaction. Both are live
  calculations, so an intervening data correction can change a later export.
  Export intentionally covers all outcomes and full selected scope, not just
  the current on-screen page or the case-table outcome filter.
- Up to 1,000 matching monitoring cases per request. A larger scope fails
  explicitly with its available filter options; there is no silent truncation
  or partial ranking. The user can narrow by region, facility or duration.
- Landscape Arabic PDF includes region results, facility results, up to ten
  sites with sustained-decline cases, and all selected case results. It wraps
  long cells, repeats section/table headings across pages and numbers pages.
  No new DB migration, complaint-writing logic or export permissions.
