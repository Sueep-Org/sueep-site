import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getErpAuth, canEditScheduleNotes } from "@/lib/erpAuth";

export async function POST(req: Request) {
  const auth = await getErpAuth();
  if (!auth || !canEditScheduleNotes(auth.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const changeOrderId = String(body.changeOrderId || "").trim();
  const dateRaw = String(body.date || "").trim();
  if (!changeOrderId || !dateRaw) return NextResponse.json({ error: "changeOrderId and date are required" }, { status: 400 });
  const date = new Date(`${dateRaw}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return NextResponse.json({ error: "Invalid date" }, { status: 400 });

  const changeOrder = await prisma.projectChangeOrder.findUnique({ where: { id: changeOrderId }, select: { id: true } });
  if (!changeOrder) return NextResponse.json({ error: "Change order not found" }, { status: 404 });

  const [currentUser, employee] = await Promise.all([
    prisma.erpUser.findUnique({ where: { firebaseUid: auth.uid }, select: { id: true } }),
    prisma.employee.findFirst({ where: { email: { equals: auth.email, mode: "insensitive" } }, select: { firstName: true, lastName: true } }),
  ]);
  const noteUpdatedByName = employee ? `${employee.firstName} ${employee.lastName}`.trim() : auth.email;

  const data = {
    dayNote: typeof body.dayNote === "string" ? body.dayNote.trim() || null : undefined,
    internalNote: typeof body.internalNote === "string" ? body.internalNote.trim() || null : undefined,
    externalNote: typeof body.externalNote === "string" ? body.externalNote.trim() || null : undefined,
    noteUpdatedAt: new Date(),
    noteUpdatedByUserId: currentUser?.id ?? null,
    noteUpdatedByName,
  };

  const existing = await prisma.changeOrderDayAssignment.findUnique({
    where: { changeOrderId_date: { changeOrderId, date } },
  });
  const assignment = existing
    ? await prisma.changeOrderDayAssignment.update({ where: { id: existing.id }, data })
    : await prisma.changeOrderDayAssignment.create({ data: { changeOrderId, date, ...data } });

  return NextResponse.json(assignment, { status: 200 });
}
