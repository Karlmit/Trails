package com.trails.app.ui.entrydetail

import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset

internal data class JourneyTime(
    val local: LocalDateTime,
    val instant: Instant?,
    val zoneLabel: String?,
) {
    val hasClock: Boolean get() = local.toLocalTime() != LocalTime.MIDNIGHT

    companion object {
        // The API serializes unzoned entry times with Z, even though their digits are local.
        fun entry(value: String, zone: String?, tripZone: String?): JourneyTime? = runCatching {
            if (zone.isNullOrBlank()) {
                wallClock(readLocal(value), tripZone)
            } else {
                val instant = Instant.parse(value)
                val zoneId = ZoneId.of(zone)
                JourneyTime(instant.atZone(zoneId).toLocalDateTime(), instant, zone)
            }
        }.getOrNull()

        // Saved legs retain their local date/time digits and optional departure/arrival zones.
        fun leg(value: String, zone: String, tripZone: String?): JourneyTime? = runCatching {
            // Android's DateTimeField writes a synthetic Z on wall-clock values.
            val offset = if (value.endsWith("Z")) null else runCatching { OffsetDateTime.parse(value) }.getOrNull()
            if (offset != null) {
                val local = zone.takeIf { it.isNotBlank() }?.let {
                    offset.atZoneSameInstant(ZoneId.of(it)).toLocalDateTime()
                } ?: offset.toLocalDateTime()
                JourneyTime(local, offset.toInstant(), zone.ifBlank { offset.offset.id })
            } else {
                wallClock(readLocal(value), zone.ifBlank { tripZone })
            }
        }.getOrNull()

        private fun readLocal(value: String): LocalDateTime = runCatching {
            LocalDateTime.parse(value)
        }.getOrElse {
            if (value.length == 10) LocalDate.parse(value).atStartOfDay()
            else OffsetDateTime.parse(value).toLocalDateTime()
        }

        private fun wallClock(local: LocalDateTime, zone: String?): JourneyTime {
            val zoneId = zone?.takeIf { it.isNotBlank() }?.let(ZoneId::of)
            val offset = zoneId?.rules?.getValidOffsets(local)?.singleOrNull()
            return JourneyTime(local, offset?.let(local::toInstant), zoneId?.id)
        }
    }
}

internal fun elapsedJourneyTime(from: JourneyTime?, to: JourneyTime?): Duration? {
    if (from == null || to == null || !from.hasClock || !to.hasClock) return null
    val start = from.instant
    val end = to.instant
    val duration = when {
        start != null && end != null -> Duration.between(start, end)
        from.zoneLabel == null && to.zoneLabel == null ->
            Duration.between(from.local.toInstant(ZoneOffset.UTC), to.local.toInstant(ZoneOffset.UTC))
        else -> return null
    }
    return duration.takeUnless { it.isNegative }
}
