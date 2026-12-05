import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { isUuid } from '@/lib/uuid';

export const googleCalendarCallbackPath = '/api/v1/google-calendar/callback';
export const googleCalendarScopes = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
];

const calendarApiOrigin = 'https://www.googleapis.com';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const timeoutMs = 10_000;

export function googleCalendarConfig() {
  const clientId = process.env.TRAILS_GOOGLE_CALENDAR_CLIENT_ID?.trim();
  const clientSecret = process.env.TRAILS_GOOGLE_CALENDAR_CLIENT_SECRET?.trim();
  const secret = process.env.TRAILS_GOOGLE_CALENDAR_ENCRYPTION_KEY?.trim();
  const publicOrigin = process.env.TRAILS_GOOGLE_CALENDAR_ORIGIN?.trim();
  if (!clientId || !clientSecret || !secret || !publicOrigin) return null;

  const key = Buffer.from(secret, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== secret) return null;

  try {
    const url = new URL(publicOrigin);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
        (publicOrigin !== url.origin && publicOrigin !== url.origin + '/')) return null;

    return {
      clientId,
      clientSecret,
      key,
      origin: url.origin,
      secure: url.protocol === 'https:',
      redirectUri: url.origin + googleCalendarCallbackPath,
    };
  } catch {
    return null;
  }
}

export type GoogleCalendarConfig = NonNullable<ReturnType<typeof googleCalendarConfig>>;

export function sealGoogleCalendarSecret(plaintext: string, key: Buffer, purpose: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'),
    ciphertext.toString('base64url')].join('.');
}

export function unsealGoogleCalendarSecret(sealed: string, key: Buffer, purpose: string): string {
  try {
    const parts = sealed.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error();
    const [, iv, tag, ciphertext] = parts;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()])
      .toString('utf8');
  } catch {
    throw unavailable();
  }
}

function unavailable() {
  return new Error('Google Calendar is unavailable. Reconnect Google Calendar in trip settings if the problem persists.');
}

function refreshTokenPurpose(tripId: string): string {
  return 'google-calendar:refresh:' + tripId.toLowerCase();
}

const providerTokens = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});

async function requestTokens(config: GoogleCalendarConfig, grant: Record<string, string>) {
  try {
    const response = await fetch(tokenEndpoint, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        ...grant,
      }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error();
    return providerTokens.parse(await response.json());
  } catch {
    throw unavailable();
  }
}

export async function exchangeGoogleCalendarCode(
  config: GoogleCalendarConfig, code: string, verifier: string,
): Promise<string> {
  const tokens = await requestTokens(config, {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: config.redirectUri,
  });
  const grantedScopes = tokens.scope?.split(/\s+/) ?? [];
  if (!tokens.refresh_token || !googleCalendarScopes.every((scope) => grantedScopes.includes(scope))) {
    throw unavailable();
  }
  return tokens.refresh_token;
}

export async function saveGoogleCalendarConnection(
  config: GoogleCalendarConfig, tripId: string, userId: string, refreshToken: string,
) {
  const data = {
    connectedById: userId,
    encryptedRefreshToken: sealGoogleCalendarSecret(refreshToken, config.key, refreshTokenPurpose(tripId)),
    calendarId: null,
    calendarName: null,
    calendarTimeZone: null,
  };
  await prisma.tripGoogleCalendarConnection.upsert({
    where: { tripId },
    create: { tripId, ...data },
    update: data,
    select: { tripId: true },
  });
}

const calendarListEntrySchema = z.object({
  id: z.string().min(1).optional(),
  summary: z.string().optional(),
  summaryOverride: z.string().optional(),
  timeZone: z.string().optional(),
  accessRole: z.string().optional(),
  deleted: z.boolean().optional(),
});
const calendarListSchema = z.object({
  items: z.array(calendarListEntrySchema).default([]),
  nextPageToken: z.string().optional(),
});

function validCalendarId(id: string) {
  return id.length > 0 && id.length <= 1024 && id !== '.' && id !== '..' && !/[/%\\\s\x00-\x1f\x7f]/.test(id);
}

function calendarOption(entry: z.infer<typeof calendarListEntrySchema>) {
  const { id, summary, summaryOverride, timeZone, accessRole, deleted } = entry;
  if (!id || !validCalendarId(id) || deleted ||
      (accessRole !== 'writer' && accessRole !== 'owner')) return null;
  return { id, name: summaryOverride?.trim() || summary?.trim() || id, timeZone: timeZone || null };
}

export type WritableGoogleCalendar = NonNullable<ReturnType<typeof calendarOption>>;

async function calendarFetch(accessToken: string, url: URL, init?: RequestInit): Promise<Response> {
  try {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', 'Bearer ' + accessToken);
    const timeout = AbortSignal.timeout(timeoutMs);
    return await fetch(url, {
      ...init,
      headers,
      cache: 'no-store',
      redirect: 'error',
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
  } catch {
    throw unavailable();
  }
}

async function listWritableCalendars(accessToken: string): Promise<WritableGoogleCalendar[]> {
  const url = new URL('/calendar/v3/users/me/calendarList', calendarApiOrigin);
  url.searchParams.set('minAccessRole', 'writer');
  url.searchParams.set('showHidden', 'true');
  const calendars: WritableGoogleCalendar[] = [];
  const pageTokens = new Set<string>();
  for (;;) {
    const response = await calendarFetch(accessToken, url);
    if (!response.ok) throw unavailable();
    const result = calendarListSchema.parse(await response.json());
    for (const entry of result.items) {
      const calendar = calendarOption(entry);
      if (calendar) calendars.push(calendar);
    }
    const token = result.nextPageToken;
    if (!token) return calendars;
    if (pageTokens.has(token)) throw unavailable();
    pageTokens.add(token);
    url.searchParams.set('pageToken', token);
  }
}

async function accessForTrip(config: GoogleCalendarConfig, tripId: string, encryptedRefreshToken: string) {
  const refreshToken = unsealGoogleCalendarSecret(encryptedRefreshToken, config.key, refreshTokenPurpose(tripId));
  return requestTokens(config, { grant_type: 'refresh_token', refresh_token: refreshToken });
}

export async function getWritableTripGoogleCalendars(
  config: GoogleCalendarConfig, tripId: string,
): Promise<WritableGoogleCalendar[]> {
  const connection = await prisma.tripGoogleCalendarConnection.findUnique({
    where: { tripId },
    select: { encryptedRefreshToken: true },
  });
  if (!connection) return [];
  const tokens = await accessForTrip(config, tripId, connection.encryptedRefreshToken);
  return listWritableCalendars(tokens.access_token);
}

export async function selectTripGoogleCalendar(
  config: GoogleCalendarConfig, tripId: string, calendarId: string,
): Promise<boolean> {
  if (!validCalendarId(calendarId)) return false;

  const connection = await prisma.tripGoogleCalendarConnection.findUnique({
    where: { tripId },
    select: { encryptedRefreshToken: true },
  });
  if (!connection) return false;

  const { encryptedRefreshToken } = connection;
  const tokens = await accessForTrip(config, tripId, encryptedRefreshToken);
  const url = new URL('/calendar/v3/users/me/calendarList/' + encodeURIComponent(calendarId), calendarApiOrigin);
  const response = await calendarFetch(tokens.access_token, url);
  if (response.status === 404) return false;
  if (!response.ok) throw unavailable();

  const calendar = calendarOption(calendarListEntrySchema.parse(await response.json()));
  if (!calendar || calendar.id !== calendarId) return false;

  const result = await prisma.tripGoogleCalendarConnection.updateMany({
    where: { tripId, encryptedRefreshToken },
    data: {
      calendarId: calendar.id,
      calendarName: calendar.name,
      calendarTimeZone: calendar.timeZone,
    },
  });
  return result.count > 0;
}

export type TripGoogleCalendarClient = {
  id: string;
  name: string;
  timeZone: string | null;
  request(path: string, init?: RequestInit): Promise<Response>;
};

export async function openTripGoogleCalendar(tripId: string): Promise<TripGoogleCalendarClient | null> {
  const config = googleCalendarConfig();
  if (!config || !isUuid(tripId)) return null;

  let connection;
  try {
    connection = await prisma.tripGoogleCalendarConnection.findUnique({ where: { tripId } });
  } catch {
    throw unavailable();
  }
  if (!connection?.calendarId || !validCalendarId(connection.calendarId) || !connection.calendarName) return null;

  const { calendarId: id, calendarName: name, calendarTimeZone: timeZone, encryptedRefreshToken } = connection;
  const calendarPath = '/calendar/v3/calendars/' + encodeURIComponent(id);
  let access: { token: string; validUntil: number } | undefined;
  let refresh: Promise<string> | undefined;

  const accessToken = (): Promise<string> => {
    if (access && access.validUntil > Date.now()) return Promise.resolve(access.token);
    if (!refresh) {
      refresh = accessForTrip(config, tripId, encryptedRefreshToken).then((tokens) => {
        access = { token: tokens.access_token, validUntil: Date.now() + (tokens.expires_in - 30) * 1000 };
        return tokens.access_token;
      }).finally(() => { refresh = undefined; });
    }
    return refresh;
  };

  return {
    id,
    name,
    timeZone,
    async request(path, init) {
      // Only the events collection or an individual Google event ID. This
      // excludes path traversal, cross-calendar operations (e.g. /move),
      // absolute URLs, and fragments before any credential is refreshed.
      if (!/^\/events(?:\/[A-Za-z0-9_-]+)?(?:\?[^#\r\n]*)?$/.test(path) || /[\r\n]/.test(path)) {
        throw new Error('Invalid Google Calendar events path.');
      }
      const url = new URL(calendarPath + path, calendarApiOrigin);
      const token = await accessToken();
      const selected = await prisma.tripGoogleCalendarConnection.findUnique({
        where: { tripId }, select: { calendarId: true, encryptedRefreshToken: true },
      });
      if (selected?.calendarId !== id || selected.encryptedRefreshToken !== encryptedRefreshToken) throw unavailable();
      return calendarFetch(token, url, init);
    },
  };
}

export async function getTripGoogleCalendarStatus(
  tripId: string,
): Promise<{ configured: boolean; calendarName: string | null }> {
  const configured = googleCalendarConfig() !== null;
  if (!configured || !isUuid(tripId)) return { configured, calendarName: null };

  const connection = await prisma.tripGoogleCalendarConnection.findUnique({
    where: { tripId },
    select: { calendarId: true, calendarName: true },
  });
  return { configured, calendarName: connection?.calendarId ? connection.calendarName : null };
}
