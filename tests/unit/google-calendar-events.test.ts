import { describe, expect, it, vi } from 'vitest';
import { ambiguousCalendarTime, createGoogleEvent } from '@/lib/planner/google-calendar-tools';

describe('Google Calendar event dates', () => {
  const identity = { tripId: 'test-trip' };
  const timeZone = 'Europe/Stockholm';
  const client = () => ({
    id: 'travel', name: 'Travel', timeZone,
    request: vi.fn(async (_path: string, init?: RequestInit) => Response.json(JSON.parse(String(init?.body)))),
  });

  it.each(['2026-03-29T02:30', '2026-10-25T02:30'])('rejects an ambiguous or missing local time %s', async (dateTime) => {
    const calendar = client();
    const result = await createGoogleEvent(calendar, { title: 'Museum',
      start: { dateTime }, end: { dateTime: dateTime.slice(0, 10) + 'T04:30' },
    }, identity, timeZone);
    expect(result).toEqual({ error: ambiguousCalendarTime });
    expect(calendar.request).not.toHaveBeenCalled();
  });

  it('preserves milliseconds and gives the same event ID to a retry using an explicit offset', async () => {
    const calendar = client();
    const implicit = { title: 'Museum',
      start: { dateTime: '2026-12-06T09:00:00.125' }, end: { dateTime: '2026-12-06T10:00' },
    };
    const explicit = { ...implicit, start: { dateTime: '2026-12-06T09:00:00.125+01:00' } };
    expect(await createGoogleEvent(calendar, implicit, identity, timeZone))
      .toEqual(await createGoogleEvent(calendar, explicit, identity, timeZone));
    const start = JSON.parse(String(calendar.request.mock.calls[0][1]?.body)).start;
    expect(start).toEqual({ dateTime: '2026-12-06T08:00:00.125Z', timeZone });
  });
});
