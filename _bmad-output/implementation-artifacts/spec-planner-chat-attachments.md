---
title: 'Share pictures and PDFs in Planner Chat'
type: 'feature'
created: '2026-12-05'
status: 'done'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent">

## Intent

Android and web users can attach images and PDFs to a Planner Chat message, view each other's attachments, and ask the planner to read the files and use them when proposing existing trip edits.

</frozen-after-approval>

## Implementation Notes

- Store bytes with the chat in Postgres and validate the uploaded file contents and size.
- Send figures and PDF content directly through the Responses API. Earlier attachments in the current context are available when the planner requests them.
- Attachment-only messages are read-only. Add a request to the message or follow up in chat to get a proposed change.
- Android uses the system picker and grants temporary viewer access through FileProvider. Downloads require authentication and match the requested trip.

## Review Triage Log

- Added structural file checks alongside MIME detection and used a real one-page PDF fixture.
- Normalized the download filename extension to match the verified format.
- Verified direct upload, another traveler's download, cross-trip access, and follow-up PDF tool use in database integration tests with simulated OpenAI responses.
