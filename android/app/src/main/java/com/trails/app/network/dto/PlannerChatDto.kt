package com.trails.app.network.dto

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

@Serializable
data class PlannerChatPage(
    val messages: List<PlannerChatMessage>,
    val hasEarlier: Boolean = false,
    val enabled: Boolean,
    val changes: List<PlannerChatChange> = emptyList(),
    val calendar: PlannerCalendarStatus? = null,
)

@Serializable
data class PlannerCalendarStatus(
    val configured: Boolean = false,
    val calendarName: String? = null,
    val canManage: Boolean = false,
)

@Serializable
data class PlannerChatMessage(
    val id: String,
    val role: String,
    val body: String,
    val author: String? = null,
    val createdAt: String,
    val status: String? = null,
    val action: PlannerChatAction? = null,
    val attachments: List<PlannerChatAttachment> = emptyList(),
)

@Serializable
data class PlannerChatAction(
    val target: String? = null,
    val args: JsonObject,
    val addedEntryId: String? = null,
    val failureDetail: String? = null,
)

@Serializable
data class PlannerChatRequest(val type: String, val id: String, val text: String? = null)

@Serializable
data class PlannerChatChange(
    val id: String,
    val status: String? = null,
    val author: String? = null,
    val action: PlannerChatAction? = null,
)


@Serializable
data class PlannerChatAttachment(
    val id: String,
    val filename: String,
    val mimeType: String,
    val sizeBytes: Long,
)
