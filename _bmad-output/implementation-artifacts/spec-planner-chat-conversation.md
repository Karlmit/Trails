---
title: Planner Chat conversation redesign
route: oneshot
status: done
---

## Intent

The conversation should be easy to scan on a phone. Keep visible author identification, give assistant replies room to read, and reserve the strongest surfaces for items a traveler can act on.

<frozen-after-approval>

- Given an assistant reply, when it appears in the shared conversation, its text uses the available reading width and offers an accessible copy control.
- Given consecutive messages from the same traveler within five minutes on the same day, when they appear together, the interface groups them visually and retains author and time context.
- Given a received image or PDF, when it appears in the conversation, it uses a compact, tappable row with its filename and a thumbnail or document icon.
- Given a completed or dismissed proposal with fields, when it appears in the conversation, travelers can expand its details. Pending and failed proposals keep their fields and validation feedback visible.
- Given the prior chat release, when the redesign ships, the existing send, attach, review, and direct timeline workflows remain available on Android and the web.

</frozen-after-approval>

## Implementation Notes

- The redesign changes the presentation of existing conversation records.
- Browser checks cover both narrow and desktop layouts and use a fake AI provider.

## Review Triage Log

- Grouped messages retain a visible timestamp and expose the author to assistive technology. Subsequent bubbles keep their directional alignment and sender color.
- Groups require a known sender, preventing anonymous historical messages from different travelers from merging.
- Automatically added timeline entries retain their compact receipt and also offer expandable details.
- A generic image tile covers thumbnail-loading and decode failures.
- Production Playwright checks passed at 320, 390, and 1280 pixels. They covered grouping boundaries, attachments, copy, proposal details and approval, and immediate timeline additions.
