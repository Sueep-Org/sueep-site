ALTER TABLE "ProjectWorkerDayAssignment"
ADD COLUMN "dayAssignmentId" TEXT;

UPDATE "ProjectWorkerDayAssignment" AS worker
SET "dayAssignmentId" = assignment.id
FROM (
	SELECT "projectId", "date", MIN(id) AS id
	FROM "ProjectDayAssignment"
	GROUP BY "projectId", "date"
	HAVING COUNT(*) = 1
) AS assignment
WHERE worker."projectId" = assignment."projectId"
	AND worker."date" = assignment."date";

CREATE INDEX "ProjectWorkerDayAssignment_dayAssignmentId_idx"
ON "ProjectWorkerDayAssignment"("dayAssignmentId");

ALTER TABLE "ProjectWorkerDayAssignment"
ADD CONSTRAINT "ProjectWorkerDayAssignment_dayAssignmentId_fkey"
FOREIGN KEY ("dayAssignmentId") REFERENCES "ProjectDayAssignment"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "ProjectDayAssignment_projectId_date_key";

CREATE INDEX IF NOT EXISTS "ProjectDayAssignment_projectId_date_idx"
ON "ProjectDayAssignment"("projectId", "date");