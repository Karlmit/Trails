import { Suspense } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getSessionUser, isAdmin } from '@/lib/auth';
import {
  type GoogleCalendarConfig,
  getWritableTripGoogleCalendars,
  googleCalendarConfig,
} from '@/lib/google-calendar';
import { prisma } from '@/lib/prisma';
import { isUuid } from '@/lib/uuid';
import { googleCalendarMessages } from '@/i18n/google-calendar';

type Messages = ReturnType<typeof googleCalendarMessages>;
const successResults = new Set(['connected', 'selected', 'disconnected']);

async function CalendarPicker({ config, tripId, action, selectedId, t }: {
  config: GoogleCalendarConfig;
  tripId: string;
  action: string;
  selectedId: string | null;
  t: Messages;
}) {
  let calendars;
  try {
    calendars = await getWritableTripGoogleCalendars(config, tripId);
  } catch {
    return <p role="alert">{t.listError}</p>;
  }
  if (calendars.length === 0) return <p role="status">{t.empty}</p>;
  const selectedIsWritable = calendars.some(({ id }) => id === selectedId);

  return (
    <form method="post" action={action}>
      {!selectedIsWritable && selectedId && <p role="status">{t.staleSelection}</p>}
      <div className="field">
        <label htmlFor="trip-google-calendar">{t.choose}</label>
        <select id="trip-google-calendar" name="calendarId" defaultValue={selectedIsWritable ? selectedId ?? '' : ''} required>
          <option value="" disabled>{t.choosePlaceholder}</option>
          {calendars.map(({ id, name, timeZone }) => (
            <option key={id} value={id}>{timeZone ? `${name} (${timeZone})` : name}</option>
          ))}
        </select>
      </div>
      <button className="btn btn-primary" type="submit" name="action" value="select">{t.save}</button>
    </form>
  );
}

export default async function GoogleCalendarSettingsPage({ params, searchParams }: {
  params: Promise<{ tripId: string }>;
  searchParams: Promise<{ result?: string | string[] }>;
}) {
  const [user, { tripId }, { result }] = await Promise.all([getSessionUser(), params, searchParams]);
  if (!user || !isUuid(tripId)) notFound();

  const config = googleCalendarConfig();
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    select: {
      id: true,
      ...(config && { googleCalendarConnection: { select: { calendarId: true, calendarName: true } } }),
    },
  });
  if (!trip) notFound();

  const admin = isAdmin(user);
  const t = googleCalendarMessages(user.locale);
  const connection = trip.googleCalendarConnection;
  const action = `/api/v1/trips/${trip.id}/google-calendar`;
  const message = typeof result === 'string' && Object.hasOwn(t.results, result)
    ? t.results[result as keyof Messages['results']]
    : null;

  return (
    <main className="page stack">
      <Link href={`/trips/${trip.id}/planner-chat`}>{t.back}</Link>
      <h1>{t.title}</h1>
      <p>{t.description}</p>
      {message && <p role={typeof result === 'string' && successResults.has(result) ? 'status' : 'alert'}>{message}</p>}
      {!config ? <p>{t.notConfigured}</p> : (
        <section className="card stack">
          <div>
            <h2>{t.current}</h2>
            <p>{connection?.calendarName ?? t.noneSelected}</p>
          </div>
          {admin ? (
            <>
              {connection && (
                <Suspense fallback={<p role="status">{t.loading}</p>}>
                  <CalendarPicker config={config} tripId={trip.id} action={action} selectedId={connection.calendarId} t={t} />
                </Suspense>
              )}
              <form method="post" action={action}>
                <button className={connection ? 'btn' : 'btn btn-primary'} type="submit" name="action" value="connect">
                  {connection ? t.reconnect : t.connect}
                </button>
                {connection && (
                  <>
                    {' '}
                    <button className="btn btn-danger" type="submit" name="action" value="disconnect">{t.disconnect}</button>
                  </>
                )}
              </form>
            </>
          ) : <p>{t.adminsOnly}</p>}
        </section>
      )}
    </main>
  );
}
