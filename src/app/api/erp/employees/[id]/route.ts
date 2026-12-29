import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getErpAuth, canViewSsn, canEditEmployeeCompensation } from "@/lib/erpAuth";
import { recordPayChange, samePay, type PayValues } from "@/lib/erp/payRates";
import { todayEasternKey, parseDate } from "@/lib/erp/dates";
import { parseLang } from "@/lib/erp/language";
import { parseHourlyPayCents } from "@/lib/erp/money";
import { commissionSettingOn, parseCommissionRateBps } from "@/lib/erp/employeeCommission";

type Ctx = { params: Promise<{ id: string }> };

const STATUSES = ["ACTIVE", "INACTIVE"] as const;
const BACKGROUND_CHECK_STATUSES = ["PASSED", "FAILED", "PENDING", "NOT_DONE"] as const;

export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const employee = await prisma.employee.findUnique({
    where: { id },
    include: { documents: { orderBy: [{ expiresAt: "asc" }, { createdAt: "desc" }] } },
  });
  if (!employee) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // ssn is only ever exposed via the dedicated, role-gated reveal endpoint.
  const { ssn: _ssn, ...safeEmployee } = employee;
  return NextResponse.json(safeEmployee);
}

export async function PATCH(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const auth = await getErpAuth();
  const compensationFields = [
    "payType",
    "hourlyPay",
    "annualSalary",
    "isOffshore",
    "offshoreMonthlyRate",
    "isJanitorialContract",
    "onAdpPayroll",
    "commissionEligible",
    "commissionRatePercent",
    "commissionEffectiveFrom",
  ];
  if (
    compensationFields.some((field) => body[field] !== undefined) &&
    (!auth || !canEditEmployeeCompensation(auth.role))
  ) {
    return NextResponse.json({ error: "Only an Admin can change employee compensation." }, { status: 403 });
  }

  const existing = await prisma.employee.findUnique({
    where: { id },
    include: {
      commissionSettings: {
        orderBy: { effectiveFrom: "asc" },
        select: { effectiveFrom: true, commissionEligible: true, commissionRateBps: true },
      },
    },
  });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const data: Record<string, unknown> = {};
  if (body.firstName !== undefined) {
    const v = String(body.firstName || "").trim();
    if (!v) return NextResponse.json({ error: "firstName is required" }, { status: 400 });
    data.firstName = v;
  }
  if (body.lastName !== undefined) {
    const v = String(body.lastName || "").trim();
    if (!v) return NextResponse.json({ error: "lastName is required" }, { status: 400 });
    data.lastName = v;
  }
  if (body.email !== undefined) data.email = body.email ? String(body.email).trim().toLowerCase() : null;
  if (body.phone !== undefined) data.phone = body.phone ? String(body.phone).trim() : null;
  if (body.language !== undefined) data.language = parseLang(body.language);
  if (body.address !== undefined) data.address = body.address ? String(body.address).trim() : null;
  if (body.dateOfBirth !== undefined) data.dateOfBirth = body.dateOfBirth ? String(body.dateOfBirth).trim() : null;
  if (body.role !== undefined) data.role = body.role ? String(body.role).trim() : null;
  // Pay fields don't go straight onto the employee: they're saved as a dated
  // pay change (see recordPayChange below) so past periods keep their rate.
  const payPatch: Partial<PayValues> = {};
  if (body.payType !== undefined) {
    const pt = String(body.payType || "").toUpperCase();
    if (pt !== "HOURLY" && pt !== "SALARY") return NextResponse.json({ error: "Invalid payType" }, { status: 400 });
    payPatch.payType = pt;
  }
  if (body.hourlyPay !== undefined) {
    const cents = parseHourlyPayCents(body.hourlyPay);
    if (cents === undefined) return NextResponse.json({ error: "Invalid hourlyPay" }, { status: 400 });
    payPatch.hourlyPayCents = cents;
  }
  if (body.annualSalary !== undefined) {
    const cents = parseHourlyPayCents(body.annualSalary);
    if (cents === undefined) return NextResponse.json({ error: "Invalid annualSalary" }, { status: 400 });
    payPatch.annualSalaryCents = cents;
  }
  if (body.defaultProject !== undefined) data.defaultProject = body.defaultProject ? String(body.defaultProject).trim() : null;
  if (body.status !== undefined) {
    const statusRaw = String(body.status || "").toUpperCase();
    if (!STATUSES.includes(statusRaw as (typeof STATUSES)[number])) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    data.status = statusRaw;
    // A person editing this field via the profile form always counts as a
    // manual decision — even if they're just re-setting the same value the
    // inactivity cron already set (see employeeInactivity.ts) — so it stops
    // being eligible for auto-reactivation until a person changes it again.
    if (statusRaw !== existing.status || existing.statusSource !== "MANUAL") {
      data.statusSource = "MANUAL";
      data.statusChangedAt = new Date();
    }
  }
  if (body.hireDate !== undefined) {
    const d = parseDate(body.hireDate);
    if (d === undefined) return NextResponse.json({ error: "Invalid hireDate" }, { status: 400 });
    data.hireDate = d;
  }
  if (body.notes !== undefined) data.notes = body.notes ? String(body.notes).trim() : null;
  if (body.isOffshore !== undefined) payPatch.isOffshore = Boolean(body.isOffshore);
  if (body.offshoreMonthlyRate !== undefined) {
    const cents = parseHourlyPayCents(body.offshoreMonthlyRate);
    if (cents === undefined) return NextResponse.json({ error: "Invalid offshoreMonthlyRate" }, { status: 400 });
    payPatch.offshoreMonthlyRateCents = cents;
  }
  const currentPay: PayValues = {
    payType: existing.payType,
    hourlyPayCents: existing.hourlyPayCents,
    annualSalaryCents: existing.annualSalaryCents,
    isOffshore: existing.isOffshore,
    offshoreMonthlyRateCents: existing.offshoreMonthlyRateCents,
  };
  const nextPay: PayValues = { ...currentPay, ...payPatch };
  const payChanged = !samePay(currentPay, nextPay);
  const today = todayEasternKey();
  const commissionSettingRequested = body.commissionEligible !== undefined || body.commissionRatePercent !== undefined;
  const commissionRateBps = parseCommissionRateBps(body.commissionRatePercent);
  if (body.commissionRatePercent !== undefined && commissionRateBps === undefined) {
    return NextResponse.json({ error: "Commission percentage must be between 0 and 100, with up to two decimal places." }, { status: 400 });
  }
  if (body.commissionEligible !== undefined && typeof body.commissionEligible !== "boolean") {
    return NextResponse.json({ error: "Invalid commissionEligible" }, { status: 400 });
  }
  const commissionEffectiveFrom = body.commissionEffectiveFrom === undefined
    ? today
    : String(body.commissionEffectiveFrom).slice(0, 10);
  if (commissionSettingRequested) {
    const commissionDate = new Date(`${commissionEffectiveFrom}T00:00:00.000Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(commissionEffectiveFrom) ||
      Number.isNaN(commissionDate.getTime()) ||
      commissionDate.toISOString().slice(0, 10) !== commissionEffectiveFrom
    ) {
      return NextResponse.json({ error: "Invalid commission change date" }, { status: 400 });
    }
    if (commissionEffectiveFrom !== today) {
      return NextResponse.json({ error: "Commission changes take effect today and cannot be backdated." }, { status: 400 });
    }
  }
  const currentCommissionAtDate = commissionSettingOn(
    existing.commissionSettings.map((setting) => ({
      effectiveFrom: setting.effectiveFrom.toISOString().slice(0, 10),
      commissionEligible: setting.commissionEligible,
      commissionRateBps: setting.commissionRateBps,
    })),
    commissionEffectiveFrom,
    existing.commissionEligible,
  );
  const nextCommissionEligible = body.commissionEligible === undefined
    ? currentCommissionAtDate.commissionEligible
    : body.commissionEligible;
  const nextCommissionRateBps = body.commissionRatePercent === undefined
    ? currentCommissionAtDate.commissionRateBps
    : commissionRateBps ?? null;
  const commissionSettingChanged = commissionSettingRequested && (
    currentCommissionAtDate.commissionEligible !== nextCommissionEligible ||
    currentCommissionAtDate.commissionRateBps !== nextCommissionRateBps
  );
  let payEffectiveFrom = today;
  if (payChanged && body.payEffectiveFrom) {
    const key = String(body.payEffectiveFrom).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return NextResponse.json({ error: "Invalid pay change date" }, { status: 400 });
    if (key > today) return NextResponse.json({ error: "A pay change can't start in the future" }, { status: 400 });
    payEffectiveFrom = key;
  }
  if (body.isJanitorialContract !== undefined) data.isJanitorialContract = Boolean(body.isJanitorialContract);
  if (body.onAdpPayroll !== undefined) data.onAdpPayroll = Boolean(body.onAdpPayroll);
  if (body.bankAccountType !== undefined) data.bankAccountType = body.bankAccountType ? String(body.bankAccountType).trim() : null;
  if (body.bankAccountNumber !== undefined) data.bankAccountNumber = body.bankAccountNumber ? String(body.bankAccountNumber).trim() : null;
  if (body.bankRoutingNumber !== undefined) data.bankRoutingNumber = body.bankRoutingNumber ? String(body.bankRoutingNumber).trim() : null;
  if (body.ssn !== undefined) {
    if (!auth || !canViewSsn(auth.role)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    data.ssn = body.ssn ? String(body.ssn).trim() : null;
  }
  if (body.requiredDocuments !== undefined) {
    if (!Array.isArray(body.requiredDocuments)) {
      return NextResponse.json({ error: "requiredDocuments must be an array" }, { status: 400 });
    }
    data.requiredDocuments = (body.requiredDocuments as unknown[]).filter((v): v is string => typeof v === "string");
  }
  if (body.backgroundCheckStatus !== undefined) {
    const bcs = String(body.backgroundCheckStatus || "").toUpperCase();
    if (!BACKGROUND_CHECK_STATUSES.includes(bcs as (typeof BACKGROUND_CHECK_STATUSES)[number])) {
      return NextResponse.json({ error: "Invalid backgroundCheckStatus" }, { status: 400 });
    }
    data.backgroundCheckStatus = bcs;
  }
  if (body.backgroundCheckedAt !== undefined) {
    const d = parseDate(body.backgroundCheckedAt);
    if (d === undefined) return NextResponse.json({ error: "Invalid backgroundCheckedAt" }, { status: 400 });
    data.backgroundCheckedAt = d;
  }
  if (body.backgroundCheckExpiresAt !== undefined) {
    const d = parseDate(body.backgroundCheckExpiresAt);
    if (d === undefined) return NextResponse.json({ error: "Invalid backgroundCheckExpiresAt" }, { status: 400 });
    data.backgroundCheckExpiresAt = d;
  }
  if (body.backgroundCheckProvider !== undefined) {
    data.backgroundCheckProvider = body.backgroundCheckProvider ? String(body.backgroundCheckProvider).trim() : null;
  }
  if (body.backgroundCheckNotes !== undefined) {
    data.backgroundCheckNotes = body.backgroundCheckNotes ? String(body.backgroundCheckNotes).trim() : null;
  }
  if (body.backgroundCheckConsentAt !== undefined) {
    const d = parseDate(body.backgroundCheckConsentAt);
    if (d === undefined) return NextResponse.json({ error: "Invalid backgroundCheckConsentAt" }, { status: 400 });
    data.backgroundCheckConsentAt = d;
  }

  // Record a history event whenever the background check status actually changes,
  // so "when did this person get cleared" can be answered later without trusting
  // only the current snapshot.
  const statusChanged =
    typeof data.backgroundCheckStatus === "string" && data.backgroundCheckStatus !== existing.backgroundCheckStatus;

  try {
    const { employee, backgroundCheckEvent } = await prisma.$transaction(async (tx) => {
      let updated = await tx.employee.update({ where: { id }, data });
      if (payChanged) {
        await recordPayChange(tx, existing, nextPay, payEffectiveFrom, auth?.email ?? null);
        updated = await tx.employee.findUniqueOrThrow({ where: { id } });
      }
      if (commissionSettingChanged) {
        const effectiveFrom = new Date(`${commissionEffectiveFrom}T00:00:00.000Z`);
        await tx.employeeCommissionSetting.upsert({
          where: { employeeId_effectiveFrom: { employeeId: id, effectiveFrom } },
          create: {
            employeeId: id,
            effectiveFrom,
            commissionEligible: nextCommissionEligible,
            commissionRateBps: nextCommissionRateBps,
            changedBy: auth?.email ?? null,
          },
          update: {
            commissionEligible: nextCommissionEligible,
            commissionRateBps: nextCommissionRateBps,
            changedBy: auth?.email ?? null,
          },
        });
        const currentCommissionSetting = await tx.employeeCommissionSetting.findFirst({
          where: { employeeId: id, effectiveFrom: { lte: new Date(`${today}T00:00:00.000Z`) } },
          orderBy: { effectiveFrom: "desc" },
          select: { commissionEligible: true },
        });
        if (currentCommissionSetting && updated.commissionEligible !== currentCommissionSetting.commissionEligible) {
          updated = await tx.employee.update({
            where: { id },
            data: { commissionEligible: currentCommissionSetting.commissionEligible },
          });
        }
      }
      const event = statusChanged
        ? await tx.employeeBackgroundCheckEvent.create({
            data: {
              employeeId: id,
              previousStatus: existing.backgroundCheckStatus,
              newStatus: data.backgroundCheckStatus as string,
              changedBy: auth?.email ?? null,
            },
          })
        : null;
      return { employee: updated, backgroundCheckEvent: event };
    });
    const { ssn: _ssn, ...safeEmployee } = employee;
    return NextResponse.json({ ...safeEmployee, backgroundCheckEvent });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return NextResponse.json({ error: "Email already exists" }, { status: 409 });
    }
    console.error("PATCH /api/erp/employees/[id]", e);
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  try {
    await prisma.employee.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}
