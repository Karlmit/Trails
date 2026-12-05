import { notFound } from 'next/navigation';
import { getSessionUser } from '@/lib/auth';
import { PlannerChat } from '@/components/PlannerChat';

export default async function PlannerChatPage({ params }: { params: Promise<{ tripId: string }> }) {
  const [user, { tripId }] = await Promise.all([getSessionUser(), params]);
  if (!user) notFound();
  return <PlannerChat key={tripId} tripId={tripId} viewer={user.username} />;
}
