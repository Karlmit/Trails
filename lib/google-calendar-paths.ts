import { isUuid } from '@/lib/uuid';

export function googleCalendarSettingsPath(tripId: string) {
  return `/trips/${tripId}/planner-chat/calendar`;
}

export function isGoogleCalendarSettingsPath(path: string) {
  const match = /^\/trips\/([^/]+)\/planner-chat\/calendar$/.exec(path);
  return !!match && isUuid(match[1]);
}
