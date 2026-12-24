CREATE TABLE "MonitoringCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "facilityId" TEXT NOT NULL,
    "classificationId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "intervention" TEXT,
    "interventionDate" DATETIME,
    "reference" TEXT,
    "notes" TEXT,
    "periodDays" INTEGER NOT NULL DEFAULT 14,
    "coverageFrom" DATETIME,
    "coverageThrough" DATETIME,
    "archivedAt" DATETIME,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MonitoringCase_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "Facility" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MonitoringCase_classificationId_fkey" FOREIGN KEY ("classificationId") REFERENCES "Classification" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "MonitoringCase_archivedAt_updatedAt_idx" ON "MonitoringCase"("archivedAt", "updatedAt");
CREATE INDEX "MonitoringCase_facilityId_classificationId_idx" ON "MonitoringCase"("facilityId", "classificationId");
CREATE INDEX "MonitoringCase_classificationId_idx" ON "MonitoringCase"("classificationId");
