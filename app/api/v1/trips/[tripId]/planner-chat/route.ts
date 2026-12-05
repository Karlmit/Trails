import type { NextRequest } from 'next/server';
import { createTranslator } from 'next-intl';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { getUserFromApiRequest } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { isUuid } from '@/lib/uuid';
import { getTripGoogleCalendarStatus, openTripGoogleCalendar } from '@/lib/google-calendar';
import {
  addCalendarEvent, ambiguousCalendarTime, applyGoogleCalendarChange, calendarFieldsFromTimeline, calendarUnavailable, createGoogleEvent,
  googleRequestFailed, isGoogleCalendarProposal, limitGoogleCalendarRequests, listGoogleCalendar, parseCalendarAddition,
  prepareGoogleCalendarChange, type CalendarOutcome,
} from '@/lib/planner/google-calendar-tools';
import { createTimelineEntry } from '@/lib/create-timeline-entry';
import { generatePlannerReply, plannerChatKey } from '@/lib/planner/chat-ai';
import { addTimelineEntry, chatActionSchema, editTimelineEntry, prepareChatAction, type ChatAction } from '@/lib/planner/chat-tools';
import { plannerTools } from '@/lib/planner/tools';
import { chatAttachmentSummary, chatMultipart } from '@/lib/planner/chat-attachments';

export const maxDuration = 65;
type Context = { params: Promise<{ tripId: string }> };
const author = { select: { username: true } } as const;
const orderBy = [{ createdAt: 'desc' }, { id: 'desc' }] as const;
const requestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), id: z.string().uuid(), text: z.string().trim().min(1).max(4000) }),
  z.object({ type: z.enum(['apply', 'dismiss']), id: z.string().uuid() }),
]);

const toolFailure = z.object({
  error: z.union([z.object({ message: z.string() }), z.string()]),
});
const createdEntry = z.object({ id: z.string().uuid(), title: z.string() });

function failureDetail(result: unknown) {
  const error = toolFailure.safeParse(result).data?.error;
  return typeof error === 'string' ? error : error?.message;
}

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function chatAccess(request: NextRequest, context: Context) {
  const user = await getUserFromApiRequest(request);
  if (!user) return { error: reply({ error: 'unauthorized' }, 401) } as const;
  const { tripId } = await context.params;
  const trip = isUuid(tripId) && await prisma.trip.findUnique({
    where: { id: tripId },
    select: { id: true, name: true, timezone: true, startDate: true, endDate: true },
  });
  if (!trip) return { error: reply({ error: 'not_found' }, 404) } as const;
  return { user, trip } as const;
}

export async function GET(request: NextRequest, context: Context) {
  const access = await chatAccess(request, context);
  if (access.error) return access.error;
  const before = request.nextUrl.searchParams.get('before');
  const tripId = access.trip.id;
  const cursor = before && isUuid(before) ? await prisma.plannerChatMessage.findFirst({
    where: { tripId, id: before }, select: { id: true },
  }) : null;
  if (before && !cursor) return reply({ error: 'not_found' }, 404);
  const watch = (request.nextUrl.searchParams.get('watch') ?? '').split(',').filter(isUuid).slice(0, 60);
  const recent = await prisma.plannerChatMessage.findMany({
    where: { tripId }, orderBy: [...orderBy], take: 61,
    ...(cursor ? { cursor, skip: 1 } : {}),
    include: { author, attachments: chatAttachmentSummary },
  });
  const calendar = await getTripGoogleCalendarStatus(tripId);
  return reply({
    enabled: !!plannerChatKey(),
    calendar: { ...calendar, canManage: access.user.role === 'ADMIN' },
    messages: recent.slice(0, 60).reverse().map(({ id, role, body, action, status, author, createdAt, attachments }) => ({
      id, role, body, action, status, author: author?.username ?? null, createdAt, attachments,
    })),
    hasEarlier: recent.length > 60,
    changes: watch.length ? (await prisma.plannerChatMessage.findMany({
      where: { tripId, id: { in: watch }, role: 'CHANGE' },
      select: { id: true, status: true, author, action: true },
    })).map(({ id, status, author, action }) => ({ id, status, action, author: author?.username ?? null })) : [],
  });
}

export async function POST(request: NextRequest, context: Context) {
  // Browser requests use same-origin cookies. Native clients use the Trails bearer session.
  const mediaType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const multipart = mediaType === 'multipart/form-data';
  const fetchSite = request.headers.get('sec-fetch-site');
  const bearer = /^Bearer /i.test(request.headers.get('authorization') ?? '');
  // Multipart forms are simple browser requests and can be sent cross-origin
  // without CORS. Allow same-origin browser forms or native bearer clients.
  if (fetchSite === 'cross-site' || (mediaType !== 'application/json' && !multipart) ||
      (multipart && !bearer && fetchSite !== 'same-origin' &&
       request.headers.get('origin') !== request.nextUrl.origin)) {
    return reply({ error: 'invalid_request' }, 400);
  }
  const access = await chatAccess(request, context);
  if (access.error) return access.error;
  const { trip, user } = access;
  async function runAction(action: ChatAction) {
    return plannerTools.get(action.name)!.call(user, request.nextUrl.origin, action.args);
  }
  type Input = z.infer<typeof requestSchema>;
  let input: Input;
  let attachments: Prisma.PlannerChatAttachmentCreateWithoutMessageInput[] = [];
  if (multipart) {
    if (!plannerChatKey()) return reply({ error: 'not_configured' }, 503);
    const parsed = await chatMultipart(request);
    if (!parsed.input) return reply({ error: parsed.error }, parsed.status);
    input = parsed.input;
    attachments = parsed.attachments;
  } else {
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return reply({ error: 'invalid_request' }, 400);
    input = parsed.data;
  }

  if (input.type !== 'message') {
    // Writers use the existing Trails operation, with its own transaction and
    // file handling. Keep the claim durable before calling it so a lost reply
    // can never replay a write. Serialize proposals within the trip.
    return prisma.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${'trails-chat-changes:' + trip.id}, 0)) AS acquired
      `;
      if (!lock?.acquired) return reply({ error: 'chat_busy' }, 409);

      const message = await prisma.plannerChatMessage.findFirst({
        where: { id: input.id, tripId: trip.id, role: 'CHANGE', status: 'PENDING' },
      });
      if (!message) return reply({ error: 'already_handled' }, 409);
      const claim = await prisma.plannerChatMessage.updateMany({
        where: { id: message.id, status: 'PENDING' },
        data: { status: input.type === 'dismiss' ? 'DISMISSED' : 'APPLYING', authorId: user.id },
      });
      if (claim.count === 0) return reply({ error: 'already_handled' }, 409);
      if (input.type === 'dismiss') return reply({ ok: true });

      let success = false;
      let detail: string | undefined;
      try {
        const proposed = chatActionSchema.parse(message.action);
        if (isGoogleCalendarProposal(proposed.name)) {
          const calendar = await openTripGoogleCalendar(trip.id);
          const outcome = calendar ? await applyGoogleCalendarChange(limitGoogleCalendarRequests(calendar), proposed, trip.timezone).catch(() => ({ error: googleRequestFailed }))
            : { error: calendarUnavailable };
          success = 'applied' in outcome;
          if (!success) detail = outcome.error;
        } else {
          const { action, error } = await prepareChatAction(trip.id, proposed.name, proposed.args);
          if (!action) {
            detail = error;
          } else if (action.version === proposed.version) {
            const result = await runAction(action);
            success = !result.isError;
            if (!success) detail = failureDetail(result.structuredContent?.result);
          }
        }
      } catch (error) {
        console.error('Could not apply a planner chat change', error instanceof Error ? error.name : 'Unknown');
      }
      const failure = detail && message.action && !Array.isArray(message.action) && typeof message.action === 'object'
        ? { action: { ...message.action, failureDetail: detail } as Prisma.InputJsonObject }
        : {};
      await prisma.plannerChatMessage.update({
        where: { id: message.id }, data: { status: success ? 'APPLIED' : 'FAILED', ...failure },
      });
      return success ? reply({ ok: true }) : reply({ error: 'change_failed', detail }, 409);
    }, { timeout: 30_000 });
  }

  const key = plannerChatKey();
  if (!key) return reply({ error: 'not_configured' }, 503);
  const submitted = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'trails-chat:' + trip.id}, 0))::text`;
    const recent = new Date(Date.now() - 70_000);
    const existing = await tx.plannerChatMessage.findFirst({
      where: { OR: [{ id: input.id }, { tripId: trip.id, role: 'USER', status: 'APPLYING', createdAt: { gte: recent } }] },
      select: { id: true },
    });
    if (existing) return null;
    return tx.plannerChatMessage.create({
      data: {
        id: input.id, tripId: trip.id, authorId: user.id, role: 'USER', body: input.text, status: 'APPLYING',
        ...(attachments.length ? { attachments: { create: attachments } } : {}),
      },
      include: { author, attachments: chatAttachmentSummary },
    });
  });
  if (!submitted) return reply({ error: 'chat_busy' }, 409);

  const sentMessage = {
    id: submitted.id, role: submitted.role, body: submitted.body, createdAt: submitted.createdAt,
    author: submitted.author?.username ?? null, attachments: submitted.attachments,
  };
  const addedTitles: string[] = [];
  const failedAdditions = new Map<string, Prisma.PlannerChatMessageCreateManyInput>();
  const calendarRecords = new Map<string, {
    outcome: CalendarOutcome; record: Prisma.PlannerChatMessageCreateManyInput;
  }>();
  async function timelineSummary(pending: number, rejected: boolean, notes?: string) {
    const { plannerChat } = (await import(`@/messages/${user.locale}.json`)).default;
    const t = createTranslator({ locale: user.locale, messages: plannerChat });
    const outcomes = [];
    if (addedTitles.length) {
      const titles = new Intl.ListFormat(user.locale).format(addedTitles);
      outcomes.push(t('timelineSavedSummary', { count: addedTitles.length, titles }));
    }
    const calendarOutcomes = [...calendarRecords.values()].map(({ outcome }) => outcome);
    const onCalendar = calendarOutcomes.flatMap((outcome) => 'applied' in outcome ? [outcome.title] : []);
    const calendarFailures = calendarOutcomes.length - onCalendar.length;
    if (onCalendar.length) outcomes.push(t('calendarSavedSummary', {
      titles: new Intl.ListFormat(user.locale).format(onCalendar),
    }));
    if (calendarFailures) outcomes.push(t('calendarFailedSummary', { count: calendarFailures }));
    if (pending) outcomes.push(t('timelinePendingSummary', { count: pending }));
    if (failedAdditions.size) outcomes.push(t('timelineFailedSummary', { count: failedAdditions.size }));
    if (rejected) outcomes.push(t('timelineRejectedSummary'));
    if (notes) outcomes.push(notes);
    return outcomes.join('\n\n');
  }

  try {
    const [history, files, calendarConnection] = await Promise.all([prisma.plannerChatMessage.findMany({
      where: { tripId: trip.id, id: { not: submitted.id }, OR: [
        { role: { in: ['USER', 'ASSISTANT'] } },
        { role: 'CHANGE', body: addTimelineEntry, status: 'APPLIED' },
      ] },
      orderBy: [...orderBy], take: 19, include: { author, attachments: chatAttachmentSummary },
    }), prisma.plannerChatAttachment.findMany({
      where: { message: { tripId: trip.id, id: { not: submitted.id } } },
      orderBy: [{ message: { createdAt: 'desc' } }, { position: 'asc' }], take: 20,
      select: chatAttachmentSummary.select,
    }), openTripGoogleCalendar(trip.id).catch(() => null)]);
    const calendar = calendarConnection && limitGoogleCalendarRequests(calendarConnection);
    async function addToCalendar(raw: unknown): Promise<CalendarOutcome> {
      const input = parseCalendarAddition(raw);
      if (!input) return { error: 'Provide complete Google Calendar dates or a Trails timeline entry ID.' };
      const entry = input.timelineEntryId ? await prisma.timelineEntry.findFirst({
        where: { id: input.timelineEntryId, tripId: trip.id, isPrivate: false, entryType: { not: 'BLOG_POST' } },
        select: { id: true, title: true, entryType: true, startAt: true, endAt: true,
          startTimezone: true, endTimezone: true, locationName: true },
      }) : null;
      if (!entry && !input.data) return { error: 'That shared timeline entry is unavailable in this trip.' };
      let data = input.data;
      if (entry) {
        try { data = calendarFieldsFromTimeline(entry, trip.timezone); }
        catch (error) { if (!(error instanceof RangeError)) throw error; }
      }
      const key = entry ? `trails-entry:${entry.id}`
        : `trails-chat:${JSON.stringify([data?.title, data?.start, data?.end, data?.location])}`;
      const previous = calendarRecords.get(key)?.outcome;
      if (previous && 'applied' in previous) return previous;
      const outcome = !data ? { error: ambiguousCalendarTime } : calendar
        ? await createGoogleEvent(calendar, data, entry ? { timelineEntryId: entry.id } : { tripId: trip.id }, trip.timezone)
          .catch(() => ({ error: googleRequestFailed }))
        : { error: calendarUnavailable };
      const action = {
        name: addCalendarEvent,
        args: { data: data ? { title: data.title, start: data.start, end: data.end,
          ...(data.location && { location: data.location }) } : { title: entry?.title } },
        ...('applied' in outcome ? { calendarEventId: outcome.eventId } : { failureDetail: outcome.error }),
      };
      calendarRecords.set(key, { outcome, record: {
        tripId: trip.id, role: 'CHANGE', body: addCalendarEvent, authorId: user.id,
        status: 'applied' in outcome ? 'APPLIED' : 'FAILED', action: action as Prisma.InputJsonObject,
      } });
      return outcome;
    }
    const result = await generatePlannerReply(trip, [...history.reverse(), submitted], key, attachments, files, async (action) => {
      const fields = z.record(z.unknown()).parse(action.args.data);
      const eventKey = JSON.stringify([fields.title, fields.startAt, fields.locationName]);
      const response = await createTimelineEntry(action.args.data, (entry) => ({
        role: 'CHANGE', body: action.name, status: 'APPLIED', authorId: user.id,
        action: { ...action, addedEntryId: entry.id } as Prisma.InputJsonObject,
      }));
      const result: unknown = await response.json();
      if (!response.ok) {
        const detail = failureDetail(result) ?? 'The timeline entry could not be saved.';
        failedAdditions.set(eventKey, {
          tripId: trip.id, role: 'CHANGE', body: action.name, status: 'FAILED', authorId: user.id,
          action: { ...action, failureDetail: detail } as Prisma.InputJsonObject,
        });
        return { error: detail };
      }
      const entry = createdEntry.parse(result);
      failedAdditions.delete(eventKey);
      addedTitles.push(entry.title);
      return { applied: true, entryId: entry.id };
    }, {
      connected: !!calendar,
      read: (raw) => calendar ? listGoogleCalendar(calendar, raw, trip).catch(() => ({ error: googleRequestFailed }))
        : Promise.resolve({ error: calendarUnavailable }),
      add: addToCalendar,
      prepare: (name, raw) => calendar
        ? prepareGoogleCalendarChange(calendar, name, raw, trip.timezone).catch(() => ({ error: googleRequestFailed }))
        : Promise.resolve({ error: calendarUnavailable }),
    });
    const records: Prisma.PlannerChatMessageCreateManyInput[] = result.proposals.map((action) => ({
      tripId: trip.id, role: 'CHANGE', body: action.name, status: 'PENDING', action: action as Prisma.InputJsonObject,
    }));
    records.push(...failedAdditions.values(), ...[...calendarRecords.values()].map(({ record }) => record));
    const hasTimelineProposal = result.proposals.some(({ name }) => name === editTimelineEntry || name === 'delete_timeline_entry' || isGoogleCalendarProposal(name));
    const hasTimelineOutcome = addedTitles.length || hasTimelineProposal || failedAdditions.size || calendarRecords.size || result.rejectedTimelineEdit;
    let text = result.text;
    if (hasTimelineOutcome) {
      const notes = result.text.match(/^<planner_notes>([\s\S]*?)<\/planner_notes>$/)?.[1].trim();
      text = await timelineSummary(result.proposals.length, result.rejectedTimelineEdit, notes);
    }
    if (text) records.unshift({ tripId: trip.id, role: 'ASSISTANT', body: text });
    await prisma.$transaction([
      prisma.plannerChatMessage.createMany({
        data: records.map((record, index) => ({ ...record, createdAt: new Date(Date.now() + index) })),
      }),
      prisma.plannerChatMessage.update({ where: { id: submitted.id }, data: { status: null } }),
    ]);
    return reply({ ok: true, timelineAdded: addedTitles.length, message: { ...sentMessage, status: null } });
  } catch (error) {
    console.error('Could not generate a planner reply', error instanceof Error ? error.message.split('\n')[0].slice(0, 120) : 'Unknown');
    const records = [...failedAdditions.values(), ...[...calendarRecords.values()].map(({ record }) => record)];
    if (addedTitles.length || failedAdditions.size || calendarRecords.size) {
      records.push({ tripId: trip.id, role: 'ASSISTANT', body: await timelineSummary(0, false) });
    }
    await prisma.$transaction([
      prisma.plannerChatMessage.createMany({ data: records }),
      prisma.plannerChatMessage.update({ where: { id: submitted.id }, data: { status: 'FAILED' } }),
    ]);
    return reply({ error: 'ai_unavailable', timelineAdded: addedTitles.length, message: { ...sentMessage, status: 'FAILED' } }, 502);
  }
}
