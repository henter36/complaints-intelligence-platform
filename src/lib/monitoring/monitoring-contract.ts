import { z } from "zod";
import type { ImpactResult } from "./impact-analysis";

const optionalText = (max: number) => z.string().trim().max(max).nullable();
const date = z.iso.date().nullable();
const fields = {
  title: z.string().trim().min(1).max(180),
  intervention: optionalText(1200),
  interventionDate: date,
  reference: optionalText(120),
  notes: optionalText(1600),
  periodDays: z.union([z.literal(7), z.literal(14), z.literal(30)]),
  coverageFrom: date,
  coverageThrough: date,
};
export const monitoringCreateSchema = z.strictObject({
  ...fields, facilityId: z.string().min(1).max(100), classificationId: z.string().min(1).max(100),
});
export const monitoringUpdateSchema = z.strictObject({
  ...fields, version: z.number().int().positive(), archived: z.boolean(),
});
export type MonitoringFields = Pick<z.infer<typeof monitoringCreateSchema>, keyof typeof fields>;
export type MonitoringCase = MonitoringFields & {
  id: string;
  facilityId: string;
  classificationId: string;
  facility: { name: string; region: string | null };
  classification: { nameAr: string; category: { nameAr: string } };
  version: number;
  archived: boolean;
  updatedAt: string;
};
export type MonitoringDetail = { record: MonitoringCase; impact: ImpactResult };
export type MonitoringOptions = {
  facilities: { id: string; name: string; region: string | null }[];
  classifications: { id: string; nameAr: string; category: { nameAr: string } }[];
};
export type MonitoringList = { records: MonitoringCase[]; total: number; page: number; pageSize: number };
