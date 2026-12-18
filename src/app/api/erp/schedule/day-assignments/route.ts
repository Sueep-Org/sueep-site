import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { scheduleEditForbidden } from "@/lib/erp/scheduleAccess";
import { applyNextDaySurcharge } from "@/lib/erp/nextDaySurcharge";
import { prisma } from "@/lib/prisma";
import { dayKey } from "@/lib/erp/schedule";
import { computeSeriesDates, parseDatesList, SeriesDateRangeError } from "@/lib/erp/scheduleSeries";
import { formatTurnoverHoursBudgetText } from "@/lib/erp/turnoverHoursBudget";
import { isTurnoverScopeValue, parseCompletedScopeItems, turnoverScopeDisplayLabel } from "@/lib/erp/turnoverScope";
import { appUrl, batchDayInvites, notifyProjectCrew, scopeText, sendDayInvite, sendSubLeadInvite } from "@/lib/erp/scheduleInvites";
import { notifyProjectDayRequester, requesterFromBody } from "@/lib/erp/scheduleRequester";
import { joinSubPayVisit, saveSubPay, subPayFromBody, syncScheduleSubPay } from "@/lib/erp/subPay";
import { hasCalendarSubPay } from "@/lib/erp/projectSegments";
import { canEditScheduleNotes, canSeeFinancials, getErpAuth } from "@/lib/erpAuth";
import { changedScheduleNoteValues, type ScheduleNoteValues } from "@/lib/erp/scheduleNoteChanges";

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export async function POST(req: Request) {
  const forbidden = await scheduleEditForbidden();
  if (forbidden) return forbidden;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const projectId = String(body.projectId || "").trim();
  const assignmentId = String(body.assignmentId || "").trim() || null;
  const supervisorUserId = String(body.supervisorUserId || "").trim() || null;
  // Rare case: only the PM covers a day, no supervisor. Not synced onto
  // Project (unlike supervisorUserId below) and no calendar-invite email
  // goes out for it, calendar/day-assignment concept only.
  const projectManagerUserId = String(body.projectManagerUserId || "").trim() || null;
  // Same idea, but an outside Contractor covered the day instead of a
  // supervisor (e.g. a subcontractor running the site solo). Also not
  // synced onto Project. The sub does get a calendar invite (sendSubLeadInvite).
  const supervisorContractorId = String(body.supervisorContractorId || "").trim() || null;
  const dateRaw = String(body.date || "").trim();
  const comment = typeof body.comment === "string" && body.comment.trim() ? body.comment.trim() : null;
  // Staff-only note, never sent in invites. Left as is when not sent, so
  // callers that only move or copy a day don't wipe it.
  const dayNote = "dayNote" in body ? (typeof body.dayNote === "string" && body.dayNote.trim() ? body.dayNote.trim() : null) : undefined;
  const internalNote = "internalNote" in body ? (typeof body.internalNote === "string" && body.internalNote.trim() ? body.internalNote.trim() : null) : undefined;
  const externalNote = "externalNote" in body ? (typeof body.externalNote === "string" && body.externalNote.trim() ? body.externalNote.trim() : null) : undefined;
  const requestedNotes: ScheduleNoteValues = {
    ...(dayNote !== undefined ? { dayNote } : {}),
    ...(internalNote !== undefined ? { internalNote } : {}),
    ...(externalNote !== undefined ? { externalNote } : {}),
  };
  let noteAttribution: { noteUpdatedAt: Date; noteUpdatedByUserId: string | null; noteUpdatedByName: string } | null = null;
  // The client to tell once everyone confirms; left as is when not sent
  const requester = requesterFromBody(body);
  // The sub's pay on a turnover or post-con job (see subPay.ts); only roles that see prices can set it
  const subPayCents = subPayFromBody(body);
  // A drag sends the day it's moving from, so the moved day keeps that visit's pay
  const moveFromId = typeof body.moveFromId === "string" && body.moveFromId ? body.moveFromId : null;
  if (subPayCents !== undefined) {
    const auth = await getErpAuth();
    if (!auth || !canSeeFinancials(auth.role)) return NextResponse.json({ error: "Not allowed to set contractor pay" }, { status: 403 });
  }
  if (!projectId) return NextResponse.json({ error: "projectId is required" }, { status: 400 });

  // An explicit, possibly non-consecutive list of dates (the calendar's
  // "duplicate to more days" picker) takes priority over date/repeatUntil/
  // repeatDays below when present — date becomes just the earliest of them.
  const datesListRaw = Array.isArray(body.dates)
    ? body.dates.map((v) => String(v).trim()).filter(Boolean)
    : null;

  let date: Date;
  let explicitDatesList: Date[] | null = null;
  if (datesListRaw && datesListRaw.length > 0) {
    try {
      explicitDatesList = parseDatesList(datesListRaw);
    } catch (err) {
      if (err instanceof SeriesDateRangeError) return NextResponse.json({ error: err.message }, { status: 400 });
      throw err;
    }
    date = explicitDatesList[0]!;
  } else {
    if (!dateRaw) return NextResponse.json({ error: "date is required" }, { status: 400 });
    date = new Date(`${dateRaw}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime())) return NextResponse.json({ error: "Invalid date" }, { status: 400 });
  }

  let startTime: string | null = null;
  let endTime: string | null = null;
  if (body.startTime || body.endTime) {
    startTime = String(body.startTime || "").trim();
    endTime = String(body.endTime || "").trim();
    if (!TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
      return NextResponse.json({ error: "startTime and endTime must both be HH:MM" }, { status: 400 });
    }
    if (endTime <= startTime) {
      return NextResponse.json({ error: "endTime must be after startTime" }, { status: 400 });
    }
  }

  // A multi-day range, weekly repeat, or explicit (possibly non-consecutive)
  // date list — see ProjectScheduleSeries. All are absent for the plain
  // single-day assign, which keeps behaving exactly as it did before this
  // was added. repeatUntil/repeatDays on the series row are derived from
  // the explicit list (last date / distinct weekdays present) purely for
  // record-keeping and the calendar-invite text below — the real source of
  // truth for which days got a row is explicitDatesList itself.
  const repeatUntilRaw = String(body.repeatUntil || "").trim();
  const repeatDaysRaw = Array.isArray(body.repeatDays) ? body.repeatDays : null;
  let seriesDates: Date[] | null = null;
  let repeatUntil: Date | null = null;
  let repeatDays: number[] = [];
  if (explicitDatesList) {
    seriesDates = explicitDatesList;
    repeatUntil = explicitDatesList[explicitDatesList.length - 1]!;
    repeatDays = [...new Set(explicitDatesList.map((d) => d.getUTCDay()))].sort((a, b) => a - b);
  } else if (repeatUntilRaw || repeatDaysRaw) {
    if (!repeatUntilRaw) return NextResponse.json({ error: "repeatUntil is required when repeatDays is set" }, { status: 400 });
    if (!repeatDaysRaw || repeatDaysRaw.length === 0) {
      return NextResponse.json({ error: "repeatDays is required when repeatUntil is set" }, { status: 400 });
    }
    repeatUntil = new Date(`${repeatUntilRaw}T00:00:00.000Z`);
    if (Number.isNaN(repeatUntil.getTime())) return NextResponse.json({ error: "Invalid repeatUntil" }, { status: 400 });
    repeatDays = repeatDaysRaw.map((d) => Number(d));
    if (repeatDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      return NextResponse.json({ error: "repeatDays must be integers 0-6" }, { status: 400 });
    }
    try {
      seriesDates = computeSeriesDates(date, repeatUntil, repeatDays);
    } catch (err) {
      if (err instanceof SeriesDateRangeError) return NextResponse.json({ error: err.message }, { status: 400 });
      throw err;
    }
    if (seriesDates.length === 0) {
      return NextResponse.json({ error: "No dates in range match the selected weekdays" }, { status: 400 });
    }
  }

  const sovItemIds = Array.isArray(body.sovItemIds)
    ? [...new Set(body.sovItemIds.map((v) => String(v).trim()).filter(Boolean))]
    : [];
  const scopeItems = Array.isArray(body.scopeItems)
    ? [...new Set(body.scopeItems.map((v) => String(v).trim()).filter(isTurnoverScopeValue))]
    : [];
  const changeOrderIds = Array.isArray(body.changeOrderIds)
    ? [...new Set(body.changeOrderIds.map((v) => String(v).trim()).filter(Boolean))]
    : [];

  // A supervisor/PM/SOV/scope/CO/comment are all optional. A project can be
  // put on the calendar for a day with none of them set, just to hold the
  // day, and it renders the same as any other planned assignment (with a
  // "no supervisor assigned" warning on the chip). The only thing actually
  // required is a project and a date, both already validated above.

  const [project, supervisor, projectManager, supervisorContractor] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        jobTitle: true,
        segment: true,
        turnoverRequestId: true,
        contractValueCents: true,
        building: { select: { address: true } },
        workOrderRecord: { select: { siteAddress: true } },
        turnoverRequest: { select: { completedScopeItems: true, otherDescription: true } },
      },
    }),
    supervisorUserId ? prisma.erpUser.findUnique({ where: { id: supervisorUserId }, select: { id: true, email: true } }) : null,
    projectManagerUserId ? prisma.erpUser.findUnique({ where: { id: projectManagerUserId }, select: { id: true, email: true } }) : null,
    supervisorContractorId ? prisma.contractor.findUnique({ where: { id: supervisorContractorId }, select: { id: true } }) : null,
  ]);
  if (!project) return NextResponse.json({ error: "Project not found" }, { status: 404 });
  if (assignmentId && seriesDates) {
    return NextResponse.json({ error: "A specific assignment cannot be combined with a date range" }, { status: 400 });
  }
  const existingAssignment = assignmentId
    ? await prisma.projectDayAssignment.findFirst({
        where: { id: assignmentId, projectId },
        select: {
          id: true,
          date: true,
          supervisorContractorId: true,
          requesterEmail: true,
          dayNote: true,
          internalNote: true,
          externalNote: true,
        },
      })
    : null;
  if (assignmentId && !existingAssignment) {
    return NextResponse.json({ error: "Schedule assignment not found" }, { status: 404 });
  }
  const assignmentsOnTargetDate = await prisma.projectDayAssignment.findMany({
    where: { projectId, date },
    select: { id: true },
  });
  if (supervisorUserId && !supervisor) return NextResponse.json({ error: "Supervisor not found" }, { status: 404 });
  if (projectManagerUserId && !projectManager) return NextResponse.json({ error: "PM not found" }, { status: 404 });
  if (supervisorContractorId && !supervisorContractor) return NextResponse.json({ error: "Contractor not found" }, { status: 404 });

  // Also doubles as the source for the SOV item descriptions used in the
  // invite's "Scope:" line below, so this fetches the full rows rather than
  // just a count.
  let sovDescriptions: string[] = [];
  if (sovItemIds.length > 0) {
    const found = await prisma.projectSOVItem.findMany({
      where: { id: { in: sovItemIds }, sov: { projectId } },
      select: { description: true },
    });
    if (found.length !== sovItemIds.length) return NextResponse.json({ error: "SOV item not found" }, { status: 404 });
    sovDescriptions = found.map((s) => s.description);
  }
  if (changeOrderIds.length > 0) {
    const found = await prisma.projectChangeOrder.count({ where: { id: { in: changeOrderIds }, projectId } });
    if (found !== changeOrderIds.length) return NextResponse.json({ error: "Change order not found" }, { status: 404 });
  }
  // "Other" reads as whatever was typed in for the unit, in errors and in
  // the invites/notifications below.
  const scopeLabel = (v: string) => turnoverScopeDisplayLabel(v, project.turnoverRequest?.otherDescription);

  // A scope item already marked complete (see /projects/[id]/scope-items)
  // can't be put back on the calendar, that's the whole point of marking it
  // done. Checked server-side too, not just filtered out of the picker.
  if (scopeItems.length > 0 && project.turnoverRequest) {
    const completed = parseCompletedScopeItems(project.turnoverRequest.completedScopeItems);
    const blocked = scopeItems.filter((s) => completed.includes(s));
    if (blocked.length > 0) {
      return NextResponse.json(
        { error: `${blocked.map(scopeLabel).join(", ")} already marked complete, can't be scheduled` },
        { status: 400 }
      );
    }
  }

  // Building.address has far broader coverage than the work-order siteAddress
  // (most projects are linked to a Building), so prefer it and fall back.
  const location = project.building?.address || project.workOrderRecord?.siteAddress || undefined;
  // What this day's work actually is, shown as visible text (not just
  // buried in the .ics) on both the supervisor's invite and every crew
  // member's — see notifyProjectCrew for how a worker's own SOV/scope
  // split overrides this when they're individually tagged.
  const dayScopeText = scopeText(sovDescriptions, scopeItems.map(scopeLabel));

  // Turnovers only, for now. The crew-hours budget assumes the turnover
  // pricing model (contractValueCents ~= 2x target labor cost). Non-turnover
  // projects (recurring contracts, PDF-estimator commercial jobs) don't have
  // that relationship and would need their own derivation.
  async function hoursBudgetTextFor(onDate: Date): Promise<string | null> {
    if (!project!.turnoverRequestId || !project!.contractValueCents) return null;
    const scheduledCrewSize = await prisma.projectWorkerDayAssignment.count({
      where: { projectId, date: onDate },
    });
    return formatTurnoverHoursBudgetText(project!.contractValueCents, scheduledCrewSize);
  }

  const url = appUrl() ? `${appUrl()}/erp/projects/${projectId}` : undefined;

  // A sub running a day gets the same calendar invite as a supervisor. Who
  // ran each day before this save, so a sub who's replaced gets a cancellation.
  const noteChanges = existingAssignment
    ? changedScheduleNoteValues(requestedNotes, existingAssignment)
    : requestedNotes;
  if (Object.keys(noteChanges).length > 0) {
    const auth = await getErpAuth();
    if (!auth || !canEditScheduleNotes(auth.role)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }
    const [currentUser, employee] = await Promise.all([
      prisma.erpUser.findUnique({ where: { firebaseUid: auth.uid }, select: { id: true } }),
      prisma.employee.findFirst({ where: { email: { equals: auth.email, mode: "insensitive" } }, select: { firstName: true, lastName: true } }),
    ]);
    noteAttribution = {
      noteUpdatedAt: new Date(),
      noteUpdatedByUserId: currentUser?.id ?? null,
      noteUpdatedByName: employee ? `${employee.firstName} ${employee.lastName}`.trim() : auth.email,
    };
  }
  const notesForDate = (_d: Date): ScheduleNoteValues => noteChanges;
  const attributionForDate = (d: Date) => Object.keys(notesForDate(d)).length > 0 ? noteAttribution ?? {} : {};
  const prevSub = existingAssignment?.supervisorContractorId ?? null;
  const requesterUpdate = !requester
    ? {}
    : { ...requester, ...(existingAssignment?.requesterEmail !== requester.requesterEmail ? { requesterNotifiedFor: null } : {}) };
  async function notifyRequester(a: { id: string }) {
    await notifyProjectDayRequester(a.id).catch((e) => console.error("Requester confirmed email failed", { dayId: a.id }, e));
  }
  async function notifySubLead(a: { id: string; date: Date; startTime: string | null; endTime: string | null }) {
    const invite = { kind: "day" as const, assignmentId: a.id, title: project!.jobTitle, dateKey: dayKey(a.date), startTime: a.startTime, endTime: a.endTime, location, scopeText: dayScopeText, url };
    const prev = prevSub;
    if (prev && prev !== supervisorContractorId) await sendSubLeadInvite({ ...invite, contractorId: prev, cancelled: true });
    if (supervisorContractorId) await sendSubLeadInvite({ ...invite, contractorId: supervisorContractorId });
  }

  // Runs after the days are written and before any invite goes out, so the
  // sub's invite shows the visit's pay (see subPay.ts).
  const movedFrom = moveFromId
    ? await prisma.projectDayAssignment.findFirst({ where: { id: moveFromId, projectId }, select: { subPayAssignmentId: true, nextDayUpcharge: true } })
    : null;
  const movedFromLineId = movedFrom?.subPayAssignmentId ?? null;
  // A next day request keeps its flag when the day is dragged to another date;
  // its surcharge is remade on the new day and the old day's is voided when
  // that day is deleted.
  const keepNextDay = movedFrom?.nextDayUpcharge ? { nextDayUpcharge: true } : {};
  async function placeSubPay(dates: Date[]): Promise<"saved" | "set-elsewhere" | null> {
    let result: "saved" | "set-elsewhere" | null = null;
    if (supervisorContractorId && hasCalendarSubPay(project!.segment)) {
      if (subPayCents !== undefined) result = await saveSubPay(projectId, supervisorContractorId, subPayCents, dates);
      else await joinSubPayVisit(projectId, supervisorContractorId, dates, movedFromLineId);
    }
    await syncScheduleSubPay(projectId);
    return result;
  }

  if (seriesDates && repeatUntil) {
    const existingDays = await prisma.projectDayAssignment.findMany({
      where: { projectId, date: { in: seriesDates } },
      select: { date: true },
    });
    const existingDayKeys = new Set(existingDays.map((row) => dayKey(row.date)));
    const series = await prisma.projectScheduleSeries.create({
      data: { projectId, supervisorUserId, projectManagerUserId, supervisorContractorId, startDate: date, endDate: repeatUntil, repeatDays, startTime, endTime },
    });

    // Assigning a supervisor here also makes them the project's supervisor on
    // the project details page (Project.supervisorUserId), same field the
    // Gantt's inline reassignment dropdown writes to. Last assignment wins,
    // consistent with that dropdown's behavior. Skipped for a PM-only or
    // contractor-only series, there's no project-level field to sync to.
    const writes = seriesDates.map((d) =>
      prisma.projectDayAssignment.create({
        data: {
          projectId, date: d, supervisorUserId, projectManagerUserId, supervisorContractorId, startTime, endTime, seriesId: series.id,
          scopeItems, comment, ...notesForDate(d), ...attributionForDate(d), ...requester,
          sovItems: sovItemIds.length > 0 ? { connect: sovItemIds.map((id) => ({ id })) } : undefined,
          changeOrders: changeOrderIds.length > 0 ? { connect: changeOrderIds.map((id) => ({ id })) } : undefined,
        },
        include: { sovItems: { select: { id: true } }, changeOrders: { select: { id: true } } },
      })
    );
    // `.slice(1)` on a $transaction([Project.update, ...writes]) tuple loses
    // Prisma's precise per-element typing (TS widens it to a Project |
    // ProjectDayAssignment union) — the cast below restores the real shape,
    // which is genuinely always ProjectDayAssignment past index 0.
    const assignments = (supervisorUserId
      ? (await prisma.$transaction([prisma.project.update({ where: { id: projectId }, data: { supervisorUserId } }), ...writes])).slice(1)
      : await prisma.$transaction(writes)) as Awaited<(typeof writes)[number]>[];
    await Promise.all(
      assignments
        .filter((assignment) => !existingDayKeys.has(dayKey(assignment.date)))
        .map((assignment) =>
          prisma.projectWorkerDayAssignment.updateMany({
            where: { projectId, date: assignment.date, dayAssignmentId: null },
            data: { dayAssignmentId: assignment.id },
          }),
        ),
    );
    const subPay = await placeSubPay(seriesDates);

    // No calendar invite for a PM-only series, see the field comment above.
    // One email per person for the whole range (batchDayInvites), but each
    // day keeps its own calendar event and accept/decline link, so they can
    // still answer each day on its own (accept Monday, decline Wednesday).
    await batchDayInvites(async () => {
      if (supervisorUserId && supervisor) {
        await Promise.all(
          assignments.map(async (a) => {
            const hoursBudgetText = await hoursBudgetTextFor(a.date);
            await sendDayInvite({
              uid: `day-assignment-${a.id}@sueep.com`,
              to: supervisor.email,
              role: "Supervising",
              title: project.jobTitle,
              dateKey: dayKey(a.date),
              startTime,
              endTime,
              location,
              scopeText: dayScopeText,
              url,
              extraHtml: hoursBudgetText ? `<p>${hoursBudgetText.replace(/\n/g, "<br>")}</p>` : undefined,
            });
          })
        );
      }

      await Promise.all(assignments.map((a) => notifySubLead(a)));

      // Refreshes the invite for every crew member already on one of these
      // days — their own time/scope may have just changed even though their
      // ProjectWorkerDayAssignment row wasn't touched by this request.
      await notifyProjectCrew({
        projectId,
        dates: seriesDates,
        dayAssignmentIds: assignments.map((a) => a.id),
        projectTitle: project.jobTitle,
        location,
        startTime,
        endTime,
        daySovDescriptions: sovDescriptions,
        dayScopeLabels: scopeItems.map(scopeLabel),
        url,
      });
    });

    // A day that's already fully confirmed tells a newly set requester now
    await Promise.all(assignments.map(notifyRequester));

    // Days a project manager asked for next day get their surcharge once work is assigned.
    for (const a of assignments) await applyNextDaySurcharge(a.id).catch((e) => console.error("Next day surcharge failed", { id: a.id }, e));
    return NextResponse.json({ seriesId: series.id, assignments, subPay }, { status: 201 });
  }

  const assignmentData = {
    supervisorUserId, projectManagerUserId, supervisorContractorId, startTime, endTime,
    scopeItems, comment, ...notesForDate(date), ...attributionForDate(date), ...requesterUpdate, ...keepNextDay,
    ...(existingAssignment && existingAssignment.date.getTime() !== date.getTime()
      ? { seriesId: null }
      : {}),
  };
  const dateChanged = !!existingAssignment && existingAssignment.date.getTime() !== date.getTime();
  if (dateChanged) {
    const movingCrew = await prisma.projectWorkerDayAssignment.findMany({
      where: { dayAssignmentId: existingAssignment!.id },
      select: { employeeId: true, contractorId: true },
    });
    if (movingCrew.length > 0) {
      const crewConflict = await prisma.projectWorkerDayAssignment.findFirst({
        where: {
          projectId,
          date,
          OR: movingCrew.map((worker) =>
            worker.employeeId
              ? { employeeId: worker.employeeId }
              : { contractorId: worker.contractorId },
          ),
        },
        select: { id: true },
      });
      if (crewConflict) {
        return NextResponse.json({ error: "A crew member is already assigned to another job on the target date" }, { status: 409 });
      }
    }
  }
  let assignment;
  try {
    assignment = await prisma.$transaction(async (tx) => {
      const saved = existingAssignment
        ? await tx.projectDayAssignment.update({
            where: { id: existingAssignment.id },
            data: {
              date,
              ...assignmentData,
              sovItems: { set: sovItemIds.map((id) => ({ id })) },
              changeOrders: { set: changeOrderIds.map((id) => ({ id })) },
            },
            include: { sovItems: { select: { id: true } }, changeOrders: { select: { id: true } } },
          })
        : await tx.projectDayAssignment.create({
            data: {
              projectId, date, supervisorUserId, projectManagerUserId, supervisorContractorId, startTime, endTime,
              scopeItems, comment, ...notesForDate(date), ...attributionForDate(date), ...requester, ...keepNextDay,
              sovItems: sovItemIds.length > 0 ? { connect: sovItemIds.map((id) => ({ id })) } : undefined,
              changeOrders: changeOrderIds.length > 0 ? { connect: changeOrderIds.map((id) => ({ id })) } : undefined,
            },
            include: { sovItems: { select: { id: true } }, changeOrders: { select: { id: true } } },
          });
      if (dateChanged) {
        await tx.projectWorkerDayAssignment.updateMany({
          where: { dayAssignmentId: existingAssignment!.id },
          data: { date, seriesId: null },
        });
      } else if (!existingAssignment && assignmentsOnTargetDate.length === 0) {
        await tx.projectWorkerDayAssignment.updateMany({
          where: { projectId, date, dayAssignmentId: null },
          data: { dayAssignmentId: saved.id },
        });
      }
      if (supervisorUserId) {
        await tx.project.update({ where: { id: projectId }, data: { supervisorUserId } });
      }
      return saved;
    });
  } catch (error) {
    if (
      !existingAssignment &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002" &&
      (Array.isArray(error.meta?.target)
        ? error.meta.target.length === 2 &&
          error.meta.target.includes("projectId") &&
          error.meta.target.includes("date")
        : error.meta?.target === "ProjectDayAssignment_projectId_date_key")
    ) {
      return NextResponse.json(
        { error: "The database still enforces one scheduled assignment per project and date. Reconcile the scheduling migration and index state before retrying." },
        { status: 503 },
      );
    }
    throw error;
  }
  const subPay = await placeSubPay([date]);

  // Send a calendar invite (.ics) for the assignment. Reuses the same UID on
  // every send for this assignment, so re-running this (e.g. reassigning the
  // same project/day, or just editing its scope/time) updates the existing
  // calendar event instead of adding a duplicate. No invite for a PM-only
  // day, see the projectManagerUserId comment above.
  if (supervisorUserId && supervisor) {
    const hoursBudgetText = await hoursBudgetTextFor(date);
    await sendDayInvite({
      uid: `day-assignment-${assignment.id}@sueep.com`,
      to: supervisor.email,
      role: "Supervising",
      title: project.jobTitle,
      dateKey: dayKey(assignment.date),
      startTime: assignment.startTime,
      endTime: assignment.endTime,
      location,
      scopeText: dayScopeText,
      url,
      extraHtml: hoursBudgetText ? `<p>${hoursBudgetText.replace(/\n/g, "<br>")}</p>` : undefined,
    });
  }

  await notifySubLead(assignment);

  // Same refresh as the series branch above, just for this one day.
  await notifyProjectCrew({
    projectId,
    dates: [date],
    dayAssignmentIds: [assignment.id],
    projectTitle: project.jobTitle,
    location,
    startTime: assignment.startTime,
    endTime: assignment.endTime,
    daySovDescriptions: sovDescriptions,
    dayScopeLabels: scopeItems.map(scopeLabel),
    url,
  });

  await notifyRequester(assignment);

  // A day a project manager asked for next day gets its surcharge once work is assigned.
  const surcharge = await applyNextDaySurcharge(assignment.id).catch((e) => {
    console.error("Next day surcharge failed", { id: assignment.id }, e);
    return null;
  });
  return NextResponse.json({ ...assignment, subPay, surcharge }, { status: 201 });
}
