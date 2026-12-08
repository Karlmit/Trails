package com.trails.app.ui.entrydetail

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.trails.app.R
import com.trails.app.data.entity.TimelineEntryEntity
import com.trails.app.ui.theme.TrailsColors
import java.time.Duration
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit

@Composable
internal fun TransportJourneyPanel(entry: TimelineEntryEntity, legs: List<FlightDraft>, tripZone: String?) {
    val hasRecordedZone = entry.startTimezone != null || entry.endTimezone != null ||
        legs.any { it.departureTimezone.isNotBlank() || it.arrivalTimezone.isNotBlank() }
    // A leg without a zone in a partially zoned itinerary can be at a different airport.
    val fallbackZone = tripZone.takeUnless { hasRecordedZone }
    val first = legs.firstOrNull()
    val last = legs.lastOrNull()
    val firstDeparture = first?.let { JourneyTime.leg(it.departureAt, it.departureTimezone, fallbackZone) }
    val lastArrival = last?.let { JourneyTime.leg(it.arrivalAt, it.arrivalTimezone, fallbackZone) }
    val departure = firstDeparture ?: JourneyTime.entry(entry.startAt, entry.startTimezone, fallbackZone)
    val arrival = lastArrival ?: entry.endAt?.let { JourneyTime.entry(it, entry.endTimezone, fallbackZone) }
    val duration = elapsedJourneyTime(departure, arrival)
    val arrivalDay = if (departure != null && arrival != null) {
        ChronoUnit.DAYS.between(departure.local.toLocalDate(), arrival.local.toLocalDate()).toInt()
    } else 0
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Column(
            Modifier.fillMaxWidth().background(TrailsColors.BrandDeep, RoundedCornerShape(20.dp)).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (duration != null) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        stringResource(if (legs.size > 1) R.string.journey_total_time else R.string.journey_travel_time),
                        style = MaterialTheme.typography.labelLarge, color = TrailsColors.BrandMint,
                    )
                    Text(journeyDurationLabel(duration), style = MaterialTheme.typography.headlineMedium,
                        color = TrailsColors.TextOnDark)
                }
            }
            Column {
                JourneyEndpoint(stringResource(R.string.timeline_departure), departure,
                    first?.departureLocation.orEmpty().takeIf { firstDeparture != null }.orEmpty(), entry.startAt, first = true)
                JourneyEndpoint(stringResource(R.string.timeline_arrival), arrival,
                    last?.arrivalLocation.orEmpty().takeIf { lastArrival != null }.orEmpty(), entry.endAt, first = false, dayOffset = arrivalDay)
            }
        }
        legs.singleOrNull()?.let { leg ->
            val details = legDetails(leg)
            if (details.isNotEmpty()) JourneyLegDetails(details)
        }
        if (legs.size > 1) {
            Text(stringResource(R.string.timeline_field_itinerary),
                style = MaterialTheme.typography.titleMedium, color = TrailsColors.Brand)
            legs.forEachIndexed { index, leg ->
                val from = JourneyTime.leg(leg.departureAt, leg.departureTimezone, fallbackZone)
                val to = JourneyTime.leg(leg.arrivalAt, leg.arrivalTimezone, fallbackZone)
                Column(
                    Modifier.fillMaxWidth().background(TrailsColors.Canvas, RoundedCornerShape(14.dp)).padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(stringResource(R.string.journey_leg, index + 1),
                            style = MaterialTheme.typography.titleSmall, color = TrailsColors.Brand)
                        elapsedJourneyTime(from, to)?.let {
                            Text(journeyDurationLabel(it), style = MaterialTheme.typography.labelLarge,
                                color = TrailsColors.TextSoft)
                        }
                    }
                    LegEndpoint(stringResource(R.string.timeline_departure), leg.departureLocation, from, leg.departureAt)
                    LegEndpoint(stringResource(R.string.timeline_arrival), leg.arrivalLocation, to, leg.arrivalAt)
                    JourneyLegDetails(legDetails(leg))
                }
                legs.getOrNull(index + 1)?.let { next ->
                    val nextDeparture = JourneyTime.leg(next.departureAt, next.departureTimezone, fallbackZone)
                    val wait = elapsedJourneyTime(to, nextDeparture)
                    val arrivingAt = leg.arrivalLocation.trim()
                    val leavingFrom = next.departureLocation.trim()
                    val place = arrivingAt.ifBlank { leavingFrom }
                    val connection = when {
                        arrivingAt.isNotEmpty() && leavingFrom.isNotEmpty() && !arrivingAt.equals(leavingFrom, ignoreCase = true) ->
                            stringResource(R.string.journey_transfer, arrivingAt, leavingFrom)
                        place.isNotEmpty() -> stringResource(R.string.journey_connection_at, place)
                        else -> stringResource(R.string.journey_connection)
                    }
                    Text(
                        listOfNotNull(connection, wait?.let { journeyDurationLabel(it) }).joinToString(" · "),
                        style = MaterialTheme.typography.labelLarge, color = TrailsColors.Brand,
                        modifier = Modifier.padding(horizontal = 8.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun JourneyEndpoint(
    label: String, time: JourneyTime?, place: String, rawDate: String?, first: Boolean, dayOffset: Int = 0,
) {
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(
            Modifier.fillMaxHeight().width(14.dp).drawBehind {
                val anchor = 8.dp.toPx()
                drawLine(TrailsColors.BrandUplift, Offset(center.x, if (first) anchor else 0f),
                    Offset(center.x, if (first) size.height else anchor), strokeWidth = 2.dp.toPx())
            },
            contentAlignment = Alignment.TopCenter,
        ) {
            Box(Modifier.padding(top = 4.dp).size(8.dp).background(TrailsColors.BrandMint, CircleShape))
        }
        Column(Modifier.weight(1f).padding(bottom = if (first) 12.dp else 0.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(label, style = MaterialTheme.typography.labelLarge, color = TrailsColors.BrandMint)
            Text(time?.let { if (it.hasClock) journeyClock(it) else journeyDate(it) }
                    ?: rawDate ?: stringResource(R.string.journey_no_time),
                style = MaterialTheme.typography.headlineSmall, color = TrailsColors.TextOnDark)
            if (place.isNotBlank()) Text(place, style = MaterialTheme.typography.titleSmall, color = TrailsColors.TextOnDark)
            time?.let {
                if (it.hasClock) Text(journeyDate(it), style = MaterialTheme.typography.bodyMedium,
                    color = TrailsColors.TextOnDarkSoft)
                it.zoneLabel?.let { zone ->
                    Text(zone.replace('_', ' '), style = MaterialTheme.typography.labelMedium,
                        color = TrailsColors.TextOnDarkSoft)
                }
            }
            if (dayOffset > 0) Text(pluralStringResource(R.plurals.journey_later, dayOffset, dayOffset),
                style = MaterialTheme.typography.labelMedium, color = TrailsColors.BrandMint)
        }
    }
}

@Composable
private fun LegEndpoint(label: String, location: String, time: JourneyTime?, fallback: String) {
    val timestamp = time?.let { if (it.hasClock) "${journeyDate(it)}, ${journeyClock(it)}" else journeyDate(it) }
        ?: fallback.takeIf { it.isNotBlank() }
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(listOfNotNull(label, timestamp).joinToString(" · "),
            style = MaterialTheme.typography.bodyMedium, color = TrailsColors.Text)
        val details = listOfNotNull(location.trim().takeIf { it.isNotEmpty() }, time?.zoneLabel?.replace('_', ' '))
        if (details.isNotEmpty()) Text(details.joinToString(" · "),
            style = MaterialTheme.typography.bodySmall, color = TrailsColors.TextSoft)
    }
}

@Composable
private fun legDetails(leg: FlightDraft): List<String> = listOfNotNull(
    leg.flightNumber.takeIf { it.isNotBlank() },
    leg.terminal.takeIf { it.isNotBlank() }?.let { stringResource(R.string.timeline_flight_terminal, it) },
    leg.gate.takeIf { it.isNotBlank() }?.let { stringResource(R.string.timeline_flight_gate, it) },
    leg.platform.takeIf { it.isNotBlank() }?.let { stringResource(R.string.timeline_flight_platform, it) },
    leg.seat.takeIf { it.isNotBlank() }?.let { stringResource(R.string.timeline_flight_seat, it) },
)

@Composable
private fun JourneyLegDetails(details: List<String>) {
    if (details.isEmpty()) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        details.forEach {
            Text(it, Modifier.background(TrailsColors.BrandMint, RoundedCornerShape(8.dp))
                .padding(horizontal = 8.dp, vertical = 4.dp),
                style = MaterialTheme.typography.labelMedium, color = TrailsColors.BrandDeep)
        }
    }
}

@Composable
private fun journeyClock(time: JourneyTime): String =
    DateTimeFormatter.ofPattern("HH:mm", LocalConfiguration.current.locales[0]).format(time.local)

@Composable
private fun journeyDate(time: JourneyTime): String =
    DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(LocalConfiguration.current.locales[0]).format(time.local)

@Composable
private fun journeyDurationLabel(duration: Duration): String {
    val hours = duration.toHours()
    val minutes = duration.toMinutes() % 60
    return if (hours == 0L) stringResource(R.string.journey_duration_minutes, minutes)
    else if (minutes == 0L) stringResource(R.string.journey_duration_hours, hours)
    else stringResource(R.string.journey_duration_hours_minutes, hours, minutes)
}
