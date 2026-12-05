package com.trails.app.ui.plannerchat

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.AssistChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.trails.app.R
import com.trails.app.network.dto.PlannerChatMessage
import com.trails.app.network.dto.PlannerChatAttachment
import com.trails.app.ui.components.TrailsCard
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlannerChatScreen(padding: PaddingValues, viewModel: PlannerChatViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsState()
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments(), viewModel::pick)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(viewModel, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                viewModel.refresh()
                delay(4000)
            }
        }
    }

    val thinking = state.messages.takeLast(10).any { message ->
        message.role == "USER" && message.status == "APPLYING" && runCatching {
            Instant.parse(message.createdAt).plusSeconds(70).isAfter(Instant.now())
        }.getOrDefault(false)
    }

    Column(
        modifier = Modifier.fillMaxSize().padding(padding).imePadding().padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            stringResource(R.string.planner_chat_description),
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.padding(top = 8.dp),
        )
        if (state.enabled == false) Text(stringResource(R.string.planner_chat_not_configured))
        if (state.loadFailed) {
            Text(stringResource(R.string.planner_chat_load_error))
            TextButton(onClick = viewModel::retry) { Text(stringResource(R.string.planner_chat_retry)) }
        }

        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            reverseLayout = true,
            verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            items(state.messages.asReversed(), key = { it.id }) { message ->
                PlannerMessage(message, state.busy, state.openingFile, viewModel::decide, viewModel::open)
            }
            if (state.hasEarlier) {
                item {
                    TextButton(onClick = viewModel::earlier, enabled = !state.loadingEarlier) {
                        Text(stringResource(R.string.planner_chat_earlier))
                    }
                }
            }
        }
        if (thinking) Text(stringResource(R.string.planner_chat_thinking))
        state.error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
        OutlinedTextField(
            value = state.draft,
            onValueChange = viewModel::draft,
            label = { Text(stringResource(R.string.planner_chat_message)) },
            modifier = Modifier.fillMaxWidth(),
            minLines = 1,
            maxLines = 4,
            enabled = state.enabled == true && !state.busy,
        )
        Row(
            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            state.files.forEach { file ->
                AssistChip(
                    onClick = { viewModel.removeFile(file.uri) },
                    label = {
                        Text(stringResource(R.string.planner_chat_remove_file, file.name),
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    },
                    enabled = !state.busy,
                    modifier = Modifier.widthIn(max = 240.dp),
                )
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 8.dp)) {
            TextButton(
                onClick = { picker.launch(plannerFileTypes) },
                enabled = state.enabled == true && !state.busy && !state.selectingFiles,
            ) { Text(stringResource(R.string.planner_chat_attach)) }
            Button(
                onClick = viewModel::send,
                enabled = state.enabled == true && !state.busy && !thinking && !state.selectingFiles &&
                    (state.draft.isNotBlank() || state.files.isNotEmpty()),
            ) { Text(stringResource(R.string.planner_chat_send)) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PlannerMessage(
    message: PlannerChatMessage,
    busy: Boolean,
    openingFile: Boolean,
    decide: (String, Boolean) -> Unit,
    open: (PlannerChatAttachment) -> Unit,
) {
    TrailsCard(contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        when (message.role) {
            "CHANGE" -> {
                Text(stringResource(R.string.planner_chat_proposal), style = MaterialTheme.typography.labelLarge)
                Text(stringResource(operationLabel(message.body)), style = MaterialTheme.typography.titleSmall)
                message.action?.target?.let { Text(it) }
                val data = message.action?.args?.get("data") as? JsonObject
                data?.forEach { (field, value) ->
                    if (field != "tripId") {
                        val label = fieldLabel(field)?.let { stringResource(it) } ?: field
                        Text("$label: " + ((value as? JsonPrimitive)?.content ?: value.toString()))
                    }
                }
                if (message.status == "PENDING") {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { decide(message.id, true) }, enabled = !busy) {
                            Text(stringResource(R.string.planner_chat_apply))
                        }
                        TextButton(onClick = { decide(message.id, false) }, enabled = !busy) {
                            Text(stringResource(R.string.planner_chat_dismiss))
                        }
                    }
                } else {
                    val status = when (message.status) {
                        "APPLYING" -> R.string.planner_chat_applying
                        "APPLIED" -> R.string.planner_chat_applied
                        "DISMISSED" -> R.string.planner_chat_dismissed
                        else -> R.string.planner_chat_error_change
                    }
                    val label = stringResource(status)
                    Text(message.author?.let { "$label · $it" } ?: label, style = MaterialTheme.typography.labelMedium)
                }
            }
            else -> {
                val name = if (message.role == "ASSISTANT") stringResource(R.string.planner_chat_assistant)
                else message.author ?: stringResource(R.string.planner_chat_traveler)
                Text(name, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                if (message.body.isNotBlank()) Text(message.body)
                message.attachments.forEach { file ->
                    TextButton(onClick = { open(file) }, enabled = !openingFile) { Text(file.filename) }
                }
                if (message.status == "FAILED") Text(
                    stringResource(R.string.planner_chat_error_ai),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}

@StringRes
private fun operationLabel(operation: String): Int = when (operation) {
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

@StringRes
private fun fieldLabel(field: String): Int? = when (field) {
    "title", "name" -> R.string.planner_chat_field_title
    "text" -> R.string.planner_chat_field_text
    "startAt", "startDate" -> R.string.planner_chat_field_start
    "endAt", "endDate" -> R.string.planner_chat_field_end
    else -> null
}
