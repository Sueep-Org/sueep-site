ALTER TABLE "ProjectDayAssignment"
ADD COLUMN "dayNote" TEXT,
ADD COLUMN "internalNote" TEXT,
ADD COLUMN "externalNote" TEXT;

ALTER TABLE "ChangeOrderDayAssignment"
ADD COLUMN "dayNote" TEXT,
ADD COLUMN "internalNote" TEXT,
ADD COLUMN "externalNote" TEXT;


ALTER TABLE "ProjectDayAssignment"
ADD COLUMN "noteUpdatedAt" TIMESTAMP(3),
ADD COLUMN "noteUpdatedByUserId" TEXT,
ADD COLUMN "noteUpdatedByName" TEXT;

ALTER TABLE "ChangeOrderDayAssignment"
ADD COLUMN "noteUpdatedAt" TIMESTAMP(3),
ADD COLUMN "noteUpdatedByUserId" TEXT,
ADD COLUMN "noteUpdatedByName" TEXT;

-- Deliberately no UPDATE of comment or dayNote. Existing comment values
-- remain unchanged because they have mixed historical coverage/portal meaning.
