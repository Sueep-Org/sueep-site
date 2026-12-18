ALTER TABLE "ProjectDayAssignment"
DROP CONSTRAINT IF EXISTS "ProjectDayAssignment_projectId_date_key";

DROP INDEX IF EXISTS "ProjectDayAssignment_projectId_date_key";

CREATE INDEX IF NOT EXISTS "ProjectDayAssignment_projectId_date_idx"
ON "ProjectDayAssignment"("projectId", "date");
