# Categorical drill-through consistency

Phase 4 recorded a real discrepancy: operational aggregate labels collapse
null/empty/whitespace-only values and trim nonempty values, whereas the
complaint query used exact stored strings. A dashboard count could therefore
include complaints that its linked list did not.

## Fix

- Use one shared categorical bucket key for `sourceOrigin`, `sourceStatus`,
  `sourceActionStatus` and `wingCode`. ECMAScript trim semantics apply equally
  to the aggregate and the drill-through, including tabs, nonbreaking spaces,
  em spaces and BOM. Internal whitespace and zero-width space are not changed.
- Resolve only selected dimensions within the existing noncategorical scope
  through SQL GROUP BY. The final Prisma predicate uses distinct matching raw
  values (and null where applicable), not complaint IDs. A nonexistent bucket
  matches zero records. The final query intersects every dimension with the
  other scope conditions before pagination and count.
- The ordinary no-category-filter path adds no database queries. A selected
  dimension adds one grouped lookup per cohort, at most four per cohort, never
  a query per complaint. For ordinary literal labels, a contains prefilter
  narrows candidate groups; the shared JS key makes the final exact decision.
- Complaint list/export, KPI, operational analytics and repeat directory/detail
  receive the resolved query. Report/pattern builders use the existing pure
  builder because their request contracts do not accept these dimensions.
- No schema migration, row rewrite, identity policy, or permission change.

## Verification

The old integration regression explicitly expected the linked list to miss
one padded row in four representable signals. It now requires exact equality.
Additional migrated SQLite data covers all four dimensions, multiple selected
dimensions, null/empty/Unicode whitespace, internal whitespace, nonexistent
keys, pagination, deleted records, region and current/previous date scopes.
Current KPI, operational, list and repeat input totals reconcile.

The grouped lookup and subsequent read follow existing request consistency
semantics; this does not introduce a cross-request transaction or a guarantee
against data changing between independent dashboard and drill-through requests.
