---
title: Android Planner Chat sending and reply motion
route: oneshot
status: done
---

## Intent

Sending a message should move it from the composer to the Android conversation immediately. The conversation should show whether the message is being sent or the planner is working and keep the draft recoverable if delivery fails.

<frozen-after-approval>

- Given a text or file draft, when the traveler sends it, the composer collapses and one outgoing bubble appears immediately.
- Given the server echoes that message while it is processing, when chat refreshes, the outgoing bubble is replaced by the server record using the same message ID.
- Given an interrupted send, when the conversation verifies that the server received the draft, the acknowledged message remains visible. Otherwise the draft and files are available to retry.
- Given a waiting traveler, when the planner works and responds, the conversation shows an accessible activity indicator and a subtle transition that respects Android's animation setting.
- Given the traveler is reading older history, automatic updates leave their scroll position anchored.

</frozen-after-approval>

## PDF-to-timeline follow-up

A traveler can ask to add several events from an earlier PDF in the same turn. The planner can find older shared attachments even after newer messages fill the conversation context. It validates each event independently, saves valid events with a receipt, and shows its actual validation error for each rejected event. Existing trip-range and timeline validation still apply.

## Implementation Notes

- Android uses the same ID for the outgoing bubble and server message.
- The sending indicator sits in the conversation. A local draft stays recoverable until delivery is confirmed.
- The planner exposes a batch timeline tool and persists failed additions with their validation details.

## Review Triage Log

- Exact filename lookup can resolve an earlier PDF even when it is absent from both recent lists. The database lookup is scoped to the current trip.
- A malformed batch item returns a per-item error. Valid siblings still reach the timeline writer.
- Timeline creates with invalid extra section fields now reach normal validation and get a visible error receipt.
- Failure receipts distinguish events by title, start, and location, so a save at one location does not erase the other event's error.
- Polling matches late acknowledgements against pending delivery IDs. IDs and selected files survive leaving and reopening the chat tab in the current app session.
- A new timeline receipt seen during polling also schedules a trip sync. The POST response includes the submitted message and real attachment IDs.
