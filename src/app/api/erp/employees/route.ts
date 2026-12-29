import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { evaluateEmployeeCompliance } from "@/lib/erp/employees";
import { getErpAuth, canEditEmployeeCompensation } from "@/lib/erpAuth";
import { recordInitialPay } from "@/lib/erp/payRates";
import { parseDate } from "@/lib/erp/dates";
import { parseHourlyPayCents } from "@/lib/erp/money";

const STATUSES = ["ACTIVE", "INACTIVE"] as const;

export async function GET() {
  const employees = await prisma.employee.findMany({
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
    include: {
      documents: { orderBy: [{ expiresAt: "asc" }, { createdAt: "desc" }] },
    },
  });

  const rows = employees.map((e) => {
    const requiredDocs = Array.isArray(e.requiredDocuments)
      ? (e.requiredDocuments as unknown[]).filter((v): v is string => typeof v === "string")
      : [];
    return { ...e, compliance: evaluateEmployeeCompliance(e.status, requiredDocs, e.documents) };
  });
  return NextResponse.json(rows);
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const auth = await getErpAuth();
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const canSetInitialCompensation = canEditEmployeeCompensation(auth.role);

  const firstName = String(body.firstName || "").trim();
  const lastName = String(body.lastName || "").trim();
  if (!firstName || !lastName) {
    return NextResponse.json({ error: "firstName and lastName are required" }, { status: 400 });
  }

  const statusRaw = String(body.status || "ACTIVE").toUpperCase();
  const status = STATUSES.includes(statusRaw as (typeof STATUSES)[number]) ? statusRaw : "ACTIVE";

  // Same-name guard: email uniqueness (the P2002 catch below) only catches
  // duplicates when both profiles have an email on file. Name collisions
  // slip through otherwise (see the "Martha Rios" duplicate-profile issue),
  // so check for one explicitly and let the caller confirm before creating
  // a second profile for the same person.
  const confirmDuplicate = body.confirmDuplicate === true;
  if (!confirmDuplicate) {
    const existingByName = await prisma.employee.findFirst({
      where: { firstName: { equals: firstName, mode: "insensitive" }, lastName: { equals: lastName, mode: "insensitive" } },
      select: { id: true },
    });
    if (existingByName) {
      return NextResponse.json(
        { error: `An employee named ${firstName} ${lastName} already exists`, existingEmployeeId: existingByName.id, duplicateName: true },
        { status: 409 }
      );
    }
  }

  const hireDate = parseDate(body.hireDate);
  if (body.hireDate !== undefined && hireDate === undefined) {
    return NextResponse.json({ error: "Invalid hireDate" }, { status: 400 });
  }
  const payTypeRaw = canSetInitialCompensation ? String(body.payType || "HOURLY").toUpperCase() : "HOURLY";
  const payType = payTypeRaw === "SALARY" ? "SALARY" : "HOURLY";

  const hourlyPayCents = canSetInitialCompensation ? parseHourlyPayCents(body.hourlyPay) : null;
  if (canSetInitialCompensation && body.hourlyPay !== undefined && hourlyPayCents === undefined) {
    return NextResponse.json({ error: "Invalid hourlyPay" }, { status: 400 });
  }
  const annualSalaryCents = canSetInitialCompensation ? parseHourlyPayCents(body.annualSalary) : null;
  if (canSetInitialCompensation && body.annualSalary !== undefined && annualSalaryCents === undefined) {
    return NextResponse.json({ error: "Invalid annualSalary" }, { status: 400 });
  }
  const offshoreMonthlyRateCents = canSetInitialCompensation ? parseHourlyPayCents(body.offshoreMonthlyRate) : null;
  if (canSetInitialCompensation && body.offshoreMonthlyRate !== undefined && offshoreMonthlyRateCents === undefined) {
    return NextResponse.json({ error: "Invalid offshoreMonthlyRate" }, { status: 400 });
  }

  try {
    const employee = await prisma.$transaction(async (tx) => {
      const created = await tx.employee.create({
        data: {
          firstName,
          lastName,
          email: body.email ? String(body.email).trim().toLowerCase() : null,
          phone: body.phone ? String(body.phone).trim() : null,
          role: body.role ? String(body.role).trim() : null,
          payType,
          hourlyPayCents: hourlyPayCents ?? null,
          annualSalaryCents: annualSalaryCents ?? null,
          defaultProject: body.defaultProject ? String(body.defaultProject).trim() : null,
          status,
          hireDate: hireDate ?? null,
          notes: body.notes ? String(body.notes).trim() : null,
          isOffshore: canSetInitialCompensation && Boolean(body.isOffshore),
          offshoreMonthlyRateCents: offshoreMonthlyRateCents ?? null,
          isJanitorialContract: canSetInitialCompensation && Boolean(body.isJanitorialContract),
        },
      });
      // Starting pay, so it's on record before anyone changes it.
      await recordInitialPay(tx, created, auth?.email ?? null);
      await tx.employeeCommissionSetting.create({
        data: {
          employeeId: created.id,
          effectiveFrom: new Date(`${(hireDate ?? created.createdAt).toISOString().slice(0, 10)}T00:00:00.000Z`),
          commissionEligible: created.commissionEligible,
          commissionRateBps: null,
          changedBy: auth?.email ?? null,
        },
      });
      return created;
    });
    return NextResponse.json(employee);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return NextResponse.json({ error: "Email already exists" }, { status: 409 });
    }
    console.error("POST /api/erp/employees", e);
    return NextResponse.json({ error: "Create failed" }, { status: 500 });
  }
}
