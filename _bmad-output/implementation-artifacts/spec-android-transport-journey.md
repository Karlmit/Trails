---
title: Android transport journey details
route: oneshot
status: done
---

## Intent

The Android transport detail screen should make departure, arrival, duration, and useful travel details easy to scan.

<frozen-after-approval>

- The provided overnight train reads 17:05 to 05:55 the next day, with a travel duration of 12 hours and 50 minutes.
- Transport entries show the correct mode, endpoint dates and recorded places, and local clocks. When an entry has timed legs, show journey time including connections, individual leg times, connection waits, and existing booking details where recorded.
- Legacy transport entries still display their saved timestamps. Incomplete or ambiguous timings do not produce a misleading duration.
- The Android release replaces the generic transport date row without requiring a server update.

</frozen-after-approval>

## Verification

- Regression tests cover the overnight train, cross-zone flights, connections, daylight saving, missing times, and Android's legacy wall-clock encoding.
- Review corrections preserve date-only entries, pair journey places with their saved leg times, avoid assigning a trip zone to endpoints in a partially zoned itinerary, label transfers between different stations, and keep the clock before long leg locations.
- Android unit tests and release assembly passed locally. A device was unavailable for visual verification.
