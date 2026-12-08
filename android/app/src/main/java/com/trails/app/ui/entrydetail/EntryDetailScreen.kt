package com.trails.app.ui.entrydetail

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import coil3.compose.AsyncImage
import com.trails.app.R
import com.trails.app.ui.components.ErrorBanner
import com.trails.app.ui.components.PillButton
import com.trails.app.ui.components.PillButtonVariant
import com.trails.app.ui.components.ScreenHeading
import com.trails.app.ui.components.TrailsCard
import com.trails.app.ui.components.TrailsCardVariant
import com.trails.app.ui.components.UrlImportDialog
import com.trails.app.ui.theme.TrailsColors
import com.trails.app.ui.timeline.graph.entryIcon
import com.trails.app.ui.timeline.graph.entryTypeLabelResolved
import com.trails.app.ui.timeline.graph.formatEntryEndpoint
import com.trails.app.ui.timeline.graph.subtypeLabelResolved
import com.trails.app.util.entryMapsUrl
import com.trails.app.util.openExternalUrl
import com.trails.app.util.queryDisplayName
import java.io.File

private fun entryTypeEmoji(entryType: String) = when (entryType) {
    "STAY" -> "🏨"
    "ACTIVITY" -> "🎟️"
    else -> "📝"
}

/** Mirrors components/EntryDetailPanel.tsx, plus Photo/Attachment upload (not in the web's read-only panel, but the whole point of an on-device Documents cache). */
@Composable
fun EntryDetailScreen(
    padding: PaddingValues,
    onOpenAttachment: (String) -> Unit,
    onOpenPhoto: (String) -> Unit,
    onConvertToIdea: () -> Unit = {},
    viewModel: EntryDetailViewModel = hiltViewModel(),
) {
    val state by viewModel.uiState.collectAsState()
    val entry = state.entry
    val context = LocalContext.current

    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) viewModel.uploadPhoto(uri, queryDisplayName(context, uri))
    }
    val pickAttachment = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) viewModel.uploadAttachment(uri, queryDisplayName(context, uri))
    }
    val isRefreshing by viewModel.isRefreshing.collectAsState()
    val importError by viewModel.importError.collectAsState()
    // User-requested "post an image URL instead of uploading" -- one dialog
    // reused for both intake targets, told apart by which one opened it.
    var urlDialog by remember { mutableStateOf<UrlDialogTarget?>(null) }

    com.trails.app.ui.components.PullToRefreshScreen(
        isRefreshing = isRefreshing,
        onRefresh = viewModel::refresh,
        modifier = Modifier.padding(padding).fillMaxSize(),
    ) {
        if (entry == null) {
            Text(stringResource(R.string.timeline_loading), modifier = Modifier.align(Alignment.Center), color = TrailsColors.TextSoft)
            return@PullToRefreshScreen
        }
        Column(
            modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            TrailsCard(variant = TrailsCardVariant.Standard) {
                ScreenHeading(
                    emoji = if (entry.entryType == "TRANSPORT") entryIcon(entry.entryType, entry.subtype) else entryTypeEmoji(entry.entryType),
                    title = entry.title,
                    subtitle = buildString {
                        append(entryTypeLabelResolved(entry.entryType))
                        entry.subtype?.let { append(" · ${subtypeLabelResolved(it)}") }
                    },
                )
                if (entry.entryType == "TRANSPORT") {
                    TransportJourneyPanel(entry, state.flights, state.tripTimezone)
                } else {
                    Field(
                        stringResource(R.string.timeline_field_when),
                        formatEntryEndpoint(entry.startAt, entry.startTimezone) +
                            (entry.endAt?.let { " → ${formatEntryEndpoint(it, entry.endTimezone)}" } ?: ""),
                    )
                }
                if (entry.locationName != null || entry.locationAddress != null) {
                    Column {
                        Text(stringResource(R.string.timeline_field_location).uppercase(), style = MaterialTheme.typography.labelMedium, color = TrailsColors.TextSoft)
                        Text(
                            listOfNotNull(entry.locationName, entry.locationAddress).joinToString(" · "),
                            style = MaterialTheme.typography.bodyLarge,
                            color = TrailsColors.Text,
                        )
                        entryMapsUrl(entry.locationAddress, entry.locationName)?.let { url ->
                            Text(
                                stringResource(R.string.timeline_open_in_maps),
                                style = MaterialTheme.typography.bodyMedium,
                                color = TrailsColors.BrandAccent,
                                modifier = Modifier.padding(top = 2.dp).clickable { openExternalUrl(context, url) },
                            )
                        }
                    }
                }
                entry.bookingReference?.let { Field(stringResource(R.string.timeline_field_booking_reference), it) }
                entry.website?.let { website ->
                    Column {
                        Text(stringResource(R.string.timeline_field_website).uppercase(), style = MaterialTheme.typography.labelMedium, color = TrailsColors.TextSoft)
                        Text(
                            website,
                            style = MaterialTheme.typography.bodyLarge,
                            color = TrailsColors.BrandAccent,
                            modifier = Modifier.clickable { openExternalUrl(context, website) },
                        )
                    }
                }
                entry.bookedVia?.let { Field(stringResource(R.string.timeline_field_booked_via), it) }
                if (entry.expenseAmount != null) {
                    Field(
                        stringResource(R.string.timeline_field_expense),
                        "${entry.expenseAmount} ${entry.expenseCurrency ?: ""}" +
                            (entry.expensePaymentStatus?.let { " · ${paymentStatusLabelFor(it)}" } ?: "") +
                            (entry.expensePaymentNote?.let { " · $it" } ?: ""),
                    )
                }
                if (entry.contactName != null || entry.contactPhone != null || entry.contactEmail != null) {
                    Field(stringResource(R.string.timeline_field_contact), listOfNotNull(entry.contactName, entry.contactPhone, entry.contactEmail).joinToString(" · "))
                }
                state.typeDetails.forEach { (key, value) ->
                    if (value.isNotBlank()) Field(key, value)
                }
                entry.notes?.let { Field(stringResource(R.string.timeline_field_notes), it) }
                entry.postTripNotes?.let { Field(stringResource(R.string.timeline_field_post_trip_notes), it) }
            }

            TrailsCard(variant = TrailsCardVariant.Tonal) {
                ScreenHeading(emoji = "📎", title = stringResource(R.string.timeline_photos_attachments))
                importError?.let { message ->
                    ErrorBanner(
                        message = message,
                        modifier = Modifier.padding(bottom = 8.dp).clickable { viewModel.dismissImportError() },
                    )
                }
                // FlowRow, not Row: four actions (pick/paste x photo/document)
                // do not fit one line on a phone.
                androidx.compose.foundation.layout.FlowRow(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        stringResource(R.string.timeline_add_photo),
                        style = MaterialTheme.typography.bodyMedium,
                        color = TrailsColors.BrandAccent,
                        modifier = Modifier.padding(end = 20.dp).clickable {
                            pickPhoto.launch(androidx.activity.result.PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                        },
                    )
                    Text(
                        stringResource(R.string.timeline_add_photo_url),
                        style = MaterialTheme.typography.bodyMedium,
                        color = TrailsColors.BrandAccent,
                        modifier = Modifier.padding(end = 20.dp).clickable { urlDialog = UrlDialogTarget.Photo },
                    )
                    Text(
                        stringResource(R.string.timeline_add_attachment),
                        style = MaterialTheme.typography.bodyMedium,
                        color = TrailsColors.BrandAccent,
                        modifier = Modifier.padding(end = 20.dp).clickable { pickAttachment.launch(arrayOf("*/*")) },
                    )
                    Text(
                        stringResource(R.string.timeline_add_attachment_url),
                        style = MaterialTheme.typography.bodyMedium,
                        color = TrailsColors.BrandAccent,
                        modifier = Modifier.clickable { urlDialog = UrlDialogTarget.Attachment },
                    )
                }

                if (state.photos.isNotEmpty()) {
                    LazyRow {
                        items(state.photos) { photo ->
                            if (photo.localPath != null) {
                                AsyncImage(
                                    model = File(photo.localPath),
                                    contentDescription = photo.originalFilename,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.size(96.dp).padding(end = 8.dp).clip(RoundedCornerShape(4.dp))
                                        .clickable { onOpenPhoto(photo.id) },
                                )
                            } else {
                                Text(photo.originalFilename, modifier = Modifier.clickable { onOpenPhoto(photo.id) }.padding(8.dp))
                            }
                        }
                    }
                }

                if (state.attachments.isNotEmpty()) {
                    Column {
                        state.attachments.forEach { attachment ->
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp).clickable {
                                    onOpenAttachment(attachment.id)
                                },
                            ) {
                                Text(
                                    attachment.originalFilename,
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = TrailsColors.BrandAccent,
                                )
                            }
                        }
                    }
                }
            }

            // Only ever offered for an Activity -- the reverse of Ideas' own
            // "Convert to Entry" (IdeaDetailScreen), and only sensible for
            // the one Entry Type Ideas already model (Stay/Transport carry
            // booking-specific fields an Idea has no concept of; Note/
            // BlogPost were never Idea candidates).
            if (entry.entryType == "ACTIVITY") {
                PillButton(
                    text = stringResource(R.string.timeline_convert_to_idea_button),
                    variant = PillButtonVariant.Outline,
                    onClick = onConvertToIdea,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }

    // Outside the PullToRefreshScreen content lambda on purpose -- that
    // lambda returns early while the Entry is still loading, and a dialog
    // must not be torn down by a refresh re-composition mid-typing.
    urlDialog?.let { target ->
        UrlImportDialog(
            title = stringResource(
                when (target) {
                    UrlDialogTarget.Photo -> R.string.url_import_photo_title
                    UrlDialogTarget.Attachment -> R.string.url_import_document_title
                },
            ),
            onDismiss = { urlDialog = null },
            onConfirm = { url ->
                urlDialog = null
                when (target) {
                    UrlDialogTarget.Photo -> viewModel.importPhotoFromUrl(url)
                    UrlDialogTarget.Attachment -> viewModel.importAttachmentFromUrl(url)
                }
            },
        )
    }
}

/** Which of this screen's two URL-import targets opened the shared dialog. */
private enum class UrlDialogTarget { Photo, Attachment }

@Composable
private fun Field(label: String, value: String) {
    Column(modifier = Modifier.padding(bottom = 12.dp)) {
        Text(label.uppercase(), style = MaterialTheme.typography.labelMedium, color = TrailsColors.TextSoft)
        Text(value, style = MaterialTheme.typography.bodyLarge, color = TrailsColors.Text)
    }
}
