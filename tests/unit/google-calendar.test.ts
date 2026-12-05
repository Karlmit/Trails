import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as callback } from '@/app/api/v1/google-calendar/callback/route';
import { POST as manage } from '@/app/api/v1/trips/[tripId]/google-calendar/route';
import {
  getTripGoogleCalendarStatus,
  getWritableTripGoogleCalendars,
  googleCalendarConfig,
  googleCalendarScopes,
  openTripGoogleCalendar,
  saveGoogleCalendarConnection,
} from '@/lib/google-calendar';

const mocks = vi.hoisted(() => ({
  validateSession: vi.fn(),
  trip: { findUnique: vi.fn() },
  tripGoogleCalendarConnection: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
}));
vi.mock('@/lib/session', () => ({
  SESSION_COOKIE_NAME: 'trails_session',
  validateSession: mocks.validateSession,
}));
vi.mock('@/lib/prisma', () => ({ prisma: mocks }));

const origin = 'https://trails.example.com';
const tripId = 'c49c2b9c-9a65-45f6-a6df-739392306e49';
const calendarId = 'trip@example.com';
const cookieName = '__Secure-trails_google_calendar';
const admin = { user: { id: 'alice', role: 'ADMIN' }, session: { id: 'one' } };
const scopes = googleCalendarScopes.join(' ');
const tokens = {
  access_token: 'access-token',
  refresh_token: 'refresh-token',
  expires_in: 3600,
  scope: scopes,
};
const fetchMock = vi.fn<typeof fetch>();
const connections = mocks.tripGoogleCalendarConnection;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('TRAILS_GOOGLE_CALENDAR_ORIGIN', origin);
  vi.stubEnv('TRAILS_GOOGLE_CALENDAR_CLIENT_ID', 'client-id');
  vi.stubEnv('TRAILS_GOOGLE_CALENDAR_CLIENT_SECRET', 'client-secret');
  vi.stubEnv('TRAILS_GOOGLE_CALENDAR_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64url'));
  mocks.trip.findUnique.mockResolvedValue({ id: tripId });
  mocks.validateSession.mockImplementation(async (token) => {
    switch (token) {
      case 'session-a': return admin;
      case 'session-a2': return { ...admin, session: { id: 'two' } };
      case 'session-b': return { ...admin, user: { ...admin.user, id: 'bob' } };
      case 'session-reader': return { ...admin, user: { ...admin.user, role: 'USER' } };
      default: return null;
    }
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function manageCalendar(action: string, {
  from = origin, session = 'session-a', id = calendarId,
} = {}) {
  const request = new NextRequest(origin + '/api/v1/trips/' + tripId + '/google-calendar', {
    method: 'POST',
    headers: { Origin: from, Cookie: 'trails_session=' + session },
    body: new URLSearchParams({ action, calendarId: id, calendarName: 'Forged name' }),
  });
  return manage(request, { params: Promise.resolve({ tripId }) });
}

async function beginFlow() {
  const response = await manageCalendar('connect');
  const url = new URL(response.headers.get('location')!);
  const cookie = response.cookies.get(cookieName)!;
  return { url, cookie, state: url.searchParams.get('state')! };
}

function finishFlow(state: string, cookie: { value: string }, session = 'session-a') {
  const url = new URL('/api/v1/google-calendar/callback', origin);
  url.search = new URLSearchParams({ state, code: 'google-code' }).toString();
  const request = new NextRequest(url, {
    headers: {
      Cookie: `trails_session=${session}; ${cookieName}=${cookie.value}`,
      Authorization: 'Bearer session-a',
    },
  });
  return callback(request);
}

async function mockSavedConnection(overrides: { calendarId?: string; calendarName?: string } = {}) {
  await saveGoogleCalendarConnection(googleCalendarConfig()!, tripId, admin.user.id, tokens.refresh_token);
  const { create } = connections.upsert.mock.calls[0][0];
  const connection = { ...create, ...overrides };
  connections.findUnique.mockResolvedValue(connection);
  return connection;
}

describe('Google Calendar authorization', () => {
  it('requires an administrator browser session and the configured origin for management writes', async () => {
    expect((await manageCalendar('connect', { from: 'https://elsewhere.example.com' })).status).toBe(403);
    expect((await manageCalendar('select', { session: 'session-reader' })).status).toBe(403);
    expect((await manageCalendar('disconnect', { from: 'null' })).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(connections.deleteMany).not.toHaveBeenCalled();
  });

  it('exchanges the code using PKCE and stores only an encrypted refresh token for the trip', async () => {
    const { state, cookie, url } = await beginFlow();
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('redirect_uri')).toBe(origin + '/api/v1/google-calendar/callback');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('scope')).toBe(scopes);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600 });
    fetchMock.mockResolvedValueOnce(Response.json(tokens));

    const response = await finishFlow(state, cookie);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(origin + '/trips/' + tripId + '/planner-chat/calendar?result=connected');
    expect(response.cookies.get(cookieName)?.maxAge).toBe(0);
    const [endpoint, request] = fetchMock.mock.calls[0];
    const grant = request?.body as URLSearchParams;
    expect(endpoint).toBe('https://oauth2.googleapis.com/token');
    expect(grant.get('code')).toBe('google-code');
    expect(createHash('sha256').update(grant.get('code_verifier')!).digest('base64url'))
      .toBe(url.searchParams.get('code_challenge'));

    expect(connections.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tripId },
      create: {
        tripId, connectedById: admin.user.id, encryptedRefreshToken: expect.stringMatching(/^v1\./),
        calendarId: null, calendarName: null, calendarTimeZone: null,
      },
    }));
    expect(JSON.stringify(connections.upsert.mock.calls)).not.toContain(tokens.refresh_token);
    expect(JSON.stringify(connections.upsert.mock.calls)).not.toContain(tokens.access_token);
  });

  it('rejects forged, expired, wrong-user, wrong-session and non-admin callbacks before using the code', async () => {
    const { state, cookie } = await beginFlow();
    expect((await finishFlow('A'.repeat(43), cookie)).status).toBe(400);
    expect((await finishFlow(state, { value: 'forged' })).status).toBe(400);
    expect((await finishFlow(state, cookie, 'session-a2')).status).toBe(400);
    expect((await finishFlow(state, cookie, 'session-b')).status).toBe(400);
    expect((await finishFlow(state, cookie, 'session-reader')).status).toBe(403);
    expect((await finishFlow(state, cookie, 'missing')).status).toBe(403);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000);
    expect((await finishFlow(state, cookie)).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(connections.upsert).not.toHaveBeenCalled();
  });

  it('rejects results if Google grants incomplete scopes or the Trails session loses admin access', async () => {
    const { state, cookie } = await beginFlow();
    fetchMock.mockResolvedValueOnce(Response.json({ ...tokens, scope: googleCalendarScopes[0] }));
    expect((await finishFlow(state, cookie)).headers.get('location')).toContain('result=consent-failed');

    fetchMock.mockImplementationOnce(async () => {
      mocks.validateSession.mockResolvedValue({ ...admin, user: { ...admin.user, role: 'USER' } });
      return Response.json(tokens);
    });
    expect((await finishFlow(state, cookie)).status).toBe(403);
    expect(connections.upsert).not.toHaveBeenCalled();
  });
});

describe('Google Calendar selection', () => {
  it('returns writable calendars across pages, using provider metadata', async () => {
    await mockSavedConnection();
    fetchMock.mockResolvedValueOnce(Response.json(tokens));
    fetchMock.mockResolvedValueOnce(Response.json({
      items: [{ id: 'readonly', accessRole: 'reader' }, { id: calendarId, accessRole: 'writer', summary: 'Trip' }],
      nextPageToken: 'next',
    }));
    fetchMock.mockResolvedValueOnce(Response.json({
      items: [{ id: 'owned', accessRole: 'owner', summary: 'Personal', summaryOverride: 'My calendar', timeZone: 'Europe/Stockholm' }],
    }));

    expect(await getWritableTripGoogleCalendars(googleCalendarConfig()!, tripId)).toEqual([
      { id: calendarId, name: 'Trip', timeZone: null },
      { id: 'owned', name: 'My calendar', timeZone: 'Europe/Stockholm' },
    ]);
    expect(String(fetchMock.mock.calls[2][0])).toContain('minAccessRole=writer&showHidden=true&pageToken=next');
  });

  it('rejects read-only calendars and saves only trusted metadata for the active grant', async () => {
    const connection = await mockSavedConnection();
    fetchMock.mockResolvedValueOnce(Response.json(tokens));
    fetchMock.mockResolvedValueOnce(Response.json({ id: calendarId, accessRole: 'reader' }));
    expect((await manageCalendar('select')).headers.get('location')).toContain('result=invalid-calendar');
    expect(connections.updateMany).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(Response.json(tokens));
    fetchMock.mockResolvedValueOnce(Response.json({
      id: calendarId, accessRole: 'writer', summary: 'Trip calendar', timeZone: 'Europe/Stockholm',
    }));
    connections.updateMany.mockResolvedValue({ count: 1 });
    expect((await manageCalendar('select')).headers.get('location')).toContain('result=selected');
    expect(connections.updateMany).toHaveBeenCalledWith({
      where: { tripId, encryptedRefreshToken: connection.encryptedRefreshToken },
      data: { calendarId, calendarName: 'Trip calendar', calendarTimeZone: 'Europe/Stockholm' },
    });
    expect((await manageCalendar('disconnect')).headers.get('location')).toContain('result=disconnected');
    expect(connections.deleteMany).toHaveBeenCalledWith({ where: { tripId } });
  });

  it('refreshes lazily and restricts every request to the selected calendar’s events', async () => {
    await mockSavedConnection({ calendarId, calendarName: 'Trip' });
    const calendar = await openTripGoogleCalendar(tripId);
    expect(calendar).toMatchObject({ id: calendarId, name: 'Trip', timeZone: null });
    expect(fetchMock).not.toHaveBeenCalled();

    for (const path of ['//example.com/events', '/events/../calendars', '/events/%2e%2e', '/events/abc/move', '/events#fragment']) {
      await expect(calendar?.request(path)).rejects.toThrow('Invalid Google Calendar events path.');
    }
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(Response.json(tokens));
    fetchMock.mockResolvedValueOnce(Response.json({ items: [] }));
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'abc123' }));
    await Promise.all([
      calendar?.request('/events?maxResults=20'),
      calendar?.request('/events/abc123', { headers: { Authorization: 'override', 'If-Match': 'etag' } }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [path, request] = fetchMock.mock.calls[1];
    expect(String(path)).toBe('https://www.googleapis.com/calendar/v3/calendars/trip%40example.com/events?maxResults=20');
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer ' + tokens.access_token);
    expect(request?.redirect).toBe('error');
    expect(await getTripGoogleCalendarStatus(tripId)).toEqual({ configured: true, calendarName: 'Trip' });
  });

  it('rejects requests from a client whose selected calendar has changed', async () => {
    const connection = await mockSavedConnection({ calendarId, calendarName: 'Trip' });
    const calendar = await openTripGoogleCalendar(tripId);
    connections.findUnique.mockResolvedValue({ ...connection, calendarId: 'other-calendar' });
    fetchMock.mockResolvedValueOnce(Response.json(tokens));

    await expect(calendar?.request('/events', { method: 'POST' })).rejects.toThrow('Google Calendar is unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns null for an unselected or unconfigured connection', async () => {
    await mockSavedConnection();
    expect(await openTripGoogleCalendar(tripId)).toBeNull();
    vi.stubEnv('TRAILS_GOOGLE_CALENDAR_ENCRYPTION_KEY', '');
    expect(await openTripGoogleCalendar(tripId)).toBeNull();
    expect(await getTripGoogleCalendarStatus(tripId)).toEqual({ configured: false, calendarName: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
