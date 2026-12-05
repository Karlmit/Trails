import type { NextRequest } from 'next/server';
import { Errors } from '@/lib/api-errors';
import { googleCalendarConfig, selectTripGoogleCalendar } from '@/lib/google-calendar';
import {
  clearGoogleCalendarState,
  getGoogleCalendarAdmin,
  returnToGoogleCalendarSettings,
  startGoogleCalendarOAuth,
} from '@/lib/google-calendar-oauth';
import { prisma } from '@/lib/prisma';
import { isUuid } from '@/lib/uuid';

export async function POST(request: NextRequest, { params }: { params: Promise<{ tripId: string }> }) {
  const admin = await getGoogleCalendarAdmin(request);
  if (!admin) return Errors.forbidden();

  const config = googleCalendarConfig();
  if (!config) return Errors.serviceUnavailable('Google Calendar is not configured');
  if (request.headers.get('origin') !== config.origin) return Errors.forbidden();

  const { tripId } = await params;
  if (!isUuid(tripId)) return Errors.notFound();

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Errors.validation('Expected a calendar management form');
  }

  try {
    const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { id: true } });
    if (!trip) return Errors.notFound();

    switch (form.get('action')) {
      case 'connect':
        return startGoogleCalendarOAuth(config, trip.id, admin);
      case 'select': {
        const id = form.get('calendarId');
        const selected = typeof id === 'string' && await selectTripGoogleCalendar(config, trip.id, id);
        return returnToGoogleCalendarSettings(config, trip.id, selected ? 'selected' : 'invalid-calendar');
      }
      case 'disconnect':
        await prisma.tripGoogleCalendarConnection.deleteMany({ where: { tripId: trip.id } });
        return clearGoogleCalendarState(returnToGoogleCalendarSettings(config, trip.id, 'disconnected'), config);
      default:
        return Errors.validation('Unknown calendar management action');
    }
  } catch {
    return returnToGoogleCalendarSettings(config, tripId, 'unavailable');
  }
}
