import { FacilityStatus, type Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { buildComplaintWhere, parseComplaintQuery } from "@/server/complaints/complaint-query-service";
import { writeAuditLog } from "@/server/audit/audit-log-service";
import { buildImpactPeriods, dayText, evaluateImpact } from "@/lib/monitoring/impact-analysis";
import {
  monitoringCreateSchema, monitoringUpdateSchema,
  type MonitoringCase, type MonitoringDetail, type MonitoringFields, type MonitoringList,
  type MonitoringOptions,
} from "@/lib/monitoring/monitoring-contract";

export class MonitoringError extends Error {
  constructor(readonly code: string, message: string, readonly status: number = 400) {
    super(message);
    this.name = "MonitoringError";
  }
}

const include = {
  facility: { select: { name: true, region: true, status: true, closedAt: true } },
  classification: { select: { nameAr: true, category: { select: { nameAr: true } } } },
} satisfies Prisma.MonitoringCaseInclude;
type RecordRow = Prisma.MonitoringCaseGetPayload<{ include: typeof include }>;
const asDay = (date: Date | null) => date ? dayText(date) : null;
const asDate = (day: string | null) => day ? new Date(day + "T00:00:00.000Z") : null;
const nullable = (text: string | null) => text?.trim() || null;

function serialize(row: RecordRow): MonitoringCase {
  return {
    id: row.id, facilityId: row.facilityId, classificationId: row.classificationId,
    facility: { name: row.facility.name, region: row.facility.region },
    classification: row.classification, title: row.title, intervention: row.intervention,
    interventionDate: asDay(row.interventionDate), reference: row.reference, notes: row.notes,
    periodDays: validatePeriodDays(row.periodDays), coverageFrom: asDay(row.coverageFrom),
    coverageThrough: asDay(row.coverageThrough), version: row.version, archived: row.archivedAt !== null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function validatePeriodDays(days: number): 7 | 14 | 30 {
  if (days === 7 || days === 14 || days === 30) return days;
  throw new MonitoringError("INVALID_STORED_PERIOD", "مدة القياس المحفوظة غير صالحة.", 500);
}

function validateFields(input: MonitoringFields, today: string) {
  if (Boolean(nullable(input.intervention)) !== Boolean(input.interventionDate)) {
    throw new MonitoringError("INTERVENTION_INCOMPLETE", "أدخل وصف التدخل وتاريخه معاً، أو اتركهما فارغين للمتابعة دون تدخل.");
  }
  if (input.interventionDate && (input.interventionDate > today || input.interventionDate < "2000-01-01")) {
    throw new MonitoringError("INVALID_INTERVENTION_DATE", "تاريخ التدخل يجب أن يكون فعلياً وغير مستقبلي.");
  }
  const { coverageFrom, coverageThrough } = input;
  if (Boolean(coverageFrom) !== Boolean(coverageThrough)) {
    throw new MonitoringError("COVERAGE_INCOMPLETE", "أدخل بداية ونهاية التغطية المؤكدة معاً، أو اتركهما فارغتين.");
  }
  if (coverageFrom && coverageThrough &&
      (coverageFrom < "2000-01-01" || coverageFrom > coverageThrough || coverageThrough >= today)) {
    throw new MonitoringError("INVALID_COVERAGE", "فترة التغطية يجب أن تكون مرتبة وتنتهي قبل اليوم.");
  }
}

function mutationFields(input: MonitoringFields) {
  validateFields(input, dayText(new Date()));
  return {
    title: input.title, intervention: nullable(input.intervention), interventionDate: asDate(input.interventionDate),
    reference: nullable(input.reference), notes: nullable(input.notes), periodDays: input.periodDays,
    coverageFrom: asDate(input.coverageFrom), coverageThrough: asDate(input.coverageThrough),
  };
}

const listSchema = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  facilityId: z.string().max(100).optional(),
  archived: z.enum(["true", "false"]).default("false"),
});
const PAGE_SIZE = 30;

export async function listMonitoringCases(params: URLSearchParams): Promise<MonitoringList> {
  const query = listSchema.parse(Object.fromEntries(params));
  const where: Prisma.MonitoringCaseWhereInput = {
    archivedAt: query.archived === "true" ? { not: null } : null,
    ...(query.facilityId ? { facilityId: query.facilityId } : {}),
  };
  const [rows, total] = await db.$transaction([
    db.monitoringCase.findMany({
      where, include, orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (query.page - 1) * PAGE_SIZE, take: PAGE_SIZE,
    }),
    db.monitoringCase.count({ where }),
  ]);
  return { records: rows.map(serialize), total, page: query.page, pageSize: PAGE_SIZE };
}

export async function getMonitoringOptions(): Promise<MonitoringOptions> {
  const [facilities, classifications] = await Promise.all([
    db.facility.findMany({
      where: { status: FacilityStatus.ACTIVE },
      select: { id: true, name: true, region: true },
      orderBy: [{ region: "asc" }, { name: "asc" }],
    }),
    db.classification.findMany({
      where: { isDeleted: false, isActive: true, category: { isDeleted: false, isActive: true } },
      select: { id: true, nameAr: true, category: { select: { nameAr: true } } },
      orderBy: [{ category: { displayOrder: "asc" } }, { displayOrder: "asc" }, { nameAr: "asc" }],
    }),
  ]);
  return { facilities, classifications };
}

async function validateScope(tx: Prisma.TransactionClient, facilityId: string, classificationId: string) {
  const [facility, classification] = await Promise.all([
    tx.facility.findFirst({ where: { id: facilityId, status: FacilityStatus.ACTIVE }, select: { id: true } }),
    tx.classification.findFirst({
      where: { id: classificationId, isActive: true, isDeleted: false, category: { isActive: true, isDeleted: false } },
      select: { id: true },
    }),
  ]);
  if (!facility || !classification) {
    throw new MonitoringError("INVALID_SCOPE", "اختر سجناً وتصنيفاً نشطين من القائمة.");
  }
}

export async function createMonitoringCase(payload: unknown, actor: string): Promise<MonitoringCase> {
  const input = monitoringCreateSchema.parse(payload);
  const data = mutationFields(input);
  return await db.$transaction(async tx => {
    await validateScope(tx, input.facilityId, input.classificationId);
    const row = await tx.monitoringCase.create({
      data: { ...data, facilityId: input.facilityId, classificationId: input.classificationId },
      include,
    });
    await writeAuditLog(tx, {
      action: "MONITORING_CASE_CREATED", entityType: "MonitoringCase", entityId: row.id, actor,
      metadata: { facilityId: row.facilityId, classificationId: row.classificationId, version: row.version },
    });
    return serialize(row);
  });
}

export async function updateMonitoringCase(id: string, payload: unknown, actor: string): Promise<MonitoringCase> {
  const input = monitoringUpdateSchema.parse(payload);
  const data = mutationFields(input);
  return await db.$transaction(async tx => {
    const current = await tx.monitoringCase.findUnique({ where: { id }, select: { archivedAt: true, version: true, periodDays: true, interventionDate: true, coverageFrom: true, coverageThrough: true } });
    if (!current) throw new MonitoringError("NOT_FOUND", "المتابعة غير موجودة.", 404);
    const updated = await tx.monitoringCase.updateMany({
      where: { id, version: input.version },
      data: { ...data, archivedAt: input.archived ? current.archivedAt ?? new Date() : null, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new MonitoringError("STALE_VERSION", "تم تعديل المتابعة. أعد تحميلها قبل الحفظ.", 409);
    const row = await tx.monitoringCase.findUniqueOrThrow({ where: { id }, include });
    await writeAuditLog(tx, {
      action: "MONITORING_CASE_UPDATED", entityType: "MonitoringCase", entityId: row.id, actor,
      metadata: {
        version: row.version, archived: input.archived,
        previousMeasurement: { periodDays: current.periodDays, interventionDate: asDay(current.interventionDate), coverageFrom: asDay(current.coverageFrom), coverageThrough: asDay(current.coverageThrough) },
        measurement: { periodDays: row.periodDays, interventionDate: asDay(row.interventionDate), coverageFrom: asDay(row.coverageFrom), coverageThrough: asDay(row.coverageThrough) },
      },
    });
    return serialize(row);
  });
}

/** At most nine indexed SQL counts for one selected case, never per complaint or list row. */
export async function getMonitoringDetail(id: string, now = new Date()): Promise<MonitoringDetail> {
  return await db.$transaction(async tx => {
    const row = await tx.monitoringCase.findUnique({ where: { id }, include });
    if (!row) throw new MonitoringError("NOT_FOUND", "المتابعة غير موجودة.", 404);
    const record = serialize(row);
    if (!record.interventionDate) return { record, impact: evaluateImpact([]) };
    const periods = buildImpactPeriods({
      interventionDate: record.interventionDate, periodDays: record.periodDays,
      coverageFrom: record.coverageFrom, coverageThrough: record.coverageThrough,
      // A legacy closed site with no closure date cannot establish comparable coverage.
      facilityAvailable: row.facility.status === FacilityStatus.ACTIVE || row.facility.closedAt !== null,
      facilityClosedAt: row.facility.status === FacilityStatus.CLOSED ? row.facility.closedAt?.toISOString() ?? null : null,
      today: dayText(now),
    });
    const measured = await Promise.all(periods.map(async period => {
      if (period.coverage !== "MEASURABLE") return period;
      const params = new URLSearchParams({
        facility: record.facility.name, classificationId: record.classificationId,
        from: period.from, to: period.to,
      });
      const count = await tx.complaint.count({ where: buildComplaintWhere(parseComplaintQuery(params)) });
      return { ...period, count };
    }));
    return { record, impact: evaluateImpact(measured) };
  });
}
