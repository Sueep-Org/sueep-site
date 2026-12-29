CREATE TABLE "EmployeeCommissionSetting" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "employeeId" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "commissionEligible" BOOLEAN NOT NULL DEFAULT false,
    "commissionRateBps" INTEGER,
    "changedBy" TEXT,
    CONSTRAINT "EmployeeCommissionSetting_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmployeeCommissionSetting_employeeId_effectiveFrom_key"
    ON "EmployeeCommissionSetting"("employeeId", "effectiveFrom");

CREATE INDEX "EmployeeCommissionSetting_employeeId_idx"
    ON "EmployeeCommissionSetting"("employeeId");

ALTER TABLE "EmployeeCommissionSetting"
    ADD CONSTRAINT "EmployeeCommissionSetting_employeeId_fkey"
    FOREIGN KEY ("employeeId") REFERENCES "Employee"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "EmployeeCommissionSetting" (
    "id", "createdAt", "updatedAt", "employeeId", "effectiveFrom", "commissionEligible", "commissionRateBps", "changedBy"
)
SELECT
    md5('employee-commission-baseline:' || employee."id"),
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP,
    employee."id",
    COALESCE(employee."hireDate", employee."createdAt")::date::timestamp,
    employee."commissionEligible",
    NULL,
    NULL
FROM "Employee" AS employee;