import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { complianceBadgeClasses, complianceLabel, evaluateEmployeeCompliance } from "@/lib/erp/employees";
import { DetailTabs } from "@/app/erp/components/DetailTabs";
import { ContractSigningSection } from "@/app/erp/components/ContractSigningSection";
import { CollapsibleSection } from "@/app/erp/components/CollapsibleSection";
import { maskAccountNumber } from "@/lib/erp/maskAccountNumber";
import { EmployeeProfileEditor } from "./EmployeeProfileEditor";
import { EmployeeDocumentsSection } from "./EmployeeDocumentsSection";
import { EmployeeInfoLinkSection } from "./EmployeeInfoLinkSection";
import { EmployeeClockLinkSection } from "./EmployeeClockLinkSection";
import { EmployeeBankAccountSection } from "./EmployeeBankAccountSection";
import { EmployeeSsnSection } from "./EmployeeSsnSection";
import { EmployeeLaborSection } from "./EmployeeLaborSection";
import { TimeOffSection, type TimeOffRow } from "@/app/erp/components/TimeOffSection";
import { PAID_TIME_OFF_DAYS_PER_YEAR, erpRoleForEmail, timeOffReviewBlock } from "@/lib/erp/timeOff";
import { ConvertToContractorButton } from "./ConvertToContractorButton";
import { LABOR_PAGE_SIZE } from "./laborPagination";
import { loadEmployeeJanitorialLabor } from "@/lib/erp/employeeJanitorialLabor";
import { getErpAuth, canEditPayInfo, canEditEmployeeCompensation, canViewSsn, canManageJanitorial } from "@/lib/erpAuth";
import { commissionSettingOn, type EmployeeCommissionSetting } from "@/lib/erp/employeeCommission";
import { HEALTH_SHARE_SETTING_KEY, parseHealthSharePct } from "@/lib/erp/healthCost";
import { loadPayrollRules } from "@/lib/erp/payrollRulesServer";
import { valueOn } from "@/lib/erp/datedSettings";
import { todayEasternKey } from "@/lib/erp/dates";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ id: string }> };

function parseRequiredDocuments(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

export default async function EmployeeDetailPage({ params }: PageProps) {
  const { id } = await params;
  const auth = await getErpAuth();
  const canSeePay = canEditPayInfo(auth?.role ?? "EMPLOYEE");
  const canEditCompensation = canEditEmployeeCompensation(auth?.role ?? "EMPLOYEE");
  const canSeeSsn = canViewSsn(auth?.role ?? "EMPLOYEE");
  const canManageClockLink = canManageJanitorial(auth?.role ?? "EMPLOYEE");
  const employee = await prisma.employee.findUnique({
    where: { id },
    include: {
      documents: { orderBy: [{ expiresAt: "asc" }, { createdAt: "desc" }] },
      contracts: { orderBy: { createdAt: "asc" } },
      backgroundCheckEvents: { orderBy: { createdAt: "desc" } },
      timeOff: { orderBy: { startDate: "desc" } },
      contractor: { select: { id: true } },
      payRates: { orderBy: { effectiveFrom: "desc" } },
      commissionSettings: { orderBy: { effectiveFrom: "asc" } },
      healthCoverages: { orderBy: { startDate: "desc" } },
    },
  });
  if (!employee) notFound();
  const commissionSetting = commissionSettingOn(
    employee.commissionSettings.map((setting) => ({
      effectiveFrom: setting.effectiveFrom.toISOString().slice(0, 10),
      commissionEligible: setting.commissionEligible,
      commissionRateBps: setting.commissionRateBps,
    })) satisfies EmployeeCommissionSetting[],
    todayEasternKey(),
    employee.commissionEligible,
  );

  // Health insurance, view only here (changed on Payroll > gear > Health
  // insurance). Only for viewers who can see pay.
  const healthSharePct = canSeePay
    ? parseHealthSharePct((await prisma.appSetting.findUnique({ where: { key: HEALTH_SHARE_SETTING_KEY } }))?.value)
    : 0;
  const healthTodayKey = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const healthRows = canSeePay ? employee.healthCoverages : [];
  const currentHealth = healthRows.find(
    (c) => c.startDate.toISOString().slice(0, 10) <= healthTodayKey && (!c.endDate || c.endDate.toISOString().slice(0, 10) >= healthTodayKey),
  );
  const healthMoney = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const healthDate = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const timeOffReviewBlockForViewer = auth
    ? timeOffReviewBlock(auth, { email: employee.email, erpRole: await erpRoleForEmail(employee.email) })
    : "Sign in to review time off.";

  // Their janitorial schedule (current and upcoming weekly shifts), shown
  // read-only on the profile: the calendar is the only place pay hours come from.
  const todayLabel = new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" })}T00:00:00.000Z`);
  const janitorialPatterns = employee.isJanitorialContract
    ? await prisma.janitorialShiftPattern.findMany({
        where: { employeeId: employee.id, OR: [{ effectiveUntil: null }, { effectiveUntil: { gte: todayLabel } }] },
        orderBy: [{ effectiveFrom: "asc" }, { startTime: "asc" }],
        select: {
          id: true,
          daysOfWeek: true,
          startTime: true,
          endTime: true,
          effectiveFrom: true,
          recurringContractId: true,
          recurringContract: { select: { building: { select: { name: true } } } },
        },
      })
    : [];

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://sueep.com";
  const resendConfigured = Boolean(process.env.RESEND_API_KEY);

  const requiredDocuments = parseRequiredDocuments(employee.requiredDocuments);
  const compliance = evaluateEmployeeCompliance(employee.status, requiredDocuments, employee.documents);

  // Collapsed-by-default status lines for the Personal & Documents cards —
  // see CollapsibleSection. Anything empty/needing attention defaults open,
  // everything else stays collapsed so the tab is scannable instead of a
  // wall of always-expanded forms.
  const hasAnySelfReportedInfo = Boolean(employee.address || employee.dateOfBirth || employee.ssn || employee.bankAccountNumber);
  const infoLinkExpired = employee.infoTokenExpiry ? employee.infoTokenExpiry < new Date() : true;
  const infoLinkStatus = hasAnySelfReportedInfo
    ? "Info collected"
    : employee.infoToken && !infoLinkExpired
      ? "Link sent, not yet completed"
      : "Not sent yet";
  const infoLinkTone = hasAnySelfReportedInfo ? "complete" : employee.infoToken && !infoLinkExpired ? "neutral" : "empty";

  const documentsStatus = `${complianceLabel(compliance)} · ${employee.documents.length} document${employee.documents.length === 1 ? "" : "s"}`;
  const documentsTone = compliance === "COMPLIANT" ? "complete" : compliance === "NON_COMPLIANT" ? "warning" : "neutral";

  const ssnStatus = employee.ssn ? "On file" : "Not set";
  const ssnTone = employee.ssn ? "complete" : "empty";

  const bankStatus = employee.bankAccountNumber
    ? `${employee.bankAccountType === "savings" ? "Savings" : "Checking"} · ${maskAccountNumber(employee.bankAccountNumber)}`
    : "Not set";
  const bankTone = employee.bankAccountNumber ? "complete" : "empty";

  const [initialLaborEntries, initialChangeOrderEntries, laborProjectGroups, changeOrderProjectRows, janitorialLabor] =
    await Promise.all([
      prisma.laborEntry.findMany({
        where: { employeeId: employee.id },
        orderBy: [{ workDate: "desc" }, { createdAt: "desc" }],
        take: LABOR_PAGE_SIZE + 1,
        select: {
          id: true,
          projectId: true,
          workDate: true,
          createdAt: true,
          role: true,
          hours: true,
          hourlyRateCents: true,
          taskDescription: true,
          project: { select: { jobTitle: true } },
        },
      }),
      prisma.projectChangeOrderLaborer.findMany({
        where: { employeeId: employee.id },
        orderBy: [{ workDate: "desc" }, { createdAt: "desc" }],
        take: LABOR_PAGE_SIZE + 1,
        select: {
          id: true,
          workDate: true,
          createdAt: true,
          role: true,
          hours: true,
          hourlyRateCents: true,
          taskDescription: true,
          changeOrder: { select: { title: true, project: { select: { id: true, jobTitle: true } } } },
        },
      }),
      prisma.laborEntry.groupBy({ by: ["projectId"], where: { employeeId: employee.id } }),
      prisma.projectChangeOrderLaborer.findMany({
        where: { employeeId: employee.id },
        select: { changeOrder: { select: { projectId: true } } },
        distinct: ["changeOrderId"],
      }),
      loadEmployeeJanitorialLabor(employee.id),
    ]);
  const laborProjectIds = new Set([
    ...laborProjectGroups.map((g) => g.projectId),
    ...changeOrderProjectRows.map((r) => r.changeOrder.projectId),
  ]);
  const laborProjects = laborProjectIds.size
    ? await prisma.project.findMany({
        where: { id: { in: Array.from(laborProjectIds) } },
        select: { id: true, jobTitle: true },
        orderBy: { jobTitle: "asc" },
      })
    : [];
  const combinedLaborEntries = [
    ...initialLaborEntries.map((e) => ({
      id: e.id,
      source: "PROJECT" as "PROJECT" | "CHANGE_ORDER" | "JANITORIAL",
      projectId: e.projectId,
      projectTitle: e.project.jobTitle,
      changeOrderTitle: null as string | null,
      workDate: e.workDate,
      createdAt: e.createdAt,
      role: e.role,
      hours: e.hours,
      hourlyRateCents: e.hourlyRateCents,
      taskDescription: e.taskDescription,
    })),
    ...initialChangeOrderEntries.map((e) => ({
      id: e.id,
      source: "CHANGE_ORDER" as const,
      projectId: e.changeOrder.project.id,
      projectTitle: e.changeOrder.project.jobTitle,
      changeOrderTitle: e.changeOrder.title,
      workDate: e.workDate,
      createdAt: e.createdAt,
      role: e.role,
      hours: e.hours,
      hourlyRateCents: e.hourlyRateCents,
      taskDescription: e.taskDescription,
    })),
    // Worked janitorial shifts. projectId holds the contract id here; the
    // list links those rows to the contract instead of a project.
    ...janitorialLabor.map((e) => ({
      id: e.id,
      source: "JANITORIAL" as const,
      projectId: e.contractId,
      projectTitle: e.buildingName,
      changeOrderTitle: null as string | null,
      workDate: e.workDate,
      createdAt: e.workDate,
      role: null as string | null,
      hours: e.hours,
      hourlyRateCents: e.hourlyRateCents,
      taskDescription: e.taskDescription,
    })),
  ].sort((a, b) => {
    const diff = b.workDate.getTime() - a.workDate.getTime();
    return diff !== 0 ? diff : b.createdAt.getTime() - a.createdAt.getTime();
  });
  const initialLaborHasMore = combinedLaborEntries.length > LABOR_PAGE_SIZE;
  const laborEntryRows = combinedLaborEntries.slice(0, LABOR_PAGE_SIZE).map((e) => ({
    id: e.id,
    source: e.source,
    projectId: e.projectId,
    projectTitle: e.projectTitle,
    changeOrderTitle: e.changeOrderTitle,
    workDate: e.workDate.toISOString(),
    role: e.role,
    hours: e.hours,
    // Zeroed (not just visually hidden) when the viewer can't see pay info —
    // canSeePay only gates the Rate/Cost columns in EmployeeLaborSection's
    // JSX, it doesn't stop the real value from being serialized into the
    // page's props otherwise. Same reasoning as the initial prop above.
    hourlyRateCents: canSeePay ? e.hourlyRateCents : 0,
    taskDescription: e.taskDescription,
  }));

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <Link href="/erp/employees" className="text-xs text-pink-600 hover:underline">
            ← Employees
          </Link>
          <h1 className="mt-2 text-2xl font-semibold text-gray-900">
            {employee.firstName} {employee.lastName}
          </h1>
          <p className="mt-1 text-sm text-gray-500">General employee profile, compliance status, and documentation.</p>
          <div className="mt-3">
            <span className={`inline-flex rounded-full px-2 py-0.5 text-xs ${complianceBadgeClasses(compliance)}`}>
              {complianceLabel(compliance)}
            </span>
          </div>
        </div>
        <ConvertToContractorButton
          employeeId={employee.id}
          fullName={`${employee.firstName} ${employee.lastName}`.trim()}
          existingContractorId={employee.contractor?.id ?? null}
        />
      </div>

      <DetailTabs tabs={[
        {
          label: "General Info",
          content: (
            <div className="space-y-4">
            <EmployeeProfileEditor
              employeeId={employee.id}
              yearHours={valueOn((await loadPayrollRules()).yearHours, todayEasternKey())}
              canSeePay={canSeePay}
              canEditCompensation={canEditCompensation}
              payHistory={canSeePay ? employee.payRates.map((r) => ({
                effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10),
                payType: r.payType,
                hourlyPayCents: r.hourlyPayCents,
                annualSalaryCents: r.annualSalaryCents,
                isOffshore: r.isOffshore,
                offshoreMonthlyRateCents: r.offshoreMonthlyRateCents,
              })) : []}
              initial={{
                firstName: employee.firstName,
                lastName: employee.lastName,
                email: employee.email,
                phone: employee.phone,
                language: employee.language,
                address: employee.address,
                dateOfBirth: employee.dateOfBirth,
                role: employee.role,
                payType: employee.payType,
                // Stripped to null (not just visually hidden) when the
                // viewer can't see pay info — canSeePay only controls
                // whether EmployeeProfileEditor renders these fields, it
                // doesn't stop them from being serialized into the page's
                // props otherwise, so the real values would still ship to
                // a SUPERVISOR/ESTIMATION/EMPLOYEE-role browser even with
                // the fields hidden.
                hourlyPayCents: canSeePay ? employee.hourlyPayCents : null,
                annualSalaryCents: canSeePay ? employee.annualSalaryCents : null,
                status: employee.status,
                statusSource: employee.statusSource,
                statusChangedAt: employee.statusChangedAt ? employee.statusChangedAt.toISOString() : null,
                hireDate: employee.hireDate ? employee.hireDate.toISOString() : null,
                notes: employee.notes,
                isOffshore: employee.isOffshore,
                offshoreMonthlyRateCents: canSeePay ? employee.offshoreMonthlyRateCents : null,
                isJanitorialContract: employee.isJanitorialContract,
                onAdpPayroll: employee.onAdpPayroll,
                commissionEligible: commissionSetting.commissionEligible,
                commissionRateBps: commissionSetting.commissionRateBps,
              }}
              janitorialSchedule={janitorialPatterns.map((p) => ({
                id: p.id,
                contractId: p.recurringContractId,
                buildingName: p.recurringContract.building.name,
                daysOfWeek: p.daysOfWeek,
                startTime: p.startTime,
                endTime: p.endTime,
                startsOn: p.effectiveFrom > todayLabel ? p.effectiveFrom.toISOString().slice(0, 10) : null,
              }))}
            />
            {canSeePay && (
              <CollapsibleSection
                title="Health insurance"
                status={currentHealth ? `${healthMoney(currentHealth.monthlyPremiumCents)}/mo` : healthRows.length ? "Not covered now" : "Not on the plan"}
                tone={currentHealth ? "complete" : "neutral"}
              >
                <div className="space-y-3 px-4 pb-4 text-sm">
                  {currentHealth ? (
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <p className="text-xs text-gray-500">Monthly premium</p>
                        <p className="font-semibold tabular-nums text-gray-900">{healthMoney(currentHealth.monthlyPremiumCents)}</p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-500">Sueep pays ({healthSharePct}%)</p>
                        <p className="font-semibold tabular-nums text-gray-900">{healthMoney(Math.round((currentHealth.monthlyPremiumCents * healthSharePct) / 100))}</p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-500">They pay ({100 - healthSharePct}%)</p>
                        <p className="font-semibold tabular-nums text-gray-900">{healthMoney(currentHealth.monthlyPremiumCents - Math.round((currentHealth.monthlyPremiumCents * healthSharePct) / 100))}</p>
                      </div>
                    </div>
                  ) : (
                    <p className="text-gray-500">Not covered by the company health plan right now.</p>
                  )}
                  {healthRows.length > 0 ? (
                    <ul className="divide-y divide-gray-100 rounded-md border border-gray-200 bg-white">
                      {healthRows.map((c) => (
                        <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-1.5">
                          <span className="text-gray-700">
                            From {healthDate(c.startDate)}{c.endDate ? ` to ${healthDate(c.endDate)}` : ""}
                          </span>
                          <span className="tabular-nums text-gray-900">{healthMoney(c.monthlyPremiumCents)}/mo</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <p className="text-xs text-gray-500">
                    To add, change or end coverage: <Link href="/erp/payroll" className="text-pink-600 hover:underline">Payroll</Link>, gear icon, Health insurance.
                  </p>
                </div>
              </CollapsibleSection>
            )}
            </div>
          ),
        },
        {
          label: "Personal & Documents",
          content: (
            <div className="space-y-4">
              {canManageClockLink && (
                <CollapsibleSection
                  title="Clock-in link"
                  status={employee.clockToken ? "Active" : "Not set up"}
                  tone={employee.clockToken ? "complete" : "neutral"}
                >
                  <EmployeeClockLinkSection
                    employeeId={employee.id}
                    firstName={employee.firstName}
                    email={employee.email}
                    // Only sent to roles that manage janitorial: the link is the janitor's credential.
                    initialUrl={employee.clockToken ? `${siteUrl}/clock/${employee.clockToken}` : null}
                    createdAt={employee.clockTokenCreatedAt?.toISOString() ?? null}
                  />
                </CollapsibleSection>
              )}

              <CollapsibleSection title="Info form link" status={infoLinkStatus} tone={infoLinkTone} defaultOpen={infoLinkTone === "empty"}>
                <EmployeeInfoLinkSection
                  id={employee.id}
                  email={employee.email}
                  infoToken={employee.infoToken}
                  infoTokenExpiry={employee.infoTokenExpiry?.toISOString() ?? null}
                  resendConfigured={resendConfigured}
                  siteUrl={siteUrl}
                />
              </CollapsibleSection>

              <CollapsibleSection title="Documents & Background Check" status={documentsStatus} tone={documentsTone} defaultOpen={documentsTone === "warning"}>
                <EmployeeDocumentsSection
                  employeeId={employee.id}
                  initialRequiredDocuments={requiredDocuments}
                  initialBackgroundCheckStatus={(employee.backgroundCheckStatus ?? "NOT_DONE") as "PASSED" | "FAILED" | "PENDING" | "NOT_DONE"}
                  initialBackgroundCheckedAt={employee.backgroundCheckedAt ? employee.backgroundCheckedAt.toISOString() : null}
                  initialBackgroundCheckExpiresAt={employee.backgroundCheckExpiresAt ? employee.backgroundCheckExpiresAt.toISOString() : null}
                  initialBackgroundCheckProvider={employee.backgroundCheckProvider}
                  initialBackgroundCheckNotes={employee.backgroundCheckNotes}
                  initialBackgroundCheckConsentAt={employee.backgroundCheckConsentAt ? employee.backgroundCheckConsentAt.toISOString() : null}
                  initialBackgroundCheckEvents={employee.backgroundCheckEvents.map((e) => ({
                    id: e.id,
                    createdAt: e.createdAt.toISOString(),
                    previousStatus: e.previousStatus,
                    newStatus: e.newStatus,
                    changedBy: e.changedBy,
                  }))}
                  initialDocuments={employee.documents.map((d) => ({
                    id: d.id,
                    documentType: d.documentType,
                    title: d.title,
                    issuedAt: d.issuedAt ? d.issuedAt.toISOString() : null,
                    expiresAt: d.expiresAt ? d.expiresAt.toISOString() : null,
                    fileUrl: d.fileUrl,
                    notes: d.notes,
                  }))}
                />
              </CollapsibleSection>

              {canSeeSsn && (
                <CollapsibleSection title="Social Security Number" status={ssnStatus} tone={ssnTone} defaultOpen={ssnTone === "empty"}>
                  <EmployeeSsnSection employeeId={employee.id} hasSsn={!!employee.ssn} />
                </CollapsibleSection>
              )}
              {canSeePay && (
                <CollapsibleSection title="Bank Account Info" status={bankStatus} tone={bankTone} defaultOpen={bankTone === "empty"}>
                  <EmployeeBankAccountSection
                    employeeId={employee.id}
                    initial={{
                      bankAccountType: employee.bankAccountType,
                      bankAccountNumber: employee.bankAccountNumber,
                      bankRoutingNumber: employee.bankRoutingNumber,
                    }}
                  />
                </CollapsibleSection>
              )}
            </div>
          ),
        },
        {
          label: "Time Off",
          content: (
            <TimeOffSection
              kind="employee"
              personId={employee.id}
              reviewBlock={timeOffReviewBlockForViewer}
              isAdmin={auth?.role === "ADMIN"}
              paidDayLimit={PAID_TIME_OFF_DAYS_PER_YEAR}
              initialTimeOff={employee.timeOff.map((t) => ({
                id: t.id,
                startDate: t.startDate.toISOString(),
                endDate: t.endDate.toISOString(),
                type: t.type as TimeOffRow["type"],
                notes: t.notes,
                status: t.status as TimeOffRow["status"],
                requestedBy: t.requestedBy,
                reviewedBy: t.reviewedBy,
                reviewNote: t.reviewNote,
                limitOverride: t.limitOverride as TimeOffRow["limitOverride"],
                unpaidDays: t.unpaidDays,
              }))}
            />
          ),
        },
        {
          label: "Labor",
          content: (
            <EmployeeLaborSection
              employeeName={`${employee.firstName} ${employee.lastName}`.trim()}
              employeeId={employee.id}
              canSeePay={canSeePay}
              initialEntries={laborEntryRows}
              initialHasMore={initialLaborHasMore}
              projectOptions={laborProjects}
            />
          ),
        },
        {
          label: "Signing",
          content: (
            <ContractSigningSection
              apiBasePath={`/api/erp/employees/${employee.id}`}
              initialContracts={employee.contracts.map((c) => ({
                id: c.id,
                contractPdfFilename: c.contractPdfFilename,
                docusealTemplateId: c.docusealTemplateId,
                signingStatus: c.signingStatus,
                signerEmail: c.signerEmail,
                docusealSubmissionId: c.docusealSubmissionId,
                signedAt: c.signedAt?.toISOString() ?? null,
                signedDocumentUrl: c.signedDocumentUrl,
              }))}
            />
          ),
        },
      ]} />
    </div>
  );
}
