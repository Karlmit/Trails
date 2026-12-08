package com.trails.app.ui.entrydetail

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Duration
import java.time.LocalDateTime

class TransportJourneyTest {
    @Test fun `overnight train keeps local clocks and reports twelve hours fifty minutes`() {
        val departure = JourneyTime.entry("2026-12-08T17:05:00Z", null, "Asia/Bangkok")
        val arrival = JourneyTime.entry("2026-12-09T05:55:00Z", null, "Asia/Bangkok")
        assertEquals(LocalDateTime.parse("2026-12-08T17:05"), departure?.local)
        assertEquals(LocalDateTime.parse("2026-12-09T05:55"), arrival?.local)
        assertEquals(Duration.ofMinutes(770), elapsedJourneyTime(departure, arrival))
    }

    @Test fun `transport endpoints with different zones preserve their local clocks`() {
        val departure = JourneyTime.entry("2026-12-08T17:00:00Z", "Europe/Stockholm", null)
        val arrival = JourneyTime.entry("2026-12-09T03:00:00Z", "Asia/Bangkok", null)
        assertEquals(18, departure?.local?.hour)
        assertEquals(10, arrival?.local?.hour)
        assertEquals(Duration.ofHours(10), elapsedJourneyTime(departure, arrival))
    }

    @Test fun `connection and leg durations use local times and recorded zones`() {
        val firstArrival = JourneyTime.leg("2026-12-08T23:15", "Asia/Bangkok", null)
        val nextDeparture = JourneyTime.leg("2026-12-09T00:50", "Asia/Bangkok", null)
        val nextArrival = JourneyTime.leg("2026-12-09T10:00", "Asia/Tokyo", null)
        assertEquals(Duration.ofMinutes(95), elapsedJourneyTime(firstArrival, nextDeparture))
        assertEquals(Duration.ofMinutes(430), elapsedJourneyTime(nextDeparture, nextArrival))
    }

    @Test fun `daylight saving uses elapsed time and leaves ambiguous clocks without a duration`() {
        val departure = JourneyTime.entry("2026-03-29T01:30:00Z", null, "Europe/Stockholm")
        val arrival = JourneyTime.entry("2026-03-29T04:30:00Z", null, "Europe/Stockholm")
        val skipped = JourneyTime.entry("2026-03-29T02:30:00Z", null, "Europe/Stockholm")
        val repeated = JourneyTime.entry("2026-10-25T02:30:00Z", null, "Europe/Stockholm")
        assertEquals(Duration.ofHours(2), elapsedJourneyTime(departure, arrival))
        assertNull(elapsedJourneyTime(departure, skipped))
        assertNull(repeated?.instant)
    }

    @Test fun `legacy trips with no cached time zone can still show a local overnight duration`() {
        val departure = JourneyTime.entry("2026-12-08T17:05:00Z", null, null)
        val arrival = JourneyTime.entry("2026-12-09T05:55:00Z", null, null)
        assertEquals(Duration.ofMinutes(770), elapsedJourneyTime(departure, arrival))
        assertNull(elapsedJourneyTime(arrival, departure))
        assertNull(elapsedJourneyTime(departure, null))
    }
    @Test fun `Android picker timestamps with a synthetic Z stay in the station time zone`() {
        val departure = JourneyTime.leg("2026-12-08T17:05:00Z", "Asia/Bangkok", null)
        val arrival = JourneyTime.leg("2026-12-09T05:55:00Z", "Asia/Bangkok", null)
        assertEquals(17, departure?.local?.hour)
        assertEquals(5, arrival?.local?.hour)
        assertEquals(Duration.ofMinutes(770), elapsedJourneyTime(departure, arrival))
    }

    @Test fun `date-only entries retain their dates without fabricating a duration`() {
        val departure = JourneyTime.leg("2026-12-08", "Asia/Bangkok", null)
        val arrival = JourneyTime.entry("2026-12-09T00:00:00Z", null, "Asia/Bangkok")
        assertEquals(false, departure?.hasClock)
        assertEquals(false, arrival?.hasClock)
        assertNull(elapsedJourneyTime(departure, arrival))
    }

}
