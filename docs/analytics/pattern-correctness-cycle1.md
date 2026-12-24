# Pattern correctness — cycle 1

This cycle changes only analytical calculation and report presentation. No database schema, import data, taxonomy, or closure/SLA rules change.

## Decision rules

- Six current periods and six previous periods, with one shared comparison context period. Repetition numerator, denominator and scoring use the same measurement window; repeat drillthrough covers the measurement window.
- A sustained decline is measured against the first value of the verified trailing decreasing run, not the earliest value of the wider window. The overall window rate is retained as context.
- The prior snapshot is evaluated by the same detectors and scoring as the current snapshot. Changes in priority and newly spreading classifications follow those actual snapshots. Spread identity uses the immutable classification id and all affected facilities.
- The organizational display limits apply **after** facility, region and classification scope. The V2 ranking/counts and sustained-improvement rows use uncapped server-side results; the public display list remains bounded for previously capped types.
- Department, category, priority, severity, channel and status constrain the row source consistently for the report and analytics engine; organizational comparison uses that same selected cohort. Status is the stored current status, not a reconstructed historical status.
- New sustained improvement is distinct from ongoing sustained improvement. Digest rows use facility × classification cases; V2’s conclusions and improvement table use all current sustained improvements.
- A wholly silent facility-period cannot prove zero complaints. A decline that depends on such a period is not presented as confirmed improvement; a quality warning records the uncertainty. A classification may reach zero while other complaints are recorded for the same site; this supports observation of the recorded decline, not proof of comprehensive reporting. The system does not currently store authoritative facility-period submission completeness, so actual source coverage remains an open governance requirement. No missing data is reconstructed.

## Verification

Regression cases cover the peak-before-decline baseline, pre-window repeat inflation, real comparison bands, newly spreading classifications, classification-filter identity, continuation of improvement, silent facility-periods, and scope-before-cap. The release should also pass the full CI and review the rendered V2 using a real authorized data snapshot before deployment.
