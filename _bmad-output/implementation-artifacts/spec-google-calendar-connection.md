---
title: Trip Google Calendar OAuth connection and management
route: dispatch
status: done
context:
  - ../../AGENTS.md
---

## Intent

Let a signed-in Trails administrator connect a Google account and select one writable Google Calendar for a trip. Both travelers use that single trip connection in Planner Chat. This spec covers provider credentials, storage, and the web management flow. The parent agent implements chat tools, combined timeline saves, Android entry point, and release.

<frozen-after-approval>

- Given Google OAuth configuration and a signed-in Trails administrator, when they open /trips/[tripId]/planner-chat/calendar, they can connect the account, choose an editable calendar, and disconnect the trip.
- Given a Google callback, when its state is expired, forged, from a different Web session, or sent by a non-administrator, the callback cannot set a calendar connection.
- Given a trip connection, when the planner requests its client using the contract below, it receives access to that trip's chosen calendar only. An unselected or unavailable connection returns null or a sanitized error.
- Given existing Trips and Users, when the database migrates, their data is preserved.

</frozen-after-approval>

## Tasks & Acceptance

- [x] Add a trip-scoped Prisma model and an additive migration for one connection per trip. Store only an encrypted Google refresh token, selected calendar ID/name/timezone, and connecting user. Deleting the trip or linked user removes its connection. Use a configured stable server secret for encryption.
- [x] Implement server-side OAuth with least-privilege Calendar events and calendar list scopes, offline consent, state bound to trip and the signed-in user/session, short expiry, PKCE, and fixed configured public origin. Reject cross-origin management writes. Never put tokens in UI, chat, logs, or return redirects.
- [x] Implement scoped management routes with browser forms or server actions and a localized authenticated web settings page under the trip Planner Chat. Only Trails admins can connect, select, or disconnect. A writer role is required to select the calendar. Show current selected calendar, available writable calendars, and actionable error/loading info. Trips remain usable without configuration.
- [x] Add documented environment variables to .env.example and a short Google Calendar setup document. Document registered callback URL, authorization scopes, admin selection, and how both travelers use the selected trip calendar.
- [x] Export the following exact parent-agent integration contract from lib/google-calendar.ts:
  `export async function openTripGoogleCalendar(tripId: string): Promise<TripGoogleCalendarClient | null>`
  `export type TripGoogleCalendarClient = { id: string; name: string; timeZone: string | null; request(path: string, init?: RequestInit): Promise<Response> }`
  The path is relative to the selected calendar, starting with /events; e.g. /events?maxResults=20. The function can load the decrypted token from Prisma but should refresh access lazily on the first request. Use a fixed Google API origin and enforce the scoped path. The parent agent will handle chat event payload validation and vendor HTTP statuses.
- [x] Export `getTripGoogleCalendarStatus(tripId: string): Promise<{ configured: boolean; calendarName: string | null }>` for showing status in Android/web and for conditional chat tools. Status does not expose calendar ID or tokens.
- [x] Add targeted mocked coverage for auth binding and calendar selection. Avoid running Prisma client generation concurrently with the parent agent; let the parent know once the schema is ready.

## Code Map

- prisma/schema.prisma and prisma/migrations for the connection.
- lib/auth.ts, lib/session.ts, and existing App Router routes for Trails authentication.
- app/(web)/trips/[tripId]/planner-chat/calendar/page.tsx for configuration.
- New app/api/v1/trips/[tripId]/google-calendar routes and a fixed callback under app/api/v1/google-calendar/callback.
- lib/google-calendar.ts for the provider and parent-agent contracts.
- Add Calendar management translations in separate locale files or local dictionary to avoid simultaneous edits to messages/en.json and messages/sv.json.
- Do not edit the existing Planner Chat UI/API routes, Android files, or release versions. Those are owned by the parent agent.

## Chat and Android integration

- Calendar settings are reachable from Planner Chat. Android opens the same settings in the browser and preserves the trip destination through sign-in.
- The planner can read the selected calendar, add explicitly requested Calendar events, and propose edits or removals for approval.
- A combined save commits the timeline entry before copying it to Google. Each destination has a separate result, and copying the same timeline entry again uses the existing Calendar event ID.
- Calendar-only event IDs are derived from normalized event fields so retrying the same save cannot create a duplicate in the selected calendar.

## Review and verification

- Calendar writes are checked using a separate structured request containing only the latest traveler text. A read-only regression test exercises a false write proposed by the main planner.
- Scoped clients recheck the selected calendar and grant before sending an event request. Approvals use the provider ETag and retain the resolved time and original event schedule.
- Calendar-only local times with a missing or repeated clock time produce a validation error. Date-only Trails activities follow the existing timeline convention that an activity at midnight with no end represents a date-only item.
- OAuth state, session binding, the writable calendar picker, dual saves, partial failures, idempotent retry, and stale approvals have mocked coverage.
- The production web build, Android build, and the PostgreSQL-backed test suite passed.
