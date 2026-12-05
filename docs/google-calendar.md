# Google Calendar for Planner Chat

1. In Google Cloud, enable the Google Calendar API and configure the OAuth consent screen. Create a **Web application** OAuth client and register the exact redirect URI `https://<your-trails-host>/api/v1/google-calendar/callback`. For local development, register `http://localhost:3000/api/v1/google-calendar/callback` if that is the origin you use. [Google’s web OAuth setup](https://developers.google.com/identity/protocols/oauth2/web-server)
2. Set these environment variables for the Trails server and restart it.

   | Variable | Value |
   | --- | --- |
   | `TRAILS_GOOGLE_CALENDAR_ORIGIN` | The public Trails origin, such as `https://trails.example.com`, or a local loopback HTTP origin. Set `COOKIE_SECURE=true` when serving Trails over HTTPS. |
   | `TRAILS_GOOGLE_CALENDAR_CLIENT_ID` | The Web application client ID. |
   | `TRAILS_GOOGLE_CALENDAR_CLIENT_SECRET` | The Web application client secret. |
   | `TRAILS_GOOGLE_CALENDAR_ENCRYPTION_KEY` | Run `node -p "require('node:crypto').randomBytes(32).toString('base64url')"` once. Keep the key stable across restarts and deployments. Changing it requires reconnecting existing trips. |

3. As a Trails administrator, open **Google Calendar** in the trip’s Planner Chat, connect the Google account, select an owned calendar or one the account can edit, and save. Both travelers use that single trip calendar in Planner Chat. Disconnecting removes the trip’s stored grant from Trails. To revoke the Google account’s authorization for the whole Trails OAuth application, use the account’s Google third-party access settings.

Trails asks for `https://www.googleapis.com/auth/calendar.events` to read and write events and `https://www.googleapis.com/auth/calendar.calendarlist.readonly` to list calendars. The Google account grants both scopes for offline access. Trails restricts Planner Chat requests to the calendar selected for that trip. [Google Calendar authorization scopes](https://developers.google.com/workspace/calendar/api/auth)

If a Google OAuth consent screen is configured for external testing, add the connecting account as a test user. Google usually expires refresh tokens after seven days in this mode for Calendar scopes. [Google’s OAuth token expiration rules](https://developers.google.com/identity/protocols/oauth2#expiration)

Relevant shared event details are sent to OpenAI when the planner checks the calendar. Events marked private or confidential are filtered before being sent to the planner.

## Use Planner Chat

- “Add tomorrow’s market visit to the Trails timeline and Google Calendar.”
- “Add the existing market visit to Google Calendar.” Use this if Trails saved the timeline entry but Google Calendar was unavailable. The same saved Trails entry maps to the same event in the selected calendar.
- “What’s in Google Calendar on Friday?”
- “Move Museum Visit in Google Calendar to 10:00–11:00.” The chat shows an approval card for an edit or removal.

New events can be saved to either destination or both. The result lists what reached each destination. Timed entries use the trip’s time zone, or the recorded departure and arrival zones for transport. A timed Trails entry without an end time gets a one-hour Calendar slot. Date-only entries are copied as all-day events. The connection applies to Planner Chat requests. Ordinary edits in Trails and Google Calendar remain independent.
