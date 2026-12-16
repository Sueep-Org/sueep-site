import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  getErpAuth,
  canEditScheduleNotes,
  canViewInternalScheduleNotes,
} from "@/lib/erpAuth";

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
  const assignmentId = String(body.assignmentId || "").trim();
  const dateRaw = String(body.date || "").trim();
  if (!changeOrderId || !assignmentId || !dateRaw) return NextResponse.json({ error: "changeOrderId, assignmentId and date are required" }, { status: 400 });
  const date = new Date(`${dateRaw}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return NextResponse.json({ error: "Invalid date" }, { status: 400 });

  const changeOrder = await prisma.projectChangeOrder.findUnique({ where: { id: changeOrderId }, select: { id: true } });
  if (!changeOrder) return NextResponse.json({ error: "Change order not found" }, { status: 404 });
  if (Object.hasOwn(body, "internalNote") && !canViewInternalScheduleNotes(auth.role)) {
    return NextResponse.json({ error: "Not allowed to edit internal notes" }, { status: 403 });
  }
  for (const field of ["dayNote", "internalNote", "externalNote"] as const) {
    if (Object.hasOwn(body, field) && typeof body[field] !== "string" && body[field] !== null) {
      return NextResponse.json({ error: `Invalid ${field}` }, { status: 400 });
    }
  }

  const [currentUser, employee] = await Promise.all([
    prisma.erpUser.findUnique({ where: { firebaseUid: auth.uid }, select: { id: true } }),
    prisma.employee.findFirst({ where: { email: { equals: auth.email, mode: "insensitive" } }, select: { firstName: true, lastName: true } }),
  ]);
  const noteUpdatedByName = employee ? `${employee.firstName} ${employee.lastName}`.trim() : auth.email;

  const noteValues = {
    ...(Object.hasOwn(body, "dayNote") ? { dayNote: typeof body.dayNote === "string" ? body.dayNote.trim() || null : null } : {}),
    ...(Object.hasOwn(body, "internalNote") ? { internalNote: typeof body.internalNote === "string" ? body.internalNote.trim() || null : null } : {}),
    ...(Object.hasOwn(body, "externalNote") ? { externalNote: typeof body.externalNote === "string" ? body.externalNote.trim() || null : null } : {}),
  };
  if (Object.keys(noteValues).length === 0) return NextResponse.json({ error: "At least one note field is required" }, { status: 400 });
  const existing = await prisma.changeOrderDayAssignment.findFirst({
    where: { id: assignmentId, changeOrderId, date },
    select: { id: true },
  });
  if (!existing) return NextResponse.json({ error: "Change order schedule assignment not found" }, { status: 404 });

  await prisma.changeOrderDayAssignment.update({
    where: { id: existing.id },
    data: {
      ...noteValues,
      noteUpdatedAt: new Date(),
      noteUpdatedByUserId: currentUser?.id ?? null,
      noteUpdatedByName,
    },
  });
  const assignment = await prisma.changeOrderDayAssignment.findUnique({
    where: { id: existing.id },
    select: { id: true, changeOrderId: true, date: true, dayNote: true, internalNote: true, externalNote: true },
  });
  if (!assignment || Object.entries(noteValues).some(([field, value]) => assignment[field as keyof typeof assignment] !== value)) {
    return NextResponse.json({ error: "Schedule notes could not be verified after saving" }, { status: 500 });
  }

  return NextResponse.json({ assignment }, { status: 200 });
}
