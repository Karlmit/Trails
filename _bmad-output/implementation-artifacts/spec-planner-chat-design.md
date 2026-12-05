---
title: 'Polish Planner Chat across web and Android'
type: 'feature'
created: '2026-12-05'
status: 'done'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent">

## Intent

Make the shared travel chat easier to read and operate on the website and Android. Distinguish the travelers and assistant, improve attachments and change proposals, and add prompt starters, copyable answers and navigation to the newest messages. Preserve the existing shared chat, attachments and approval flow.

</frozen-after-approval>

## Implementation Notes

- Own messages, the other traveler and the planner carry distinct colors plus readable sender names. Date separators, copyable replies and preview cards support scanning.
- The composer keeps drafts scoped to the signed-in traveler and trip. Prompt starters fill the composer for review, and web supports paste or drop for files and a keyboard send shortcut.
- Pending proposals have a dedicated review shortcut, and history preserves the reader's place when paging or when a new message arrives away from the latest position.

## Review Triage Log

- Disabled prompt starters while the composer contains text or a send is active.
- Kept Android drafts across drawer tab switches using a trip- and user-scoped session store.
- Separated Android image previews by attachment and capped preview concurrency so a manual PDF download can proceed independently.
- Used scroll offset as well as item position for Android's jump control.
- Added a polite web announcement for new replies without reannouncing loaded history.
- Verified 320, 390 and 1280 pixel layouts with two browser accounts. The mobile review led to a shorter conversation viewport and localized proposal fields, choices and cleared values.
