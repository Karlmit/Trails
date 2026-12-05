---
title: Keep new planner activities separate from existing transport
route: oneshot
status: done
---

## Intent

The planner should create each new itinerary event separately and only make an approval card for an actual edit to an existing event. The chat summary should report what Trails saved.

<frozen-after-approval>

- Given an existing flight, when the planner tries to apply activity fields to it, Trails rejects the incompatible edit before a proposal is made. The tool result tells the planner to add a separate event.
- Given a valid existing-entry edit, when the planner proposes it, the target and proposed fields remain visible before approval.
- Given a legacy invalid edit proposal, when a traveler applies it, Trails reports the target type and does not change the existing entry.
- Given a turn that adds events or proposes timeline changes, when Trails writes the reply, it uses the real saved event names and approval status.

</frozen-after-approval>

## Implementation Notes

- The planner runs the existing entry-specific update schema when preparing a proposal.
- Timeline outcomes are summarized from server writes rather than the assistant's free-text claim.

## Market subtype

Market is a selectable Activity subtype on Android and the web. The planner uses it for market visits. An additive PostgreSQL enum migration keeps existing transport and activity categories intact.

## Review Triage Log

- Requested notes or clarifications can accompany the server-generated outcome.
- The outcome keeps a rejected edit visible even if another event saves with the same title.
- The proposal check reuses the entry type’s field schema. The approval writer still checks merged dates and trip bounds.
- No-op edit proposals are rejected before they enter the review queue.
- A completed model response with a known addition attempt or rejected edit can omit prose because Trails has an outcome to show.
- If the provider fails after a save, the catch path retains a summary of that save.
- Existing assistant inline formatting also applies in summaries. The linked receipt uses the literal event title.
