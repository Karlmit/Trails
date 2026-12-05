---
title: 'Shared trip planner chat in Trails'
type: 'feature'
created: '2026-12-05'
status: 'done'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent">

## Intent

Add a shared chat inside each trip on the Trails website. Signed-in travelers can see the same conversation and use the OpenAI API to read the shared trip plan and suggest changes to the timeline, ideas, sections and shared checklists. Confirmed changes use the existing Trails planner operations. Use a server-configured API key.

</frozen-after-approval>

## Implementation Notes

- Keep chat history with the trip in Postgres. Skip guest, private planning content, and administrative operations.
- Model writes are proposals. A traveler can review the exact fields before applying or dismissing each proposal.
- Android and web display the same trip history. The server assigns the user's Trails identity, and model input identifies the latest speaker.
- The server sends recent history and shared planning summaries to OpenAI using the Responses API. The key stays in the server environment.
- Existing Trails operations perform approved writes. Proposal claims prevent retries from replaying a write, and a trip-level lock serializes approvals.

## Review Triage Log

- Fixed checklist item proposals to resolve their checklist from the existing tool schema.
- Fixed message ID generation on HTTP LAN deployments.
- Fixed paged history refresh and added status updates for watched proposals in earlier pages.
- A lost server response after a durable write claim remains non-replayable. If the server exits before recording the result, the proposal requires checking the affected item.
- Database integration tests covered identity, trip boundaries, private checklists and concurrent approval with a simulated OpenAI response. Android tests and the release build passed.
