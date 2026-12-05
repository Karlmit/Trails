import type { NextRequest } from 'next/server';
import { Errors } from '@/lib/api-errors';
import {
  exchangeGoogleCalendarCode,
  googleCalendarConfig,
  saveGoogleCalendarConnection,
} from '@/lib/google-calendar';
import {
  clearGoogleCalendarState,
  getGoogleCalendarAdmin,
  readGoogleCalendarState,
  returnToGoogleCalendarSettings,
} from '@/lib/google-calendar-oauth';
import { prisma } from '@/lib/prisma';

export async function GET(request: NextRequest) {
  const admin = await getGoogleCalendarAdmin(request);
  if (!admin) return Errors.forbidden();

  const config = googleCalendarConfig();
  if (!config) return Errors.serviceUnavailable('Google Calendar is not configured');

  const state = readGoogleCalendarState(config, request, admin);
  if (!state) return Errors.validation('Invalid or expired Google Calendar sign-in. Return to the trip settings and try again.');

  const finish = (result: string) =>
    clearGoogleCalendarState(returnToGoogleCalendarSettings(config, state.tripId, result), config);
  const { searchParams } = request.nextUrl;
  if (searchParams.has('error')) return finish('consent-cancelled');
  const code = searchParams.get('code');
  if (!code) return finish('consent-failed');

  try {
    const trip = await prisma.trip.findUnique({ where: { id: state.tripId }, select: { id: true } });
    if (!trip) return Errors.notFound();

    const refreshToken = await exchangeGoogleCalendarCode(config, code, state.verifier);

    const currentAdmin = await getGoogleCalendarAdmin(request);
    if (currentAdmin?.sessionId !== state.sessionId || currentAdmin.userId !== state.userId) {
      return clearGoogleCalendarState(Errors.forbidden(), config);
    }
    await saveGoogleCalendarConnection(config, trip.id, state.userId, refreshToken);
    return finish('connected');
  } catch {
    return finish('consent-failed');
  }
}
