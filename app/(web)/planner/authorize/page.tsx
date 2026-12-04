import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getSessionUser } from '@/lib/auth';
import { authorizePath, authorizationRequest, oauthPath, plannerConfig } from '@/lib/planner/oauth';

export default async function PlannerAuthorizePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const config = plannerConfig();
  if (!config) notFound();

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value !== 'string') notFound();
    params.set(key, value);
  }
  if (params.toString().length > 4096 || !authorizationRequest(params, config)) notFound();
  params.delete('decision');

  const user = await getSessionUser();
  if (!user) redirect('/login?' + new URLSearchParams({ next: authorizePath + '?' + params }));
  const t = await getTranslations('plannerConsent');

  return (
    <main className="page">
      <h1>{t('title')}</h1>
      <p>{t.rich('signedIn', { username: user.username, strong: (name) => <strong>{name}</strong> })}</p>
      <p>{t('description')}</p>
      <form method="post" action={oauthPath + '/consent'} className="card">
        {[...params].map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
        <button className="btn btn-primary" type="submit" name="decision" value="allow">{t('allow')}</button>
        {' '}
        <button className="btn" type="submit" name="decision" value="deny">{t('cancel')}</button>
      </form>
    </main>
  );
}
