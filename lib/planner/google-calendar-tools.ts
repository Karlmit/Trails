import { createHash } from 'node:crypto';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import type { TripGoogleCalendarClient } from '@/lib/google-calendar';
import { tripLocalNow, zonedWallClockToUtc } from '@/lib/trip-status';
import { isValidTimezone } from '@/lib/validation';
import type { ChatAction } from './chat-tools';

export const readCalendar = 'read_google_calendar';
export const addCalendarEvent = 'create_google_calendar_event';
export const editCalendarEvent = 'update_google_calendar_event';
export const deleteCalendarEvent = 'delete_google_calendar_event';

const eventId = z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/);
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
const dateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/)
  .refine((value) => dateOnly.safeParse(value.slice(0, 10)).success && Number.isFinite(Date.parse(value)));
const timezone = z.string().max(100).refine(isValidTimezone);
const endpoint = z.union([
  z.object({ date: dateOnly }).strict(),
  z.object({ dateTime, timeZone: timezone.optional() }).strict(),
]);
const fields = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  location: z.string().trim().max(200).optional(),
  start: endpoint,
  end: endpoint,
}).strict();
const editFields = fields.partial().refine((data) => Object.keys(data).length > 0 &&
  (data.start === undefined) === (data.end === undefined), 'Provide both start and end when changing an event’s time.');
const readInput = z.object({
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  pageToken: z.string().min(1).max(2048).optional(),
}).strict();
const addInput = z.object({ data: fields.optional(), timelineEntryId: z.string().uuid().optional() })
  .strict().refine(({ data, timelineEntryId }) => !!data !== !!timelineEntryId);
const editInput = z.object({ eventId, data: editFields }).strict();
const deleteInput = z.object({ eventId }).strict();
type CalendarMutationInput = { eventId: string; data?: z.infer<typeof editFields> };

function functionTool(name: string, description: string, schema: z.ZodTypeAny) {
  return {
    type: 'function', name, description, strict: false,
    parameters: zodToJsonSchema(schema, { target: 'jsonSchema7', $refStrategy: 'none' }),
  };
}

export const googleCalendarChatTools = [
  functionTool(readCalendar, 'Read up to 20 events on the trip’s selected Google Calendar. Use local dates, with an exclusive to date. Follow nextPageToken to see more. Without dates the tool uses the trip dates.', readInput),
  functionTool(addCalendarEvent, 'Add an explicitly requested event to the selected Google Calendar now. Pass data for a calendar-only event, or timelineEntryId to copy an existing shared Trails timeline entry without duplicating it. Provide both endpoints. All-day end dates are exclusive.', addInput),
  functionTool(editCalendarEvent, 'Propose editing a specific event already read from the selected Google Calendar. Include both start and end if changing the schedule. The traveler must approve.', editInput),
  functionTool(deleteCalendarEvent, 'Propose deleting a specific event already read from the selected Google Calendar. Only use on explicit request. The traveler must approve.', deleteInput),
];

const providerEndpoint = z.object({ date: z.string().optional(), dateTime: z.string().optional(), timeZone: z.string().optional() });
const providerEvent = z.object({
  id: eventId,
  etag: z.string().optional(),
  summary: z.string().optional(),
  start: providerEndpoint.optional(),
  end: providerEndpoint.optional(),
  location: z.string().optional(),
  status: z.string().optional(),
  visibility: z.string().optional(),
  locked: z.boolean().optional(),
  eventType: z.string().optional(),
  recurringEventId: z.string().optional(),
  extendedProperties: z.object({ private: z.object({ trailsKey: z.string().optional() }).optional() }).optional(),
});
const providerList = z.object({ items: z.array(z.unknown()).default([]), nextPageToken: z.string().optional() });
type ProviderEvent = z.infer<typeof providerEvent>;

export type CalendarOutcome = { applied: true; eventId: string; title: string; existing?: true } | { error: string };
export const calendarUnavailable = 'This trip has no connected Google Calendar. A Trails admin can choose one in Calendar settings.';

const unavailableEvent = 'That event is not available for changes on the connected calendar.';
const eventFields = 'id,etag,summary,start,end,location,status,visibility,locked,eventType,recurringEventId';

function visible(event: ProviderEvent) {
  return event.status !== 'cancelled' && event.visibility !== 'private' && event.visibility !== 'confidential';
}

function requestError(response: Response) {
  if (response.status === 401 || response.status === 403) return 'Google Calendar access was denied. Check the calendar permissions or reconnect from Trails.';
  if (response.status === 404 || response.status === 410) return 'Google Calendar could not find this calendar or event.';
  if (response.status === 412) return 'The Google Calendar event changed after this proposal. Ask the planner for a fresh proposal.';
  if (response.status === 400) return 'Google Calendar rejected the event details. Check the dates and times.';
  return 'Google Calendar could not complete the request. Try again.';
}

export const googleRequestFailed = 'Trails could not reach Google Calendar or refresh its access. Check the connection and try again.';

export function limitGoogleCalendarRequests(client: TripGoogleCalendarClient): TripGoogleCalendarClient {
  let deadline: AbortSignal | undefined;
  return {
    ...client,
    request(path, init) {
      deadline ??= AbortSignal.timeout(16_000);
      return client.request(path, { ...init, signal: deadline });
    },
  };
}

const dayAfter = (date: Date) => new Date(date.getTime() + 86_400_000);
const dayKey = (date: Date) => date.toISOString().slice(0, 10);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export async function listGoogleCalendar(
  client: TripGoogleCalendarClient, raw: unknown, trip: { startDate: Date; endDate: Date; timezone: string },
) {
  const query = readInput.safeParse(raw);
  if (!query.success) return { error: 'Use dates in YYYY-MM-DD format.' };
  const timeMin = new Date((query.data.from ?? dayKey(trip.startDate)) + 'T00:00:00Z');
  const timeMax = new Date((query.data.to ?? dayKey(dayAfter(trip.endDate))) + 'T00:00:00Z');
  if (timeMax <= timeMin) return { error: 'The last date must follow the first date.' };
  const params = new URLSearchParams({
    timeMin: zonedWallClockToUtc(timeMin, trip.timezone).toISOString(),
    timeMax: zonedWallClockToUtc(timeMax, trip.timezone).toISOString(),
    singleEvents: 'true', orderBy: 'startTime', maxResults: '20', fields: `items(${eventFields}),nextPageToken`,
  });
  if (query.data.pageToken) params.set('pageToken', query.data.pageToken);
  const response = await client.request('/events?' + params);
  if (!response.ok) return { error: requestError(response) };
  const result = providerList.parse(await response.json());
  const items = result.items.flatMap((row) => {
    const event = providerEvent.safeParse(row).data;
    if (!event || !visible(event)) return [];
    return [{
      id: event.id, title: event.summary, start: event.start, end: event.end, location: event.location,
      repeatInstance: !!event.recurringEventId,
    }];
  });
  return { calendar: client.name, items, nextPageToken: result.nextPageToken ?? null };
}

export const ambiguousCalendarTime = 'That local time is skipped or repeated in its time zone. Specify an unambiguous time or an explicit offset.';
function calendarWallClockToUtc(literal: Date, zone: string) {
  const millis = literal.getUTCMilliseconds();
  const wholeSecond = literal.getTime() - millis;
  const candidates = new Set<number>();
  // Sample both sides of a possible clock change and round-trip each candidate.
  for (const shift of [-86_400_000, 0, 86_400_000]) {
    const sample = wholeSecond + shift;
    const offset = tripLocalNow(new Date(sample), zone).getTime() - sample;
    const candidate = wholeSecond - offset;
    if (tripLocalNow(new Date(candidate), zone).getTime() === wholeSecond) candidates.add(candidate);
  }
  if (candidates.size !== 1) throw new RangeError(ambiguousCalendarTime);
  return new Date([...candidates][0] + millis);
}

function invalidDates(error: unknown) {
  return error instanceof RangeError && error.message === ambiguousCalendarTime ? ambiguousCalendarTime
    : 'Use a start and end of the same kind, with the end later than the start.';
}

function toProviderEndpoint(value: z.infer<typeof endpoint>, defaultTimezone: string) {
  if ('date' in value) return { value, epoch: Date.parse(value.date) };
  const timeZone = value.timeZone ?? defaultTimezone;
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(value.dateTime);
  const instant = zoned ? new Date(value.dateTime) : calendarWallClockToUtc(new Date(value.dateTime + 'Z'), timeZone);
  return { value: { dateTime: instant.toISOString(), timeZone }, epoch: instant.getTime() };
}

type CalendarFields = { summary?: string; description?: string; location?: string;
  start?: z.infer<typeof endpoint>; end?: z.infer<typeof endpoint> };

function normalizeFields(data: z.infer<typeof editFields>, defaultTimezone: string): CalendarFields {
  const { title, description, location, start, end } = data;
  const base = { summary: title, description, location };
  if (!start || !end) return base;
  if (('date' in start) !== ('date' in end)) throw new Error('Mixed event date types');
  const from = toProviderEndpoint(start, defaultTimezone);
  const to = toProviderEndpoint(end, defaultTimezone);
  if (to.epoch <= from.epoch) throw new Error('Reversed event dates');
  return { ...base, start: from.value, end: to.value };
}

export async function createGoogleEvent(
  client: TripGoogleCalendarClient, data: z.infer<typeof fields>,
  identity: { timelineEntryId: string } | { tripId: string }, defaultTimezone: string,
): Promise<CalendarOutcome> {
  let payload;
  try { payload = normalizeFields(data, defaultTimezone); }
  catch (error) { return { error: invalidDates(error) }; }
  const id = 'timelineEntryId' in identity ? digest('trails-entry:' + identity.timelineEntryId)
    : digest(JSON.stringify(['trails-calendar', identity.tripId, payload.summary, payload.start, payload.end, payload.location]));
  const response = await client.request('/events?sendUpdates=none', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, id, extendedProperties: { private: { trailsKey: id } } }),
  });
  if (response.status === 409) {
    await response.body?.cancel();
    const existing = await client.request('/events/' + id);
    if (!existing.ok) return { error: requestError(existing) };
    const event = providerEvent.parse(await existing.json());
    if (!visible(event) || event.extendedProperties?.private?.trailsKey !== id) {
      return { error: 'Google Calendar reported an event conflict.' };
    }
    return { applied: true, eventId: event.id, title: event.summary ?? data.title, existing: true };
  }
  if (!response.ok) return { error: requestError(response) };
  const event = providerEvent.parse(await response.json());
  return { applied: true, eventId: event.id, title: event.summary ?? data.title };
}

type TimelineFields = {
  title: string; entryType: string; startAt: Date; endAt: Date | null;
  startTimezone: string | null; endTimezone: string | null; locationName: string | null;
};
export function calendarFieldsFromTimeline(entry: TimelineFields, tripTimezone: string): z.infer<typeof fields> {
  // A Trails endpoint with a declared zone already stores its real UTC instant.
  // An endpoint without one stores the local digits as UTC; resolve it in the trip zone.
  const base = { title: entry.title, location: entry.locationName ?? undefined };
  // Date-only Notes and activities entered without a time stay all-day.
  if (entry.entryType === 'NOTE' || (entry.entryType === 'ACTIVITY' && !entry.endAt &&
    entry.startAt.toISOString().slice(11) === '00:00:00.000Z')) {
    return { ...base, start: { date: dayKey(entry.startAt) }, end: { date: dayKey(dayAfter(entry.startAt)) } };
  }
  const instant = (date: Date, zone: string | null) => zone ? date : calendarWallClockToUtc(date, tripTimezone);
  const end = entry.endAt && instant(entry.endAt, entry.endTimezone);
  const start = instant(entry.startAt, entry.startTimezone);
  const endInstant = end && end.getTime() !== start.getTime() ? end : new Date(start.getTime() + 3_600_000);
  return {
    ...base,
    start: { dateTime: start.toISOString(), timeZone: entry.startTimezone ?? tripTimezone },
    end: { dateTime: endInstant.toISOString(),
      timeZone: endInstant === end ? entry.endTimezone ?? tripTimezone : entry.startTimezone ?? tripTimezone },
  };
}

export function parseCalendarAddition(raw: unknown) {
  return addInput.safeParse(raw).data;
}

export function isGoogleCalendarProposal(name: string) {
  return name === editCalendarEvent || name === deleteCalendarEvent;
}

async function currentEvent(client: TripGoogleCalendarClient, id: string) {
  const response = await client.request('/events/' + encodeURIComponent(id));
  if (!response.ok) return { error: requestError(response) };
  const event = providerEvent.safeParse(await response.json()).data;
  if (!event?.etag || !visible(event) || event.locked || (event.eventType && event.eventType !== 'default')) {
    return { error: unavailableEvent };
  }
  return { event, version: digest(JSON.stringify([client.id, event.etag])) };
}

export async function prepareGoogleCalendarChange(client: TripGoogleCalendarClient, name: string, raw: unknown, tripTimezone: string) {
  const input: CalendarMutationInput | undefined = (name === editCalendarEvent ? editInput : deleteInput).safeParse(raw).data;
  if (!input) return { error: 'Use an event ID and valid changes from the selected calendar.' };
  if (input.data) {
    try {
      const normalized = normalizeFields(input.data, tripTimezone);
      if (normalized.start && normalized.end) {
        input.data = { ...input.data, start: normalized.start, end: normalized.end };
      }
    }
    catch (error) { return { error: invalidDates(error) }; }
  }
  const current = await currentEvent(client, input.eventId);
  if (!current.event) return { error: current.error };
  const start = current.event.start?.date ?? current.event.start?.dateTime;
  const end = current.event.end?.date ?? current.event.end?.dateTime;
  const schedule = [start, end].filter(Boolean).join(' → ');
  const action: ChatAction = {
    name, args: input, target: [current.event.summary ?? 'Google Calendar event', schedule, client.name]
      .filter(Boolean).join(' · '),
    version: current.version,
  };
  return { action };
}

export async function applyGoogleCalendarChange(client: TripGoogleCalendarClient, action: ChatAction, tripTimezone: string) {
  const editing = action.name === editCalendarEvent;
  const input: CalendarMutationInput | undefined = (editing ? editInput : deleteInput).safeParse(action.args).data;
  if (!input) return { error: 'The Google Calendar proposal is invalid.' };
  const current = await currentEvent(client, input.eventId);
  if (!current.event) return { error: current.error };
  if (current.version !== action.version) return { error: 'The calendar or event changed. Ask the planner for a fresh proposal.' };
  const headers: Record<string, string> = { 'If-Match': current.event.etag! };
  let body: string | undefined;
  if (input.data) {
    try { body = JSON.stringify(normalizeFields(input.data, tripTimezone)); }
    catch (error) { return { error: invalidDates(error) }; }
    headers['Content-Type'] = 'application/json';
  }
  const response = await client.request('/events/' + encodeURIComponent(input.eventId) + '?sendUpdates=none',
    { method: editing ? 'PATCH' : 'DELETE', headers, body });
  if (!response.ok) return { error: requestError(response) };
  await response.body?.cancel();
  return { applied: true };
}
