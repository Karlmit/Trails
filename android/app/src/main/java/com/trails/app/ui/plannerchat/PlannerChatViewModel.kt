package com.trails.app.ui.plannerchat

import androidx.annotation.StringRes
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trails.app.R
import com.trails.app.network.TrailsApiService
import com.trails.app.network.PlannerChatTimeout
import com.trails.app.network.dto.PlannerChatMessage
import com.trails.app.network.dto.PlannerChatRequest
import com.trails.app.sync.SyncScheduler
import dagger.hilt.android.lifecycle.HiltViewModel
import java.util.UUID
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

data class PlannerChatState(
    val messages: List<PlannerChatMessage> = emptyList(),
    val enabled: Boolean? = null,
    val hasEarlier: Boolean = false,
    val busy: Boolean = false,
    val loadingEarlier: Boolean = false,
    val draft: String = "",
    @StringRes val error: Int? = null,
    val loadFailed: Boolean = false,
)

@HiltViewModel
class PlannerChatViewModel @Inject constructor(
    savedState: SavedStateHandle,
    private val api: TrailsApiService,
    private val syncScheduler: SyncScheduler,
) : ViewModel() {
    private val tripId: String = checkNotNull(savedState["tripId"])
    private val _state = MutableStateFlow(PlannerChatState())
    val state = _state.asStateFlow()
    private var revision = 0

    fun draft(text: String) = _state.update { it.copy(draft = text.take(4000)) }

    suspend fun refresh() {
        val order = ++revision
        try {
            val watched = _state.value.messages.filter {
                it.role == "CHANGE" && (it.status == "PENDING" || it.status == "APPLYING")
            }.takeLast(60).joinToString(",") { it.id }
            val page = api.plannerChat(tripId, watch = watched.ifEmpty { null })
            if (order != revision) return
            _state.update { current ->
                val changes = page.changes.associateBy { it.id }
                val existing = current.messages.map { message ->
                    changes[message.id]?.let { message.copy(status = it.status, author = it.author) } ?: message
                }
                val messages = (existing + page.messages).associateBy { it.id }.values
                    .sortedWith(compareBy({ it.createdAt }, { it.id }))
                current.copy(
                    messages = messages,
                    enabled = page.enabled,
                    hasEarlier = if (current.messages.isEmpty()) page.hasEarlier else current.hasEarlier,
                    loadFailed = false,
                )
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            if (order == revision) _state.update { it.copy(loadFailed = true) }
        }
    }

    fun retry() { viewModelScope.launch { refresh() } }

    fun earlier() {
        val snapshot = _state.value
        val first = snapshot.messages.firstOrNull() ?: return
        if (snapshot.loadingEarlier) return
        _state.update { it.copy(loadingEarlier = true) }
        viewModelScope.launch {
            try {
                val page = api.plannerChat(tripId, first.id)
                _state.update { current ->
                    current.copy(
                        messages = (page.messages + current.messages).distinctBy { it.id },
                        hasEarlier = page.hasEarlier,
                        loadFailed = false,
                    )
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                _state.update { it.copy(loadFailed = true) }
            } finally {
                _state.update { it.copy(loadingEarlier = false) }
            }
        }
    }

    fun send() {
        val current = _state.value
        val text = current.draft.trim()
        if (text.isNotEmpty() && current.enabled == true) {
            submit(PlannerChatRequest("message", UUID.randomUUID().toString(), text))
        }
    }

    fun decide(id: String, apply: Boolean) = submit(PlannerChatRequest(if (apply) "apply" else "dismiss", id))

    private fun submit(request: PlannerChatRequest) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, error = null) }
        viewModelScope.launch {
            try {
                val result = api.postPlannerChat(tripId, request, PlannerChatTimeout)
                val code = if (result.isSuccessful) null else {
                    result.errorBody()?.use { body ->
                        runCatching {
                            Json.parseToJsonElement(body.string()).jsonObject["error"]?.jsonPrimitive?.content
                        }.getOrNull()
                    } ?: "request_failed"
                }
                _state.update {
                    it.copy(
                        draft = if (request.type == "message" && (code == null || code == "ai_unavailable")) "" else it.draft,
                        error = when (code) {
                            null -> null
                            "ai_unavailable" -> R.string.planner_chat_error_ai
                            "chat_busy" -> R.string.planner_chat_error_busy
                            "change_failed" -> R.string.planner_chat_error_change
                            "already_handled" -> R.string.planner_chat_error_handled
                            else -> R.string.planner_chat_error_generic
                        },
                    )
                }
                if (result.isSuccessful && request.type == "apply") syncScheduler.syncTripNow(tripId)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                _state.update { it.copy(error = R.string.planner_chat_error_generic) }
            } finally {
                _state.update { it.copy(busy = false) }
            }
            refresh()
        }
    }
}
