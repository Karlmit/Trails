import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import {
  type GoogleCalendarConfig,
  googleCalendarCallbackPath,
  googleCalendarScopes,
  sealGoogleCalendarSecret,
  unsealGoogleCalendarSecret,
} from '@/lib/google-calendar';
import { googleCalendarSettingsPath } from '@/lib/google-calendar-paths';
import { SESSION_COOKIE_NAME, validateSession } from '@/lib/session';
import { isUuid } from '@/lib/uuid';

const flowLifetimeSeconds = 600;
const statePurpose = 'google-calendar:oauth-state';
const stateSchema = z.object({
  nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  verifier: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  tripId: z.string().refine(isUuid),
  userId: z.string(),
  sessionId: z.string(),
  expiresAt: z.number(),
});

function stateCookieName(config: GoogleCalendarConfig) {
  return config.secure ? '__Secure-trails_google_calendar' : 'trails_google_calendar';
}

function setStateCookie(
  response: NextResponse, config: GoogleCalendarConfig, value: string, maxAge: number,
) {
  response.cookies.set(stateCookieName(config), value, {
    httpOnly: true,
    secure: config.secure,
    sameSite: 'lax',
    path: googleCalendarCallbackPath,
    maxAge,
  });
  return response;
}

export function clearGoogleCalendarState(response: NextResponse, config: GoogleCalendarConfig) {
  return setStateCookie(response, config, '', 0);
}

export async function getGoogleCalendarAdmin(request: NextRequest) {
  const identity = await validateSession(request.cookies.get(SESSION_COOKIE_NAME)?.value);
  if (!identity || identity.user.role !== 'ADMIN') return null;
  return { userId: identity.user.id, sessionId: identity.session.id };
}

type AdminIdentity = NonNullable<Awaited<ReturnType<typeof getGoogleCalendarAdmin>>>;

function oauthRedirect(url: URL) {
  return NextResponse.redirect(url, {
    status: 303,
    headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

export function startGoogleCalendarOAuth(
  config: GoogleCalendarConfig, tripId: string, admin: AdminIdentity,
) {
  const state = {
    ...admin,
    tripId,
    nonce: randomBytes(32).toString('base64url'),
    verifier: randomBytes(32).toString('base64url'),
    expiresAt: Date.now() + flowLifetimeSeconds * 1000,
  };
  const redirect = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  redirect.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: googleCalendarScopes.join(' '),
    access_type: 'offline',
    prompt: 'consent select_account',
    state: state.nonce,
    code_challenge: createHash('sha256').update(state.verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();

  const cookie = sealGoogleCalendarSecret(JSON.stringify(state), config.key, statePurpose);
  return setStateCookie(oauthRedirect(redirect), config, cookie, flowLifetimeSeconds);
}

export function readGoogleCalendarState(config: GoogleCalendarConfig, request: NextRequest, admin: AdminIdentity) {
  const sealed = request.cookies.get(stateCookieName(config))?.value;
  const nonce = request.nextUrl.searchParams.get('state');
  if (!sealed || !nonce || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) return null;

  try {
    const state = stateSchema.parse(JSON.parse(unsealGoogleCalendarSecret(sealed, config.key, statePurpose)));
    if (state.expiresAt <= Date.now() || state.userId !== admin.userId || state.sessionId !== admin.sessionId ||
        !timingSafeEqual(Buffer.from(nonce), Buffer.from(state.nonce))) return null;
    return state;
  } catch {
    return null;
  }
}

export function returnToGoogleCalendarSettings(config: GoogleCalendarConfig, tripId: string, result: string) {
  const url = new URL(googleCalendarSettingsPath(tripId), config.origin);
  url.searchParams.set('result', result);
  return oauthRedirect(url);
}
