---
title: Compact planner chat and requested timeline additions
route: oneshot
status: done
---

## Intent

The shared planner chat should leave more room for conversation on small screens. When a traveler asks to add new events to the shared itinerary, the planner should save the events directly. Travelers should be able to see what the planner saved and why an invalid proposal failed.

<frozen-after-approval>

- Given an Android or web chat, when a traveler opens it, the composer shows one row with an attachment control, a message field, and a send control. The shared-chat banner is removed.
- Given a text request to add an event, when the planner supplies valid fields, the event is saved and both travelers see the completed addition.
- Given an edit or deletion, when the planner proposes it, the existing review workflow still applies.
- Given an existing proposal with a generic activity subtype, when a traveler approves it, the server resolves the generic subtype and applies normal timeline validation.
- Given a proposal that fails normal validation, when a traveler approves it, the client displays the underlying validation message.

</frozen-after-approval>

## Implementation Notes

- The web and Android composer retain file pickers, drafts, and navigation to pending proposals.
- Chat additions use the existing timeline writer and record successful writes in shared chat immediately.
- Generic subtype aliases and local date formats are normalized before calling the timeline writer.
- The API regression suite covers direct additions, duplicate tool calls, legacy proposals, and provider interruptions.

## Review Triage Log

- Immediate additions are available during text turns. The model must distinguish explicit scheduling requests from read-only questions. Attachments without a text request disable all writes.
- The timeline entry and the chat receipt now commit together, and saved additions are included in subsequent chat context.
- Identical tool actions are deduplicated within each turn. The server rejects replay of an existing message ID. A separate new request is a separate turn.
- Immediate additions show the date and saved entry identifier. On the web the title links to the entry. Previously reviewed proposals retain their detailed cards.
- The empty state describes OpenAI sharing and immediate additions. The populated chat keeps the compact layout without the repeated shared chat heading.
- Validation details now persist on failed proposal cards and appear for both travelers.
