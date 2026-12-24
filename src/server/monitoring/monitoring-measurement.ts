import { FacilityStatus } from "@prisma/client";
import { buildImpactPeriods, dayText, type ImpactPeriod } from "@/lib/monitoring/impact-analysis";
import type { MonitoringCase } from "@/lib/monitoring/monitoring-contract";
import { buildComplaintWhere, parseComplaintQuery } from "@/server/complaints/complaint-query-service";

export function monitoringPeriods(record: MonitoringCase, facility: { status: FacilityStatus; closedAt: Date | null }, now: Date): ImpactPeriod[] {
  if (!record.interventionDate) return [];
  return buildImpactPeriods({
    interventionDate: record.interventionDate, periodDays: record.periodDays,
    coverageFrom: record.coverageFrom, coverageThrough: record.coverageThrough,
    facilityAvailable: facility.status === FacilityStatus.ACTIVE || facility.closedAt !== null,
    facilityClosedAt: facility.status === FacilityStatus.CLOSED ? facility.closedAt?.toISOString() ?? null : null,
    today: dayText(now),
  });
}

export function monitoringComplaintWhere(record: MonitoringCase, range?: Pick<ImpactPeriod, "from" | "to">) {
  return buildComplaintWhere(parseComplaintQuery(new URLSearchParams({
    facility: record.facility.name, classificationId: record.classificationId,
    ...(range ? { from: range.from, to: range.to } : {}),
  })));
}
