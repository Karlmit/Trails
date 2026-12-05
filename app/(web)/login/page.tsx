import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AuthForm } from '@/components/AuthForm';
import { isGoogleCalendarSettingsPath } from '@/lib/google-calendar-paths';
import { getSessionUser } from '@/lib/auth';
import { authorizePath } from '@/lib/planner/oauth';

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  const destination = typeof next === 'string' &&
    (next.startsWith(authorizePath + '?') || isGoogleCalendarSettingsPath(next)) ? next : '/';
  const user = await getSessionUser();
  if (user) redirect(destination);

  const t = await getTranslations('auth');

  return (
    <main className="page" style={{ display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 380 }}>
        <h1>{t('loginTitle')}</h1>
        <p className="text-soft">{t('loginSubtitle')}</p>
        <AuthForm mode="login" destination={destination} />
      </div>
    </main>
  );
}
