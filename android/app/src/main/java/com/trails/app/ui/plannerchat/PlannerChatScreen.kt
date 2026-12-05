package com.trails.app.ui.plannerchat

import android.animation.ValueAnimator
import android.content.ClipData
import android.content.ClipboardManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.StartOffset
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import coil3.compose.AsyncImage
import com.trails.app.R
import com.trails.app.network.dto.PlannerChatAttachment
import com.trails.app.network.dto.PlannerChatMessage
import com.trails.app.ui.theme.TrailsColors
import com.trails.app.ui.timeline.graph.entryTypeLabelResolved
import com.trails.app.ui.timeline.graph.subtypeLabelResolved
import java.io.File
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.JsonPrimitive

private val PartnerBubble = Color(0xFFEEF0F7)
private val PartnerInk = Color(0xFF3B4966)
private val PlannerLine = Color(0xFFD8E1D8)
private val ProposalPaper = Color(0xFFFFFEFA)
private val ChatSurface = Color(0xFFF7F8F4)
private val ReplyMarks = Regex("\\*\\*[^*\\n]+\\*\\*|`[^`\\n]+`")
private val Starters = listOf(
    R.string.planner_chat_starter_timeline to R.string.planner_chat_prompt_timeline,
    R.string.planner_chat_starter_packing to R.string.planner_chat_prompt_packing,
    R.string.planner_chat_starter_ideas to R.string.planner_chat_prompt_ideas,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlannerChatScreen(padding: PaddingValues, viewModel: PlannerChatViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsState()
    val username by viewModel.username.collectAsState(initial = null)
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    val locale = context.resources.configuration.locales[0]
    val date = remember(locale) { DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).withZone(ZoneId.systemDefault()) }
    val clock = remember(locale) { DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).withZone(ZoneId.systemDefault()) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments(), viewModel::pick)
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val latestThreshold = with(LocalDensity.current) { 40.dp.roundToPx() }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var followLatest by remember { mutableStateOf(true) }
    val motion = ValueAnimator.areAnimatorsEnabled()

    LaunchedEffect(viewModel, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                viewModel.refresh()
                delay(4000)
            }
        }
    }
    LaunchedEffect(list, latestThreshold) {
        snapshotFlow { list.isScrollInProgress }.collect { scrolling ->
            if (!scrolling) {
                followLatest = list.firstVisibleItemIndex == 0 &&
                    list.firstVisibleItemScrollOffset < latestThreshold
            }
        }
    }

    val outgoing = state.outgoing?.takeUnless { pending -> state.messages.any { it.id == pending.id } }
    val conversation = if (outgoing == null) state.messages else state.messages + outgoing
    val thinking = state.messages.takeLast(10).any { message ->
        message.role == "USER" && message.status == "APPLYING" && runCatching {
            Instant.parse(message.createdAt).plusSeconds(70).isAfter(Instant.now())
        }.getOrDefault(false)
    }
    val activity = when {
        outgoing != null -> R.string.planner_chat_sending
        thinking -> R.string.planner_chat_thinking
        else -> null
    }
    LaunchedEffect(conversation.lastOrNull()?.id, activity != null) {
        if (conversation.isNotEmpty() && followLatest && !list.isScrollInProgress) list.requestScrollToItem(0)
    }
    val reversed = conversation.asReversed()
    val pendingCount = reversed.count { it.role == "CHANGE" && it.status == "PENDING" }

    Column(
        modifier = Modifier.fillMaxSize().padding(padding).imePadding().background(ChatSurface),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 760.dp).fillMaxWidth().weight(1f)) {
            when {
                state.loadFailed -> {
                    Text(stringResource(R.string.planner_chat_load_error), modifier = Modifier.padding(12.dp))
                    TextButton(onClick = viewModel::retry) { Text(stringResource(R.string.planner_chat_retry)) }
                }
                state.enabled == false -> Text(stringResource(R.string.planner_chat_not_configured),
                    modifier = Modifier.padding(12.dp))
                state.enabled == null -> {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    Text(stringResource(R.string.planner_chat_loading), modifier = Modifier.padding(12.dp))
                }
            }

            if (conversation.isEmpty() && state.enabled == true && !state.loadFailed) {
                Column(
                    Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(stringResource(R.string.planner_chat_empty), style = MaterialTheme.typography.titleLarge,
                        color = TrailsColors.BrandDeep)
                    Text(stringResource(R.string.planner_chat_description), style = MaterialTheme.typography.bodyMedium)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Starters.forEach { (label, starter) ->
                            val prompt = stringResource(starter)
                            AssistChip(onClick = { viewModel.draft(prompt) }, label = { Text(stringResource(label)) },
                                enabled = !state.busy && state.draft.isBlank())
                        }
                    }
                }
            } else {
                LazyColumn(
                    state = list,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    reverseLayout = true,
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                ) {
                    if (activity != null) item(key = "planner-activity") {
                        PlannerActivity(
                            label = activity,
                            motion = motion,
                            modifier = if (motion) Modifier.animateItem(
                                fadeInSpec = tween(180), placementSpec = null, fadeOutSpec = tween(120),
                            ) else Modifier,
                        )
                    }
                    itemsIndexed(reversed, key = { _, message -> message.id }) { index, message ->
                        val instant = Instant.parse(message.createdAt)
                        val messageDay = date.format(instant)
                        val previous = reversed.getOrNull(index + 1)
                        val previousTime = previous?.let { Instant.parse(it.createdAt) }
                        val startsDay = previousTime == null || messageDay != date.format(previousTime)
                        val grouped = previousTime != null && !startsDay && message.role == "USER" && previous.role == "USER" &&
                            message.author != null && message.author == previous.author && !instant.isAfter(previousTime.plusSeconds(300))
                        Column(
                            modifier = (if (motion) Modifier.animateItem(
                                fadeInSpec = tween(220), placementSpec = null, fadeOutSpec = tween(120),
                            ) else Modifier).padding(top = if (grouped || previous == null) 0.dp else 8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (startsDay) ChatDay(messageDay)
                            PlannerMessage(message, username, clock.format(instant), grouped,
                                localOutgoing = message.id == outgoing?.id, state.busy,
                                state.openingFile, viewModel::decide, viewModel::open, viewModel::preview)
                        }
                    }
                    if (state.hasEarlier) item {
                        TextButton(onClick = viewModel::earlier, enabled = !state.loadingEarlier) {
                            Text(stringResource(R.string.planner_chat_earlier))
                        }
                    }
                }
            }

            Surface(color = TrailsColors.Canvas) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp)) {
                    val awayFromLatest = list.firstVisibleItemIndex > 0 ||
                        list.firstVisibleItemScrollOffset >= latestThreshold
                    val calendar = state.calendar
                    val canManageCalendar = calendar?.configured == true && calendar.canManage
                    val calendarName = calendar?.calendarName
                    if (pendingCount > 0 || awayFromLatest || canManageCalendar || calendarName != null) FlowRow {
                        if (canManageCalendar) TextButton(onClick = { uriHandler.openUri(viewModel.calendarSettingsUrl) }) {
                            Text(calendarName?.let { stringResource(R.string.planner_chat_calendar_connected, it) }
                                ?: stringResource(R.string.planner_chat_calendar_settings),
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                        } else if (calendarName != null) {
                            Text(stringResource(R.string.planner_chat_calendar_connected, calendarName),
                                modifier = Modifier.padding(vertical = 8.dp, horizontal = 4.dp),
                                style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (pendingCount > 0) TextButton(onClick = {
                            val index = reversed.indexOfFirst { it.role == "CHANGE" && it.status == "PENDING" }
                            if (index >= 0) {
                                followLatest = index == 0 && activity == null
                                scope.launch { list.scrollToItem(index + if (activity == null) 0 else 1) }
                            }
                        }) {
                            Text(pluralStringResource(R.plurals.planner_chat_pending, pendingCount, pendingCount))
                        }
                        if (awayFromLatest) TextButton(onClick = {
                            followLatest = true
                            scope.launch { list.scrollToItem(0) }
                        }) { Text(stringResource(R.string.planner_chat_latest)) }
                    }
                    state.error?.let { error ->
                        val label = stringResource(error)
                        Text(listOfNotNull(label, state.errorDetail).joinToString(" "),
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                    }
                    ChatComposer(
                        state = state,
                        thinking = activity != null,
                        motion = motion,
                        onDraft = viewModel::draft,
                        onAttach = { picker.launch(plannerFileTypes) },
                        onRemove = { viewModel.removeFile(it.uri) },
                        onSend = {
                            followLatest = true
                            viewModel.send()
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun ChatComposer(
    state: PlannerChatState,
    thinking: Boolean,
    motion: Boolean,
    onDraft: (String) -> Unit,
    onAttach: () -> Unit,
    onRemove: (SelectedPlannerFile) -> Unit,
    onSend: () -> Unit,
) {
    val enabled = state.enabled == true && !state.busy
    val canSend = enabled && !thinking && !state.selectingFiles &&
        (state.draft.isNotBlank() || state.files.isNotEmpty())
    val sending = state.outgoing != null
    val draft = if (sending) "" else state.draft
    val messageLabel = stringResource(R.string.planner_chat_message)
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        border = BorderStroke(1.dp, PlannerLine),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column((if (motion) Modifier.animateContentSize(tween(190), alignment = Alignment.BottomCenter) else Modifier)
            .padding(horizontal = 2.dp)) {
            if (!sending && state.files.isNotEmpty()) Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp)
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                state.files.forEach { file ->
                    AssistChip(
                        onClick = { onRemove(file) },
                        label = { Text(stringResource(R.string.planner_chat_remove_file, file.name),
                            maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        enabled = !state.busy,
                        modifier = Modifier.widthIn(max = 240.dp),
                    )
                }
            }
            Row(verticalAlignment = Alignment.Bottom) {
                IconButton(onClick = onAttach, enabled = enabled && !state.selectingFiles) {
                    Icon(Icons.Filled.Add, contentDescription = stringResource(R.string.planner_chat_attach))
                }
                BasicTextField(
                    value = draft,
                    onValueChange = onDraft,
                    modifier = Modifier.weight(1f).semantics { contentDescription = messageLabel },
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(TrailsColors.BrandDeep),
                    maxLines = 4,
                    enabled = enabled,
                    decorationBox = { field ->
                        Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 4.dp, vertical = 12.dp),
                            contentAlignment = Alignment.CenterStart) {
                            if (draft.isEmpty()) Text(
                                stringResource(R.string.planner_chat_placeholder),
                                modifier = Modifier.clearAndSetSemantics { },
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                color = TrailsColors.TextSoft,
                                style = MaterialTheme.typography.bodyLarge,
                            )
                            field()
                        }
                    },
                )
                IconButton(onClick = onSend, enabled = canSend) {
                    Box(
                        Modifier.size(32.dp).background(
                            if (canSend) TrailsColors.BrandDeep else TrailsColors.CanvasAlt, CircleShape,
                        ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Filled.KeyboardArrowUp, contentDescription = stringResource(R.string.planner_chat_send),
                            tint = if (canSend) Color.White else TrailsColors.TextSoft, modifier = Modifier.size(22.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun PlannerActivity(@StringRes label: Int, motion: Boolean, modifier: Modifier = Modifier) {
    val pulse = if (motion) rememberInfiniteTransition(label = "Planner activity") else null
    Row(
        modifier.fillMaxWidth().padding(horizontal = 2.dp, vertical = 6.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            repeat(3) { index ->
                val alpha = pulse?.animateFloat(
                    initialValue = .45f,
                    targetValue = 1f,
                    animationSpec = infiniteRepeatable(
                        tween(440), RepeatMode.Reverse, StartOffset(index * 125),
                    ),
                    label = "Activity dot",
                )
                Box(Modifier.size(5.dp).graphicsLayer { this.alpha = alpha?.value ?: 1f }
                    .background(TrailsColors.BrandDeep, CircleShape))
            }
        }
        Text(stringResource(label), style = MaterialTheme.typography.labelMedium, color = TrailsColors.TextSoft)
    }
}

@Composable
private fun ChatDay(label: String) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        HorizontalDivider(Modifier.weight(1f), color = PlannerLine)
        Text(label, style = MaterialTheme.typography.labelSmall, color = TrailsColors.TextSoft)
        HorizontalDivider(Modifier.weight(1f), color = PlannerLine)
    }
}

@Composable
private fun Avatar(symbol: String, background: Color, foreground: Color = Color.White) {
    Box(Modifier.size(26.dp).background(background, CircleShape), contentAlignment = Alignment.Center) {
        Text(symbol, color = foreground, style = MaterialTheme.typography.labelMedium)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PlannerMessage(
    message: PlannerChatMessage,
    username: String?,
    time: String,
    grouped: Boolean,
    localOutgoing: Boolean,
    busy: Boolean,
    openingFile: Boolean,
    decide: (String, Boolean) -> Unit,
    open: (PlannerChatAttachment) -> Unit,
    preview: suspend (PlannerChatAttachment) -> File?,
) {
    if (message.role == "CHANGE") {
        ProposalCard(message, busy, decide)
        return
    }
    val assistant = message.role == "ASSISTANT"
    val own = !assistant && (localOutgoing || (username != null && message.author == username))
    val name = if (assistant) stringResource(R.string.planner_chat_assistant)
        else message.author ?: stringResource(R.string.planner_chat_traveler)
    val shape = when {
        assistant || grouped -> RoundedCornerShape(14.dp)
        own -> RoundedCornerShape(17.dp, 5.dp, 17.dp, 17.dp)
        else -> RoundedCornerShape(5.dp, 17.dp, 17.dp, 17.dp)
    }
    val background = when {
        assistant -> Color.Transparent
        own -> TrailsColors.BrandMint
        else -> PartnerBubble
    }
    val context = LocalContext.current
    var copied by remember(message.id) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1900); copied = false } }

    Box(Modifier.fillMaxWidth(), contentAlignment = if (own) Alignment.CenterEnd else Alignment.CenterStart) {
        Surface(modifier = Modifier.fillMaxWidth(if (assistant) 1f else .88f), color = background, shape = shape,
            contentColor = TrailsColors.BrandDeep, border = if (assistant) null else BorderStroke(1.dp, PlannerLine)) {
            Column(
                modifier = Modifier.padding(horizontal = if (assistant) 2.dp else 12.dp, vertical = if (assistant) 4.dp else 9.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                if (grouped) {
                    Text(time, style = MaterialTheme.typography.labelSmall, color = TrailsColors.TextSoft,
                        modifier = Modifier.align(Alignment.End).clearAndSetSemantics { contentDescription = "$name, $time" })
                } else FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    if (assistant) Avatar("✦", TrailsColors.BrandMint, TrailsColors.BrandDeep)
                    else Avatar(name.take(1).uppercase(), if (own) TrailsColors.BrandDeep else PartnerInk)
                    Text(name, style = MaterialTheme.typography.labelLarge, modifier = Modifier.align(Alignment.CenterVertically))
                    Text(time, style = MaterialTheme.typography.labelSmall, color = TrailsColors.TextSoft,
                        modifier = Modifier.align(Alignment.CenterVertically))
                }
                if (message.body.isNotBlank()) SelectionContainer {
                    if (!assistant) Text(message.body)
                    else Text(style = MaterialTheme.typography.bodyLarge.copy(lineHeight = 26.sp), text = remember(message.body) {
                        buildAnnotatedString {
                            var cursor = 0
                            for (match in ReplyMarks.findAll(message.body)) {
                                append(message.body.substring(cursor, match.range.first))
                                val bold = match.value.startsWith("**")
                                withStyle(if (bold) SpanStyle(fontWeight = FontWeight.Bold)
                                    else SpanStyle(fontFamily = FontFamily.Monospace)) {
                                    append(match.value.drop(if (bold) 2 else 1).dropLast(if (bold) 2 else 1))
                                }
                                cursor = match.range.last + 1
                            }
                            append(message.body.substring(cursor))
                        }
                    })
                }
                message.attachments.forEach { file -> ChatAttachment(file, openingFile, open, preview) }
                if (message.status == "FAILED") Text(stringResource(R.string.planner_chat_error_ai),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                if (assistant && message.body.isNotBlank()) {
                    val copy = stringResource(R.string.planner_chat_copy)
                    TextButton(onClick = {
                        context.getSystemService(ClipboardManager::class.java)
                            ?.setPrimaryClip(ClipData.newPlainText(copy, message.body))
                        copied = true
                    }) {
                        Icon(Icons.Filled.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                        Text(if (copied) stringResource(R.string.planner_chat_copied) else copy,
                            modifier = Modifier.padding(start = 6.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun ChatAttachment(
    file: PlannerChatAttachment,
    opening: Boolean,
    open: (PlannerChatAttachment) -> Unit,
    preview: suspend (PlannerChatAttachment) -> File?,
) {
    if (file.id.isEmpty()) {
        Surface(color = ChatSurface, shape = RoundedCornerShape(10.dp)) {
            Row(Modifier.fillMaxWidth().padding(8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Description, contentDescription = null, modifier = Modifier.size(20.dp))
                Text(file.filename, style = MaterialTheme.typography.labelLarge)
            }
        }
        return
    }
    val image = file.mimeType.startsWith("image/")
    val local by produceState<File?>(null, file.id) { if (image) value = preview(file) }
    val size = NumberFormat.getNumberInstance().apply { maximumFractionDigits = 1 }
        .format((file.sizeBytes / 1_048_576.0).coerceAtLeast(.1))
    Surface(onClick = { open(file) }, enabled = !opening, shape = RoundedCornerShape(11.dp),
        border = BorderStroke(1.dp, PlannerLine), color = ChatSurface) {
        Row(
            Modifier.fillMaxWidth().padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val tileShape = RoundedCornerShape(7.dp)
            Box(Modifier.size(42.dp).clip(tileShape).background(TrailsColors.BrandMint),
                contentAlignment = Alignment.Center) {
                val thumbnail = local
                if (thumbnail != null) {
                    AsyncImage(model = thumbnail, contentDescription = null, contentScale = ContentScale.Crop,
                        error = rememberVectorPainter(Icons.Filled.Image), modifier = Modifier.fillMaxSize())
                } else {
                    Icon(if (image) Icons.Filled.Image else Icons.Filled.Description, contentDescription = null,
                        tint = TrailsColors.BrandDeep, modifier = Modifier.size(20.dp))
                }
            }
            Column(Modifier.weight(1f).padding(end = 4.dp, top = 2.dp, bottom = 2.dp)) {
                Text(file.filename, style = MaterialTheme.typography.labelLarge, maxLines = 2,
                    overflow = TextOverflow.Ellipsis)
                val type = if (image) stringResource(R.string.planner_chat_image) else "PDF"
                Text(stringResource(R.string.planner_chat_file_info, type, size), color = TrailsColors.TextSoft,
                    style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProposalCard(
    message: PlannerChatMessage,
    busy: Boolean,
    decide: (String, Boolean) -> Unit,
) {
    val data = message.action?.args?.get("data") as? JsonObject
    val fields = data?.filterKeys { it != "tripId" }.orEmpty()
    if (message.action?.addedEntryId != null && message.status == "APPLIED") {
        Surface(color = ProposalPaper, shape = RoundedCornerShape(12.dp), border = BorderStroke(1.dp, PlannerLine)) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("✓", color = TrailsColors.BrandDeep, modifier = Modifier.clearAndSetSemantics { })
                Column {
                    Text(stringResource(R.string.planner_chat_timeline_added), style = MaterialTheme.typography.labelSmall,
                        color = TrailsColors.TextSoft)
                    val title = (fields["title"] as? JsonPrimitive)?.content
                    if (!title.isNullOrBlank()) Text(title, style = MaterialTheme.typography.bodyMedium)
                    fields["startAt"]?.let {
                        Text(proposalValue("startAt", it), color = TrailsColors.TextSoft,
                            style = MaterialTheme.typography.labelSmall)
                    }
                    message.author?.let { Text(it, color = TrailsColors.TextSoft, style = MaterialTheme.typography.labelSmall) }
                    ProposalFields(fields, collapsible = true)
                }
            }
        }
        return
    }
    val pending = message.status == "PENDING"
    val collapsible = message.status == "APPLIED" || message.status == "DISMISSED"
    val mask = when (message.status) {
        "PENDING" -> R.string.planner_chat_waiting
        "APPLYING" -> R.string.planner_chat_applying
        "APPLIED" -> R.string.planner_chat_applied
        "DISMISSED" -> R.string.planner_chat_dismissed
        else -> R.string.planner_chat_error_change
    }
    Surface(color = ProposalPaper, shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth(),
        contentColor = TrailsColors.BrandDeep, border = BorderStroke(1.dp, PlannerLine)) {
        Column(Modifier.padding(13.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.planner_chat_proposal), style = MaterialTheme.typography.labelLarge)
                val failed = message.status == "FAILED"
                val badgeInk = when {
                    failed -> TrailsColors.Danger
                    pending -> TrailsColors.BlogInk
                    else -> TrailsColors.BrandDeep
                }
                val badgeSurface = when {
                    failed -> TrailsColors.DangerTint
                    pending -> TrailsColors.BlogSurface
                    message.status == "APPLIED" -> TrailsColors.BrandMint
                    else -> TrailsColors.CanvasAlt
                }
                Text(stringResource(mask), style = MaterialTheme.typography.labelMedium,
                    color = badgeInk,
                    modifier = Modifier.background(badgeSurface,
                        CircleShape).padding(horizontal = 7.dp, vertical = 2.dp))
            }
            Text(stringResource(operationLabel(message.body)), style = MaterialTheme.typography.titleMedium)
            val subject = message.action?.target ?: if (collapsible) {
                listOf("title", "name", "text").firstNotNullOfOrNull { key ->
                    (fields[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
                }
            } else null
            subject?.let { Text(it, color = TrailsColors.TextSoft) }
            if (message.status == "FAILED") message.action?.failureDetail?.let {
                Text(it, color = TrailsColors.Danger, style = MaterialTheme.typography.bodySmall)
            }
            ProposalFields(fields, collapsible)
            if (pending) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { decide(message.id, true) }, enabled = !busy) {
                    Text(stringResource(R.string.planner_chat_apply))
                }
                TextButton(onClick = { decide(message.id, false) }, enabled = !busy) {
                    Text(stringResource(R.string.planner_chat_dismiss))
                }
            } else message.author?.let { Text(it, color = TrailsColors.TextSoft, style = MaterialTheme.typography.labelSmall) }
        }
    }
}

@Composable
private fun ProposalFields(fields: Map<String, JsonElement>, collapsible: Boolean) {
    if (fields.isEmpty()) return
    var expanded by rememberSaveable { mutableStateOf(false) }
    if (collapsible) TextButton(onClick = { expanded = !expanded }) {
        Text(stringResource(if (expanded) R.string.planner_chat_hide_details else R.string.planner_chat_view_details))
    }
    if (collapsible && !expanded) return
    Column(Modifier.fillMaxWidth().background(ChatSurface, RoundedCornerShape(8.dp)).padding(8.dp)) {
        fields.forEach { (field, value) ->
            val label = fieldLabel(field)?.let { stringResource(it) } ?: field.replace(Regex("([a-z])([A-Z])"), "$1 $2")
            Text(label, style = MaterialTheme.typography.labelMedium)
            Text(proposalValue(field, value), style = MaterialTheme.typography.bodySmall)
        }
    }
}

@StringRes
private fun operationLabel(operation: String): Int = when (operation) {
    "create_google_calendar_event" -> R.string.planner_chat_op_create_google_calendar_event
    "update_google_calendar_event" -> R.string.planner_chat_op_update_google_calendar_event
    "delete_google_calendar_event" -> R.string.planner_chat_op_delete_google_calendar_event
    "create_timeline_entry" -> R.string.planner_chat_op_create_timeline_entry
    "update_timeline_entry" -> R.string.planner_chat_op_update_timeline_entry
    "delete_timeline_entry" -> R.string.planner_chat_op_delete_timeline_entry
    "create_idea" -> R.string.planner_chat_op_create_idea
    "update_idea" -> R.string.planner_chat_op_update_idea
    "delete_idea" -> R.string.planner_chat_op_delete_idea
    "create_section" -> R.string.planner_chat_op_create_section
    "update_section" -> R.string.planner_chat_op_update_section
    "delete_section" -> R.string.planner_chat_op_delete_section
    "create_checklist" -> R.string.planner_chat_op_create_checklist
    "update_checklist" -> R.string.planner_chat_op_update_checklist
    "delete_checklist" -> R.string.planner_chat_op_delete_checklist
    "create_checklist_item" -> R.string.planner_chat_op_create_checklist_item
    "update_checklist_item" -> R.string.planner_chat_op_update_checklist_item
    "delete_checklist_item" -> R.string.planner_chat_op_delete_checklist_item
    else -> R.string.planner_chat_proposal
}

@Composable
private fun proposalValue(field: String, value: JsonElement): String {
    if ((field == "start" || field == "end") && value is JsonObject) {
        (value["date"] as? JsonPrimitive)?.content?.let { return it }
        (value["dateTime"] as? JsonPrimitive)?.content?.let { date ->
            val zone = (value["timeZone"] as? JsonPrimitive)?.content
            return listOfNotNull(date.replace('T', ' '), zone).joinToString(" · ")
        }
    }
    if (value is JsonNull) return stringResource(R.string.planner_chat_cleared)
    if (value !is JsonPrimitive) return value.toString()
    val content = value.content
    if (!value.isString) value.booleanOrNull?.let {
        return stringResource(if (it) R.string.planner_chat_yes else R.string.planner_chat_no)
    }
    val localized = when (field) {
        "priority" -> when (content) {
            "MUST_DO" -> R.string.idea_priority_must_do
            "WOULD_LIKE" -> R.string.idea_priority_would_like
            "MAYBE" -> R.string.idea_priority_maybe
            else -> null
        }
        "weatherSuitability" -> when (content) {
            "INDOOR" -> R.string.idea_weather_indoor
            "OUTDOOR" -> R.string.idea_weather_outdoor
            "EITHER" -> R.string.idea_weather_either
            else -> null
        }
        else -> null
    }
    if (localized != null) return stringResource(localized)
    return when (field) {
        "entryType" -> entryTypeLabelResolved(content)
        "subtype" -> subtypeLabelResolved(content)
        "startAt", "endAt" -> content.replace('T', ' ')
        else -> content
    }
}

@StringRes
private fun fieldLabel(field: String): Int? = when (field) {
    "title", "name" -> R.string.planner_chat_field_title
    "text" -> R.string.planner_chat_field_text
    "priority" -> R.string.idea_edit_label_priority
    "weatherSuitability" -> R.string.planner_chat_weather
    "entryType" -> R.string.planner_chat_entry_type
    "subtype" -> R.string.planner_chat_subtype
    "checked" -> R.string.planner_chat_checked
    "category" -> R.string.planner_chat_category
    "description" -> R.string.planner_chat_description_field
    "location", "locationName" -> R.string.planner_chat_location_name
    "locationAddress" -> R.string.planner_chat_location_address
    "startTimezone" -> R.string.planner_chat_start_timezone
    "endTimezone" -> R.string.planner_chat_end_timezone
    "note" -> R.string.planner_chat_note
    "start", "startAt", "startDate" -> R.string.planner_chat_field_start
    "end", "endAt", "endDate" -> R.string.planner_chat_field_end
    else -> null
}
