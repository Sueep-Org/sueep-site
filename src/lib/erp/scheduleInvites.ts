import { AsyncLocalStorage } from "async_hooks";
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { buildDayAssignmentInvite } from "@/lib/calendarInvite";
import { dayKey } from "@/lib/erp/schedule";
import { todayEasternKey } from "@/lib/erp/dates";
import { centsToDollars } from "@/lib/erp/money";
import { coSubPayForDay, subPayForDay } from "@/lib/erp/subPay";
import { hasCalendarSubPay } from "@/lib/erp/projectSegments";
import { turnoverScopeDisplayLabel } from "@/lib/erp/turnoverScope";
import { cancelConfirmation, markInviteSent, parseInviteUid, prepareConfirmation, responseButtonsHtml, responseUrl } from "@/lib/erp/scheduleConfirmations";
import { dateLocale, tr, type Lang } from "@/lib/erp/language";
import { languageForEmail } from "@/lib/erp/languageLookup";
import { coRequestUrl, isTurnoverProject } from "@/lib/erp/subCoRequests";
import { subEmailButtonUrlForEmail } from "@/lib/erp/subPortalAccess";

/** Shared "you're on the schedule" notification path — used by both the
 * supervisor day-assignment routes and the crew (employee/contractor)
 * worker-assignment routes, so both actually carry the same specifics
 * (date, time, scope, address) instead of drifting apart, and both get
 * updated/cancelled the same way whenever the underlying assignment
 * changes. Every send swallows its own errors (logs and returns) — a
 * notification failure should never block the scheduling action itself,
 * same rule every call site already followed before this was centralized. */

export function extractEmailAddress(raw: string | undefined): string {
  if (!raw) return "noreply@sueep.com";
  const match = raw.match(/<([^>]+)>/);
  return match ? match[1]! : raw.trim();
}

function organizerEmail(): string {
  return extractEmailAddress(process.env.RESEND_FROM);
}

export function appUrl(): string {
  return process.env.NEXT_PUBLIC_APP_URL?.trim() || "";
}

function dateKeyLabel(dateKey: string, lang: Lang = "en"): string {
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString(dateLocale(lang), {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatTimeLabel(time: string, lang: Lang = "en"): string {
  const [h, m] = time.split(":").map(Number);
  return new Date(Date.UTC(2000, 0, 1, h, m)).toLocaleTimeString(dateLocale(lang), {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

/** Human "when" line for a single day, e.g. "Tuesday, August 18, 2026,
 * 8:00 AM – 4:00 PM" or "Tuesday, August 18, 2026 (all day)". */
export function formatInviteWhen(dateKey: string, startTime?: string | null, endTime?: string | null, lang: Lang = "en"): string {
  const day = dateKeyLabel(dateKey, lang);
  if (startTime && endTime) return `${day}, ${formatTimeLabel(startTime, lang)} – ${formatTimeLabel(endTime, lang)}`;
  return `${day} ${tr(lang, { en: "(all day)", es: "(todo el día)" })}`;
}

/** Joins SOV item descriptions and/or turnover scope labels into one
 * display string, e.g. "Patch drywall, Trim paint" or "Paint". Null when
 * there's nothing to show, so callers can skip the "Scope:" line entirely. */
export function scopeText(sovDescriptions: string[], scopeLabels: string[]): string | null {
  const parts = [...sovDescriptions, ...scopeLabels];
  return parts.length > 0 ? parts.join(", ") : null;
}

/** Looks up an Employee or Contractor's email/display name — the one thing
 * that gates whether a crew invite can be sent at all. Returns null (no
 * email on file, or neither id given) rather than throwing, callers just
 * skip sending in that case. */
export async function resolveWorkerContact(
  employeeId: string | null,
  contractorId: string | null
): Promise<{ email: string; name: string; lang: Lang } | null> {
  if (employeeId) {
    const e = await prisma.employee.findUnique({
      where: { id: employeeId },
      select: { email: true, firstName: true, lastName: true, language: true },
    });
    if (!e?.email) return null;
    return { email: e.email, name: `${e.firstName} ${e.lastName}`.trim(), lang: e.language === "es" ? "es" : "en" };
  }
  if (contractorId) {
    const c = await prisma.contractor.findUnique({ where: { id: contractorId }, select: { email: true, name: true, language: true } });
    if (!c?.email) return null;
    return { email: c.email, name: c.name, lang: c.language === "es" ? "es" : "en" };
  }
  return null;
}

/** Running: a sub covering the day in the supervisor's spot (no Sueep supervisor on site). */
type InviteRole = "Supervising" | "Working" | "Running";

/** Calendar event title prefix */
const ROLE_SUMMARY: Record<InviteRole, Record<Lang, string>> = {
  Supervising: { en: "Supervising", es: "Supervisando" },
  Working: { en: "Working", es: "Trabajando" },
  Running: { en: "Running", es: "Dirigiendo" },
};

function inviteHtml(params: {
  role: InviteRole;
  title: string;
  when: string;
  scopeText?: string | null;
  location?: string;
  cancelled?: boolean;
  /** Extra HTML paragraph(s) inserted right after the main sentence — e.g.
   * the turnover crew-hours-budget note, supervisor-only. */
  extraHtml?: string;
  /** Confirm / Can't make it page (scheduleConfirmations.ts) */
  respondUrl?: string | null;
  /** Turnover subs: change order request page (subCoRequests.ts) */
  coRequestUrl?: string | null;
  /** The day's note and the property manager's request notes (inviteNotes) */
  notes?: string | null;
  /** Subs with a portal: the button that opens it (subPortalAccess.ts) */
  portalUrl?: string | null;
  lang: Lang;
}): string {
  const lang = params.lang;
  const verb =
    params.role === "Supervising"
      ? tr(lang, { en: "assigned to supervise", es: "asignado para supervisar" })
      : params.role === "Running"
        ? tr(lang, { en: "assigned to run", es: "asignado para dirigir" })
        : tr(lang, { en: "scheduled to work on", es: "programado para trabajar en" });
  const title = escapeHtml(params.title);
  const lines = [
    params.cancelled
      ? tr(lang, {
          en: `<p>Your assignment to <strong>${title}</strong> on ${params.when} has been removed.</p>`,
          es: `<p>Tu asignación a <strong>${title}</strong> el ${params.when} fue cancelada.</p>`,
        })
      : tr(lang, { en: `<p>You've been ${verb} <strong>${title}</strong>, ${params.when}.</p>`, es: `<p>Has sido ${verb} <strong>${title}</strong>, ${params.when}.</p>` }),
    params.extraHtml ?? "",
    params.scopeText ? `<p><strong>${tr(lang, { en: "Scope", es: "Trabajo" })}:</strong> ${escapeHtml(params.scopeText)}</p>` : "",
    params.location ? `<p><strong>${tr(lang, { en: "Address", es: "Dirección" })}:</strong> ${escapeHtml(params.location)}</p>` : "",
    !params.cancelled && params.notes ? `<p><strong>${tr(lang, { en: "Notes", es: "Notas" })}:</strong><br>${escapeHtml(params.notes).replace(/\n/g, "<br>")}</p>` : "",
    !params.cancelled && params.respondUrl ? responseButtonsHtml(params.respondUrl, lang) : "",
    !params.cancelled && params.coRequestUrl ? coRequestButtonHtml(params.coRequestUrl, lang) : "",
    !params.cancelled && params.portalUrl ? portalButtonHtml(params.portalUrl, lang) : "",
    !params.cancelled ? `<p>${tr(lang, { en: "Add the attached invite to your calendar.", es: "Agrega la invitación adjunta a tu calendario." })}</p>` : "",
  ];
  return lines.filter(Boolean).join("");
}

function coRequestButtonHtml(url: string, lang: Lang): string {
  return `<p style="margin:16px 0 4px">${tr(lang, {
    en: "Extra work at the unit? Send photos and see your pay before you do it.",
    es: "¿Trabajo extra en la unidad? Envía fotos y mira tu pago antes de hacerlo.",
  })}</p><p><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 18px;border-radius:6px;background:#E73C6E;color:#fff;text-decoration:none;font-weight:600">${tr(lang, {
    en: "Request a change order",
    es: "Solicitar una orden de cambio",
  })}</a></p>`;
}

function portalButtonHtml(url: string, lang: Lang): string {
  return `<p style="margin:16px 0 4px">${tr(lang, {
    en: "All your Sueep jobs, dates and pay in one place:",
    es: "Todos tus trabajos, fechas y pagos de Sueep en un solo lugar:",
  })}</p><p><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 18px;border-radius:6px;background:#111827;color:#fff;text-decoration:none;font-weight:600">${tr(lang, {
    en: "Open my Sueep page",
    es: "Abrir mi página de Sueep",
  })}</a></p>`;
}

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** What the person actually sees in the invite. A re-send with the same
 * fingerprint is skipped; the supervisor-only hours note (extraHtml) and the
 * link are left out on purpose, since they change without the day changing. */
function inviteFingerprint(p: { to: string; role: InviteRole; title: string; dateKey: string; startTime?: string | null; endTime?: string | null; location?: string; scopeText?: string | null }) {
  return createHash("sha256")
    .update(JSON.stringify([p.to.toLowerCase(), p.role, p.title, p.dateKey, p.startTime ?? "", p.endTime ?? "", p.location ?? "", p.scopeText ?? ""]))
    .digest("hex");
}

/**
 * What everyone on a day should read: the day's note (where a portal
 * request's "Requested by ... : comments" lands) and, for a turnover unit,
 * the property manager's notes from their request. Null when there are none.
 */
async function inviteNotes(uid: string, dateKey: string, lang: Lang = "en"): Promise<string | null> {
  const parsed = parseInviteUid(uid);
  if (!parsed) return null;
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  let projectId: string | null = null;
  let dayNote: string | null = null;
  if (parsed.kind === "day" || parsed.kind === "day-sub") {
    const a = await prisma.projectDayAssignment.findUnique({ where: { id: parsed.assignmentId }, select: { projectId: true, comment: true } });
    projectId = a?.projectId ?? null;
    dayNote = a?.comment ?? null;
  } else if (parsed.kind === "worker") {
    const w = await prisma.projectWorkerDayAssignment.findUnique({ where: { id: parsed.assignmentId }, select: { projectId: true, dayAssignmentId: true } });
    projectId = w?.projectId ?? null;
    if (w?.dayAssignmentId) {
      const assignment = await prisma.projectDayAssignment.findUnique({
        where: { id: w.dayAssignmentId },
        select: { comment: true },
      });
      dayNote = assignment?.comment ?? null;
    } else if (projectId) {
      const assignments = await prisma.projectDayAssignment.findMany({
        where: { projectId, date },
        select: { comment: true },
      });
      dayNote = [...new Set(assignments.map((a) => a.comment?.trim()).filter(Boolean))].join("\n") || null;
    }
  } else if (parsed.kind === "co-day" || parsed.kind === "co-day-sub") {
    const a = await prisma.changeOrderDayAssignment.findUnique({ where: { id: parsed.assignmentId }, select: { comment: true } });
    dayNote = a?.comment ?? null;
  } else {
    const w = await prisma.changeOrderWorkerDayAssignment.findUnique({ where: { id: parsed.assignmentId }, select: { changeOrderId: true } });
    if (w) {
      const a = await prisma.changeOrderDayAssignment.findUnique({ where: { changeOrderId_date: { changeOrderId: w.changeOrderId, date } }, select: { comment: true } });
      dayNote = a?.comment ?? null;
    }
  }
  const request = projectId
    ? await prisma.propertyManagerRequest.findFirst({ where: { projectId, notes: { not: null } }, select: { notes: true } })
    : null;
  const parts = [dayNote?.trim(), request?.notes?.trim() ? `${tr(lang, { en: "From the property manager", es: "Del administrador de la propiedad" })}: ${request.notes.trim()}` : null].filter(Boolean);
  return parts.length ? parts.join("\n") : null;
}

type DayInviteParams = {
  uid: string;
  to: string;
  attendeeName?: string;
  role: InviteRole;
  title: string;
  dateKey: string;
  startTime?: string | null;
  endTime?: string | null;
  location?: string;
  scopeText?: string | null;
  url?: string;
  cancelled?: boolean;
  extraHtml?: string;
  /** Looked up from the employee or contractor with this email when left out */
  lang?: Lang;
  /** Adds the "Request a change order" button (turnover subs) */
  coRequest?: boolean;
};

/** Invites queued by batchDayInvites, sent together when it finishes */
const inviteBatch = new AsyncLocalStorage<DayInviteParams[]>();

/**
 * Runs `fn` and sends every invite it asks for at the end, one email per
 * person instead of one per day. A two-day mobilization (Oct 23 + 24) is one
 * email listing both days, with the pay shown once, so it doesn't read like
 * the job pays twice. Each day keeps its own calendar event and its own
 * Confirm / Can't make it link.
 */
export async function batchDayInvites(fn: () => Promise<void>): Promise<void> {
  const queue: DayInviteParams[] = [];
  await inviteBatch.run(queue, fn);
  await sendDayInvites(queue);
}

/** Sends (or cancels) the invite for one specific day. `uid` should be
 * stable across re-sends for the same assignment (reuse the row's id) so
 * calendar apps update/remove the existing event instead of duplicating
 * it — same convention every call site already used before this helper
 * existed.
 *
 * Many schedule edits re-run this for everyone on a day. It only emails
 * when something the person sees changed since the last invite for this
 * uid (date, times, title, address, scope), and only sends a cancellation
 * to someone who actually got an invite. Inside batchDayInvites it is
 * queued and sent with the person's other days. */
export async function sendDayInvite(params: DayInviteParams): Promise<void> {
  const queue = inviteBatch.getStore();
  if (queue) {
    queue.push(params);
    return;
  }
  await sendDayInvites([params]);
}

type PreparedInvite = {
  params: DayInviteParams;
  lang: Lang;
  when: string;
  notes: string | null;
  fingerprint: string;
  respondUrl: string | null;
  coUrl: string | null;
  ics: string;
};

/** Everything up to the actual send for one day. Null when nothing needs to go out. */
async function prepareDayInvite(params: DayInviteParams): Promise<PreparedInvite | null> {
  // Never notify for a day that's already passed — a schedule change on a
  // date behind "today" (adding/moving/cancelling someone on a past chip,
  // e.g. editing a completed job's history) has nobody left to actually
  // notify about it. Applies to cancellations too, not just new invites.
  if (params.dateKey < todayEasternKey()) return null;
  const baseFingerprint = inviteFingerprint(params);
  const lang = params.lang ?? (await languageForEmail(params.to));
  const when = formatInviteWhen(params.dateKey, params.startTime, params.endTime, lang);
  const notes = params.cancelled ? null : await inviteNotes(params.uid, params.dateKey, lang).catch(() => null);
  // A changed note re-sends the invite but isn't a changed day: answers stay. Kept off
  // the fingerprint when there's no note, so invites sent before notes existed match.
  const fingerprint = notes ? `${baseFingerprint}|${createHash("sha256").update(notes).digest("hex").slice(0, 16)}` : baseFingerprint;
  const last = await prisma.scheduleInviteSent.findUnique({ where: { uid: params.uid } });
  if (params.cancelled ? !last || last.cancelled : last && !last.cancelled && last.fingerprint === fingerprint) return null;
  const dayChanged = !!last && !last.cancelled && last.fingerprint.split("|")[0] !== baseFingerprint;

  // Confirm / Can't make it: a response link per invite. A changed day asks again.
  let respondUrl: string | null = null;
  let coUrl: string | null = null;
  if (!params.cancelled) {
    const path = params.url ? new URL(params.url, "https://x").pathname : undefined;
    const token = await prepareConfirmation({
      uid: params.uid,
      to: params.to,
      name: params.attendeeName,
      title: params.title,
      dateKey: params.dateKey,
      link: path,
      changed: dayChanged,
    }).catch((e) => {
      console.error("Schedule confirmation link failed", { uid: params.uid }, e);
      return null;
    });
    respondUrl = token ? responseUrl(token) : null;
    coUrl = token && params.coRequest ? coRequestUrl(token) : null;
  }

  const ics = buildDayAssignmentInvite({
    uid: params.uid,
    dateKey: params.dateKey,
    startTime: params.startTime,
    endTime: params.endTime,
    summary: `${ROLE_SUMMARY[params.role][lang]}: ${params.title}`,
    description: [
      params.title,
      params.scopeText ? `${tr(lang, { en: "Scope", es: "Trabajo" })}: ${params.scopeText}` : "",
      notes ? `${tr(lang, { en: "Notes", es: "Notas" })}: ${notes}` : "",
      params.url ?? "",
    ]
      .filter(Boolean)
      .join("\n"),
    location: params.location,
    url: params.url,
    organizerEmail: organizerEmail(),
    organizerName: "Sueep Schedule",
    attendeeEmail: params.to,
    attendeeName: params.attendeeName,
    cancelled: params.cancelled,
  });
  return { params, lang, when, notes, fingerprint, respondUrl, coUrl, ics };
}

/** After the email: remember what went out, per day. */
async function recordDayInvite(p: PreparedInvite, result: Awaited<ReturnType<typeof sendEmail>>): Promise<void> {
  // Only remember invites that really went out, so turning email back on
  // (or a test copy with email not set up) doesn't swallow the next one.
  if (p.params.cancelled) await cancelConfirmation(p.params.uid).catch(() => {});
  if (result !== "SENT") return;
  if (!p.params.cancelled) await markInviteSent(p.params.uid).catch(() => {});
  const cancelled = !!p.params.cancelled;
  await prisma.scheduleInviteSent.upsert({
    where: { uid: p.params.uid },
    update: { fingerprint: p.fingerprint, cancelled, sentAt: new Date() },
    create: { uid: p.params.uid, fingerprint: p.fingerprint, cancelled },
  });
}

/** One email per person (and job, role, invite or cancellation), listing every day they're on. */
async function sendDayInvites(list: DayInviteParams[]): Promise<void> {
  const prepared = await Promise.all(
    list.map((params) =>
      prepareDayInvite(params).catch((e) => {
        console.error("Failed to send schedule invite", { uid: params.uid, cancelled: params.cancelled }, e);
        return null;
      })
    )
  );
  const groups = new Map<string, PreparedInvite[]>();
  for (const p of prepared) {
    if (!p) continue;
    const key = JSON.stringify([p.params.to.toLowerCase(), !!p.params.cancelled, p.params.role, p.params.title]);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  await Promise.all(
    [...groups.values()].map(async (group) => {
      group.sort((a, b) => a.params.dateKey.localeCompare(b.params.dateKey));
      try {
        const portalUrl = group[0]!.params.cancelled ? null : await subEmailButtonUrlForEmail(group[0]!.params.to).catch(() => null);
        const result = group.length === 1 ? await sendOneDay(group[0]!, portalUrl) : await sendManyDays(group, portalUrl);
        await Promise.all(group.map((p) => recordDayInvite(p, result)));
      } catch (e) {
        console.error("Failed to send schedule invite", { uids: group.map((p) => p.params.uid), cancelled: group[0]!.params.cancelled }, e);
      }
    })
  );
}

async function sendOneDay(p: PreparedInvite, portalUrl: string | null) {
  const { params, lang, when } = p;
  return sendEmail({
    type: "SCHEDULE_INVITE",
    link: params.url ? new URL(params.url, "https://x").pathname : undefined,
    to: params.to,
    subject: `${params.cancelled ? tr(lang, { en: "Cancelled", es: "Cancelado" }) : tr(lang, { en: "You're scheduled", es: "Estás programado" })}: ${params.title}, ${when}`,
    html: inviteHtml({ ...params, when, respondUrl: p.respondUrl, coRequestUrl: p.coUrl, notes: p.notes, portalUrl, lang }),
    lang,
    attachments: [{ filename: "invite.ics", content: Buffer.from(p.ics) }],
  });
}

/** Short day for subjects and lists, e.g. "Thu, Oct 23" */
function shortDayLabel(dateKey: string, lang: Lang): string {
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString(dateLocale(lang), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

/** The same value on every day, or null when the days differ (then it's shown per day). */
function shared<T>(group: PreparedInvite[], pick: (p: PreparedInvite) => T): T | null {
  const first = pick(group[0]!);
  return group.every((p) => pick(p) === first) ? first : null;
}

async function sendManyDays(group: PreparedInvite[], portalUrl: string | null) {
  const first = group[0]!;
  const { params, lang } = first;
  const cancelled = !!params.cancelled;
  const title = escapeHtml(params.title);
  const range = `${shortDayLabel(first.params.dateKey, lang)} - ${shortDayLabel(group[group.length - 1]!.params.dateKey, lang)}`;
  const count = group.length;
  const verb =
    params.role === "Supervising"
      ? tr(lang, { en: "assigned to supervise", es: "asignado para supervisar" })
      : params.role === "Running"
        ? tr(lang, { en: "assigned to run", es: "asignado para dirigir" })
        : tr(lang, { en: "scheduled to work on", es: "programado para trabajar en" });

  const scope = shared(group, (p) => p.params.scopeText ?? null);
  const location = shared(group, (p) => p.params.location ?? null);
  const notes = shared(group, (p) => p.notes);
  const extra = shared(group, (p) => p.params.extraHtml ?? "");
  const smallBtn = (url: string, label: string, bg: string) =>
    `<a href="${escapeHtml(url)}" style="display:inline-block;padding:6px 12px;margin:4px 6px 0 0;border-radius:6px;background:${bg};color:#fff;text-decoration:none;font-weight:600;font-size:13px">${label}</a>`;

  const dayRows = group
    .map((p) => {
      const details = [
        scope === null && p.params.scopeText ? `${tr(lang, { en: "Scope", es: "Trabajo" })}: ${escapeHtml(p.params.scopeText)}` : "",
        location === null && p.params.location ? `${tr(lang, { en: "Address", es: "Dirección" })}: ${escapeHtml(p.params.location)}` : "",
        extra === null && p.params.extraHtml ? p.params.extraHtml : "",
        !cancelled && notes === null && p.notes ? `${tr(lang, { en: "Notes", es: "Notas" })}: ${escapeHtml(p.notes).replace(/\n/g, "<br>")}` : "",
      ].filter(Boolean);
      const buttons =
        !cancelled && p.respondUrl
          ? `<br>${smallBtn(p.respondUrl, tr(lang, { en: "Confirm", es: "Confirmar" }), "#16a34a")}${smallBtn(p.respondUrl, tr(lang, { en: "Can't make it", es: "No puedo ir" }), "#6b7280")}`
          : "";
      return `<li style="margin-bottom:12px"><strong>${escapeHtml(p.when)}</strong>${details.length ? `<br>${details.join("<br>")}` : ""}${buttons}</li>`;
    })
    .join("");

  const lines = [
    cancelled
      ? tr(lang, {
          en: `<p>Your assignment to <strong>${title}</strong> on these ${count} days has been removed:</p>`,
          es: `<p>Tu asignación a <strong>${title}</strong> en estos ${count} días fue cancelada:</p>`,
        })
      : tr(lang, {
          en: `<p>You've been ${verb} <strong>${title}</strong> for ${count} days. This is one job.</p>`,
          es: `<p>Has sido ${verb} <strong>${title}</strong> por ${count} días. Es un solo trabajo.</p>`,
        }),
    extra ? extra : "",
    scope ? `<p><strong>${tr(lang, { en: "Scope", es: "Trabajo" })}:</strong> ${escapeHtml(scope)}</p>` : "",
    location ? `<p><strong>${tr(lang, { en: "Address", es: "Dirección" })}:</strong> ${escapeHtml(location)}</p>` : "",
    !cancelled && notes ? `<p><strong>${tr(lang, { en: "Notes", es: "Notas" })}:</strong><br>${escapeHtml(notes).replace(/\n/g, "<br>")}</p>` : "",
    !cancelled && group.some((p) => p.respondUrl) ? `<p style="margin:16px 0 4px">${tr(lang, { en: "Can you make each day?", es: "¿Puedes ir cada día?" })}</p>` : "",
    `<ul style="padding-left:18px">${dayRows}</ul>`,
    !cancelled && first.coUrl ? coRequestButtonHtml(first.coUrl, lang) : "",
    !cancelled && portalUrl ? portalButtonHtml(portalUrl, lang) : "",
    !cancelled ? `<p>${tr(lang, { en: "Add the attached invites to your calendar, one per day.", es: "Agrega las invitaciones adjuntas a tu calendario, una por día." })}</p>` : "",
  ];

  return sendEmail({
    type: "SCHEDULE_INVITE",
    link: params.url ? new URL(params.url, "https://x").pathname : undefined,
    to: params.to,
    subject: `${cancelled ? tr(lang, { en: "Cancelled", es: "Cancelado" }) : tr(lang, { en: "You're scheduled", es: "Estás programado" })}: ${params.title}, ${range} (${tr(lang, { en: `${count} days`, es: `${count} días` })})`,
    html: lines.filter(Boolean).join(""),
    lang,
    attachments: group.map((p) => ({ filename: `invite-${p.params.dateKey}.ics`, content: Buffer.from(p.ics) })),
  });
}

/**
 * Refreshes every already-scheduled crew member's invite for a project
 * across the given dates — used whenever the *day-assignment* itself
 * changes (time, scope/SOV picks, or it's being removed/cancelled) so
 * crew who were never touched directly still get an up-to-date invite
 * instead of one that's silently gone stale. Each worker's own SOV item /
 * turnover scope split (see ProjectWorkerDayAssignment.assignedSovItemId/
 * assignedScopeItem) wins when set; otherwise falls back to the day's
 * overall scope. A no-op if nobody's actually scheduled on those dates.
 */
export async function notifyProjectCrew(params: {
  projectId: string;
  dates: Date[];
  projectTitle: string;
  location?: string;
  startTime: string | null;
  endTime: string | null;
  daySovDescriptions: string[];
  dayScopeLabels: string[];
  url?: string;
  cancelled?: boolean;
  workerAssignmentIds?: string[];
  dayAssignmentIds?: string[];
}): Promise<void> {
  const rows = await prisma.projectWorkerDayAssignment.findMany({
    where: {
      projectId: params.projectId,
      date: { in: params.dates },
      ...(params.dayAssignmentIds
        ? { dayAssignmentId: { in: params.dayAssignmentIds } }
        : {}),
      ...(params.workerAssignmentIds
        ? { id: { in: params.workerAssignmentIds } }
        : {}),
    },
    select: {
      id: true,
      date: true,
      employeeId: true,
      contractorId: true,
      assignedSovItemId: true,
      assignedScopeItem: true,
    },
  });
  if (rows.length === 0) return;

  const otherDescription = (
    await prisma.turnoverRequest.findFirst({
      where: { projects: { some: { id: params.projectId } } },
      select: { otherDescription: true },
    })
  )?.otherDescription;

  const sovIds = [...new Set(rows.map((r) => r.assignedSovItemId).filter((v): v is string => !!v))];
  const sovDescById = new Map(
    sovIds.length > 0
      ? (await prisma.projectSOVItem.findMany({ where: { id: { in: sovIds } }, select: { id: true, description: true } })).map(
          (s) => [s.id, s.description] as const
        )
      : []
  );
  const dayScope = scopeText(params.daySovDescriptions, params.dayScopeLabels);

  await Promise.all(
    rows.map(async (r) => {
      const contact = await resolveWorkerContact(r.employeeId, r.contractorId);
      if (!contact) return;
      const ownScope = r.assignedSovItemId
        ? sovDescById.get(r.assignedSovItemId) ?? null
        : r.assignedScopeItem
        ? turnoverScopeDisplayLabel(r.assignedScopeItem, otherDescription)
        : null;
      await sendDayInvite({
        uid: `worker-assignment-${r.id}@sueep.com`,
        to: contact.email,
        attendeeName: contact.name,
        role: "Working",
        title: params.projectTitle,
        dateKey: dayKey(r.date),
        startTime: params.startTime,
        endTime: params.endTime,
        location: params.location,
        scopeText: ownScope ?? dayScope,
        url: params.url,
        cancelled: params.cancelled,
      });
    })
  );
}

/** Same idea as notifyProjectCrew, for a change order's crew — no SOV/
 * scope splitting there (ChangeOrderWorkerDayAssignment has no scope
 * fields), so just title/date/time/address. */
export async function notifyChangeOrderCrew(params: {
  changeOrderId: string;
  dates: Date[];
  title: string;
  location?: string;
  startTime: string | null;
  endTime: string | null;
  url?: string;
  cancelled?: boolean;
}): Promise<void> {
  const rows = await prisma.changeOrderWorkerDayAssignment.findMany({
    where: { changeOrderId: params.changeOrderId, date: { in: params.dates } },
    select: { id: true, date: true, employeeId: true, contractorId: true },
  });
  if (rows.length === 0) return;

  await Promise.all(
    rows.map(async (r) => {
      const contact = await resolveWorkerContact(r.employeeId, r.contractorId);
      if (!contact) return;
      await sendDayInvite({
        uid: `co-worker-assignment-${r.id}@sueep.com`,
        to: contact.email,
        attendeeName: contact.name,
        role: "Working",
        title: params.title,
        dateKey: dayKey(r.date),
        startTime: params.startTime,
        endTime: params.endTime,
        location: params.location,
        url: params.url,
        cancelled: params.cancelled,
      });
    })
  );
}

/**
 * Invite (or cancellation) for a sub running a day in the supervisor's spot,
 * on a project day ("day") or a change order day ("co-day"). The uid includes
 * the contractor, so a different sub on the same day gets their own invite
 * and the one replaced can be sent a cancellation. Skipped when the sub has
 * no email on file. Same rules as every other invite (sendDayInvite).
 */
/** A sub's pay for the visit this day is part of, as typed on the day card (see subPay.ts). No pay line until someone enters it. */
async function subPayHtml(projectId: string | null | undefined, dayId: string, contractorId: string, lang: Lang = "en"): Promise<string | undefined> {
  if (!projectId) return undefined;
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { segment: true } });
  if (!p || !hasCalendarSubPay(p.segment)) return undefined;
  return payHtml(await subPayForDay(dayId, contractorId), lang);
}

function payHtml(pay: { cents: number; from: Date; to: Date } | null, lang: Lang): string | undefined {
  if (!pay) return undefined;
  const fmt = (d: Date) => d.toLocaleDateString(lang === "es" ? "es-US" : "en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  if (pay.from.getTime() === pay.to.getTime()) return `<p><strong>${tr(lang, { en: "Pay", es: "Pago" })}:</strong> ${centsToDollars(pay.cents)}</p>`;
  const range = `${fmt(pay.from)} - ${fmt(pay.to)}`;
  return `<p><strong>${tr(lang, { en: "Pay", es: "Pago" })}:</strong> ${centsToDollars(pay.cents)} ${tr(lang, { en: `total for ${range}, not per day`, es: `en total por ${range}, no por día` })}</p>`;
}

export async function sendSubLeadInvite(params: {
  kind: "day" | "co-day";
  assignmentId: string;
  contractorId: string;
  title: string;
  dateKey: string;
  startTime?: string | null;
  endTime?: string | null;
  location?: string;
  scopeText?: string | null;
  url?: string;
  cancelled?: boolean;
}): Promise<void> {
  const contact = await resolveWorkerContact(null, params.contractorId);
  if (!contact) return;
  const projectId =
    params.kind === "day" && !params.cancelled
      ? await prisma.projectDayAssignment
          .findUnique({ where: { id: params.assignmentId }, select: { projectId: true } })
          .then((a) => a?.projectId ?? null)
          .catch(() => null)
      : null;
  const extraHtml = await (params.kind === "co-day"
    ? params.cancelled
      ? Promise.resolve(undefined)
      : coSubPayForDay(params.assignmentId, params.contractorId).then((pay) => payHtml(pay, contact.lang))
    : subPayHtml(projectId, params.assignmentId, params.contractorId, contact.lang)
  ).catch(() => undefined);
  const coRequest = await isTurnoverProject(projectId).catch(() => false);
  await sendDayInvite({
    uid: `${params.kind}-assignment-${params.assignmentId}-sub-${params.contractorId}@sueep.com`,
    to: contact.email,
    attendeeName: contact.name,
    role: "Running",
    title: params.title,
    dateKey: params.dateKey,
    startTime: params.startTime,
    endTime: params.endTime,
    location: params.location,
    scopeText: params.scopeText,
    url: params.url,
    cancelled: params.cancelled,
    extraHtml,
    lang: contact.lang,
    coRequest,
  });
}
