import { describe, expect, it } from "vitest";
import {
  detectMassComplaints,
  detectRepeatComplainants,
  type ComplainantRecord,
} from "./repeat-complainant";

function record(overrides: Partial<ComplainantRecord>): ComplainantRecord {
  return {
    complaintId: "c1",
    complainantIdentifier: "id-1",
    facility: "سجن أ",
    classificationId: "class-1",
    classificationName: "التغذية",
    subject: "شكوى تغذية",
    periodIndex: 0,
    isPotentialDuplicate: false,
    duplicateOfId: null,
    ...overrides,
  };
}

describe("detectRepeatComplainants", () => {
  it("flags the same person repeating the same classification across periods", () => {
    const records: ComplainantRecord[] = [
      record({ complaintId: "c1", periodIndex: 0 }),
      record({ complaintId: "c2", periodIndex: 1 }),
      record({ complaintId: "c3", periodIndex: 2 }),
    ];
    const summaries = detectRepeatComplainants(records, new Map([["سجن أ", 10]]));
    expect(summaries).toHaveLength(1);
    expect(summaries[0].repeatComplainantCount).toBe(1);
    expect(summaries[0].totalRepeatedComplaints).toBe(3);
    expect(summaries[0].maxPeriodsSpanned).toBe(3);
  });

  it("counts leading topics independently of the facility total and of duplicate display labels", () => {
    const entries = [
      // The same person repeats in both classifications; count them once per topic and once for the facility.
      record({ complaintId: "a1", periodIndex: 0 }),
      record({ complaintId: "a2", periodIndex: 1 }),
      record({ complaintId: "a3", periodIndex: 2 }),
      record({ complaintId: "a4", periodIndex: 0, complainantIdentifier: "id-2" }),
      record({ complaintId: "a5", periodIndex: 1, complainantIdentifier: "id-2" }),
      record({ complaintId: "b1", classificationId: "class-2", periodIndex: 0 }),
      record({ complaintId: "b2", classificationId: "class-2", periodIndex: 1 }),
      record({ complaintId: "single", periodIndex: 2, complainantIdentifier: "id-3" }),
      record({ complaintId: "duplicate", periodIndex: 2, isPotentialDuplicate: true }),
      record({ complaintId: "missing", periodIndex: 2, complainantIdentifier: null }),
    ];
    const [summary] = detectRepeatComplainants(entries, new Map([["سجن أ", 10]]));
    expect(summary).toMatchObject({ repeatComplainantCount: 2, totalRepeatedComplaints: 7 });
    expect(summary.topTopics).toEqual([
      { topicKey: "c:class-1", label: "التغذية", count: 5, distinctComplainants: 2 },
      { topicKey: "c:class-2", label: "التغذية", count: 2, distinctComplainants: 1 },
    ]);
  });

  it("does not count the same person complaining about different classifications as one repeat group", () => {
    const records: ComplainantRecord[] = [
      record({ complaintId: "c1", periodIndex: 0, classificationId: "class-1" }),
      record({ complaintId: "c2", periodIndex: 1, classificationId: "class-2", classificationName: "الاتصال" }),
    ];
    const summaries = detectRepeatComplainants(records, new Map([["سجن أ", 10]]));
    expect(summaries).toHaveLength(0);
  });

  it("does not treat complaints within the same period as a repeat (must span periods)", () => {
    const records: ComplainantRecord[] = [
      record({ complaintId: "c1", periodIndex: 0 }),
      record({ complaintId: "c2", periodIndex: 0 }),
    ];
    const summaries = detectRepeatComplainants(records, new Map([["سجن أ", 10]]));
    expect(summaries).toHaveLength(0);
  });

  it("excludes technical import duplicates from repeat detection", () => {
    const records: ComplainantRecord[] = [
      record({ complaintId: "c1", periodIndex: 0 }),
      record({ complaintId: "c2", periodIndex: 1, isPotentialDuplicate: true }),
      record({ complaintId: "c3", periodIndex: 2, duplicateOfId: "c1" }),
    ];
    const summaries = detectRepeatComplainants(records, new Map([["سجن أ", 10]]));
    expect(summaries).toHaveLength(0);
  });

  it("excludes records missing a complainant identifier (data quality gate)", () => {
    const records: ComplainantRecord[] = [
      record({ complaintId: "c1", periodIndex: 0, complainantIdentifier: null }),
      record({ complaintId: "c2", periodIndex: 1, complainantIdentifier: "" }),
    ];
    const summaries = detectRepeatComplainants(records, new Map([["سجن أ", 10]]));
    expect(summaries).toHaveLength(0);
  });

  it("groups by normalized subject text when classification is missing", () => {
    const records: ComplainantRecord[] = [
      record({ complaintId: "c1", periodIndex: 0, classificationId: null, subject: "تأخر الإفراج" }),
      record({ complaintId: "c2", periodIndex: 1, classificationId: null, subject: "  تأخر الإفراج  " }),
    ];
    const summaries = detectRepeatComplainants(records, new Map([["سجن أ", 10]]));
    expect(summaries).toHaveLength(1);
    expect(summaries[0].totalRepeatedComplaints).toBe(2);
  });

  it("applies Arabic normalization (alef/ya/ta-marbuta variants) when matching subjects", () => {
    const records: ComplainantRecord[] = [
      record({ complaintId: "c1", periodIndex: 0, classificationId: null, subject: "إجراءات الزياره" }),
      record({ complaintId: "c2", periodIndex: 1, classificationId: null, subject: "اجراءات الزيارة" }),
    ];
    const summaries = detectRepeatComplainants(records, new Map([["سجن أ", 10]]));
    expect(summaries).toHaveLength(1);
    expect(summaries[0].totalRepeatedComplaints).toBe(2);
  });
});

describe("detectMassComplaints", () => {
  it("distinguishes many distinct complainants (mass complaint) from one repeating person", () => {
    const records: ComplainantRecord[] = Array.from({ length: 6 }, (_, i) =>
      record({ complaintId: `c${i}`, complainantIdentifier: `id-${i}`, periodIndex: 0 })
    );
    const results = detectMassComplaints(records);
    expect(results).toHaveLength(1);
    expect(results[0].distinctComplainants).toBe(6);
  });

  it("keeps same-label classifications separate, counts unique identified people, and excludes duplicates", () => {
    const records = Array.from({ length: 5 }, (_, i) => record({
      complaintId: `a-${i}`, complainantIdentifier: `id-${i}`, periodIndex: 1,
    }));
    records.push(
      record({ complaintId: "extra", complainantIdentifier: "id-0", periodIndex: 1 }),
      record({ complaintId: "duplicate", complainantIdentifier: "id-6", periodIndex: 1, duplicateOfId: "a-0" }),
      record({ complaintId: "missing", complainantIdentifier: null, periodIndex: 1 }),
      record({ complaintId: "other", classificationId: "class-2", periodIndex: 0 }),
    );
    expect(detectMassComplaints(records)).toEqual([
      { facility: "سجن أ", topicKey: "c:class-1", topicLabel: "التغذية", periodIndex: 1,
        distinctComplainants: 5, totalComplaints: 6, previousPeriodDistinctComplainants: null },
    ]);
  });

  it("does not flag a single repeating complainant as a mass complaint", () => {
    const records: ComplainantRecord[] = [
      record({ complaintId: "c1", periodIndex: 0 }),
      record({ complaintId: "c2", periodIndex: 1 }),
      record({ complaintId: "c3", periodIndex: 2 }),
    ];
    const results = detectMassComplaints(records);
    expect(results).toHaveLength(0);
  });
});
