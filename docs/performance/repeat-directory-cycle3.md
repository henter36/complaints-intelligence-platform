# Repeat complainant aggregation — performance cycle

## Scope and invariants

Baseline: `337aab8b5df3a1f6852e75fa91d9fb66607f29c3` (merged PR #86).
Independent of the still-open analytical-correctness PR #85.

- Page, search and person-detail calls request only people rows, sharing the same row builder, thresholds, ordering and classification counts with the summary.
- The bulk PDF builds the directory and all facility sections from one grouped dataset instead of grouping the same records twice. Its query, filter and final section ordering are unchanged.
- Per-person name selection retains only the latest nonempty candidate using the existing date/id tie-break, including stable last-scan behavior on exact ties.
- Date bounds, month counts and recent activity use a linear scan; evidence IDs retain their existing order and cap without allocating an unbounded second array.
- Apply the existing person type thresholds before constructing rejected rows; normalize each facility membership's first recorded region only once.
- No schema, authentication, identity disclosure, permission, report format, priority threshold or complaint-data changes.

## Measurement

Node 24, synthetic rows only, no database or network in the measured portion.
Both versions imported in one process; one warm-up plus five measured runs per case,
alternating the execution order and explicitly collecting garbage before each timed call.
Reports include computation of the facility export sections, but not PDF rendering itself.
Time below is median wall-clock milliseconds, not a production latency promise.

Each of the four cases uses 100,000 input complaints. The mixed dataset has 20,000
people (five rows per person); the concentrated dataset has 250 people (400 rows
per person). The fixture uses 75 candidate facility labels, five regions, 12
classifications, 12 calendar months, missing identity/name/classification values,
technical duplicates, and some cross-facility memberships. The selective filter
is minComplaints=3, minDistinctTypes=2 and sameTypeOnly=true; it intentionally
rejects all people in the mixed fixture but retains the 250 concentrated people.

| Scenario | Directory before → after | People-only before → after | Bulk export before → after |
| --- | ---: | ---: | ---: |
| Mixed, default | 509 → 296 | 477 → 236 | 766 → 538 |
| Mixed, selective | 389 → 173 | 468 → 123 | 593 → 193 |
| Concentrated, default | 307 → 116 | 350 → 101 | 703 → 122 |
| Concentrated, selective | 339 → 108 | 296 → 90 | 588 → 120 |

For each case the SHA-256 of the serialized **entire directory and every facility
section** was identical to the baseline; the new people-only output also matched
the old directory people list. The figures measure CPU aggregation, not the live
database fetch, browser latency, report file write, or user-visible end-to-end
speed. The number of complaint queries is not reduced; prior no-N+1 behavior is
preserved.

## Regression coverage

- Specialized people and combined export paths produce the same outputs as the
  existing directory/facility entry points for default, same-type, minimum types,
  combined filters and the internal one-complaint detail threshold.
- Explicit expected counts, name, period span and ordered 50-ID evidence cap for
  a 64-complaint cross-facility person; empty-scope behavior.
- The existing real SQLite fixture and PDF/people integration tests remain the
  end-to-end check for query count, filters, totals, paging, sorting and export.
- No actual complaint data was read or copied; deployment-specific performance
  still needs measurement on an authorized local dataset.
