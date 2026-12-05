package com.trails.app.ui.plannerchat

import android.content.Context
import android.net.Uri
import androidx.annotation.StringRes
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trails.app.R
import com.trails.app.auth.AuthRepository
import com.trails.app.di.BASE_URL
import com.trails.app.network.TrailsApiService
import com.trails.app.network.PlannerChatTimeout
import com.trails.app.network.dto.PlannerCalendarStatus
import com.trails.app.network.dto.PlannerChatAttachment
import com.trails.app.network.dto.PlannerChatMessage
import com.trails.app.network.dto.PlannerChatRequest
import com.trails.app.sync.SyncScheduler
import com.trails.app.util.openCachedFile
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.RequestBody.Companion.toRequestBody
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject

data class PlannerChatState(
    val messages: List<PlannerChatMessage> = emptyList(),
    val enabled: Boolean? = null,
    val calendar: PlannerCalendarStatus? = null,
    val hasEarlier: Boolean = false,
    val busy: Boolean = false,
    val outgoing: PlannerChatMessage? = null,
    val loadingEarlier: Boolean = false,
    val draft: String = "",
    val files: List<SelectedPlannerFile> = emptyList(),
    val selectingFiles: Boolean = false,
    val openingFile: Boolean = false,
    @StringRes val error: Int? = null,
    val errorDetail: String? = null,
    val loadFailed: Boolean = false,
)

@HiltViewModel
class PlannerChatViewModel @Inject constructor(
    private val savedState: SavedStateHandle,
    authRepository: AuthRepository,
    @ApplicationContext private val context: Context,
    private val api: TrailsApiService,
    private val syncScheduler: SyncScheduler,
    private val plannerDrafts: PlannerDrafts,
) : ViewModel() {
    private val tripId: String = checkNotNull(savedState["tripId"])
    val username = authRepository.username
    val calendarSettingsUrl = "${BASE_URL}trips/$tripId/planner-chat/calendar"
    private val _state = MutableStateFlow(PlannerChatState(draft = savedState["plannerDraft"] ?: ""))
    private val downloads = ConcurrentHashMap<String, Mutex>()
    private val previewSlots = Semaphore(2)
    val state = _state.asStateFlow()
    private var revision = 0
    private var draftOwner: String? = null
    private var pendingSend: PendingPlannerSend? = null

    init {
        viewModelScope.launch {
            val owner = username.filterNotNull().first()
            draftOwner = owner
            val restored = _state.value.draft.ifEmpty { plannerDrafts.read(tripId, owner) }
            draft(restored)
            pendingSend = plannerDrafts.pending(tripId, owner)
            val matching = pendingSend?.takeIf { it.request.text == restored.trim() }
            if (matching != null) _state.update { it.copy(files = matching.files) }
        }
    }

    private fun clearPending(id: String) {
        if (pendingSend?.request?.id == id) pendingSend = null
        draftOwner?.let { plannerDrafts.clearPending(tripId, it, id) }
    }

    fun draft(text: String) {
        val value = text.take(4000)
        savedState["plannerDraft"] = value
        draftOwner?.let { plannerDrafts.write(tripId, it, value) }
        _state.update { it.copy(draft = value) }
    }

    suspend fun refresh() {
        val order = ++revision
        try {
            val watched = _state.value.messages.filter {
                it.role == "CHANGE" && (it.status == "PENDING" || it.status == "APPLYING")
            }.takeLast(60).joinToString(",") { it.id }
            val page = api.plannerChat(tripId, watch = watched.ifEmpty { null })
            if (order != revision) return
            val previous = _state.value
            val pending = pendingSend
            val pendingId = previous.outgoing?.id ?: pending?.request?.id
            val acknowledged = pendingId != null && page.messages.any { it.id == pendingId }
            val accepted = acknowledged && (previous.outgoing != null ||
                (pending?.request?.text == previous.draft.trim() && pending.files == previous.files))
            if (acknowledged) clearPending(checkNotNull(pendingId))
            if (accepted) draft("")
            val newTimelineReceipt = (previous.enabled != null || acknowledged) && page.messages.any { message ->
                message.status == "APPLIED" && message.action?.addedEntryId != null &&
                    previous.messages.none { it.id == message.id }
            }
            _state.update { current ->
                val changes = page.changes.associateBy { it.id }
                val existing = current.messages.map { message ->
                    changes[message.id]?.let {
                        message.copy(status = it.status, author = it.author, action = it.action ?: message.action)
                    } ?: message
                }
                val messages = (existing + page.messages).associateBy { it.id }.values
                    .sortedWith(compareBy({ it.createdAt }, { it.id }))
                current.copy(
                    messages = messages,
                    files = if (accepted) emptyList() else current.files,
                    error = if (accepted) null else current.error,
                    errorDetail = if (accepted) null else current.errorDetail,
                    enabled = page.enabled,
                    calendar = page.calendar,
                    hasEarlier = if (current.messages.isEmpty()) page.hasEarlier else current.hasEarlier,
                    loadFailed = false,
                )
            }
            if (newTimelineReceipt) syncScheduler.syncTripNow(tripId)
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

    fun pick(uris: List<Uri>) {
        val current = _state.value
        if (uris.isEmpty() || current.busy || current.selectingFiles) return
        val additions = uris.distinct().filterNot { uri -> current.files.any { it.uri == uri } }
        if (current.files.size + additions.size > MAX_PLANNER_FILES) {
            _state.update { it.copy(error = R.string.planner_chat_error_file_limit, errorDetail = null) }
            return
        }
        _state.update { it.copy(selectingFiles = true) }
        viewModelScope.launch {
            try {
                val picked = withContext(Dispatchers.IO) {
                    additions.map { context.contentResolver.describePlannerFile(it, context.getString(R.string.planner_chat_file)) }
                }
                val all = _state.value.files + picked
                if (all.any { (it.sizeBytes ?: 0) > MAX_PLANNER_FILE_BYTES } ||
                    all.sumOf { it.sizeBytes ?: 0 } > MAX_PLANNER_TOTAL_BYTES
                ) throw PlannerFileLimit()
                _state.update { it.copy(files = all, error = null, errorDetail = null) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: PlannerFileLimit) {
                _state.update { it.copy(error = R.string.planner_chat_error_file_limit, errorDetail = null) }
            } catch (_: Exception) {
                _state.update { it.copy(error = R.string.planner_chat_error_file_open, errorDetail = null) }
            } finally {
                _state.update { it.copy(selectingFiles = false) }
            }
        }
    }

    fun removeFile(uri: Uri) = _state.update { it.copy(files = it.files.filterNot { file -> file.uri == uri }) }

    fun open(attachment: PlannerChatAttachment) {
        if (_state.value.openingFile) return
        _state.update { it.copy(openingFile = true, error = null, errorDetail = null) }
        viewModelScope.launch {
            try {
                val downloaded = cacheFile(attachment)
                openCachedFile(context, downloaded.absolutePath, attachment.mimeType)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                _state.update { it.copy(error = R.string.planner_chat_error_file_open, errorDetail = null) }
            } finally {
                _state.update { it.copy(openingFile = false) }
            }
        }
    }

    suspend fun preview(attachment: PlannerChatAttachment): File? = try {
        previewSlots.withPermit { cacheFile(attachment) }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }

    private suspend fun cacheFile(attachment: PlannerChatAttachment): File = withContext(Dispatchers.IO) {
        downloads.getOrPut(attachment.id) { Mutex() }.withLock {
            val suffix = when (attachment.mimeType) {
                "application/pdf" -> ".pdf"
                "image/jpeg" -> ".jpg"
                "image/png" -> ".png"
                "image/webp" -> ".webp"
                else -> throw IOException("Unsupported file")
            }
            val directory = File(context.cacheDir, "planner-chat").apply { mkdirs() }
            val cutoff = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
            directory.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { it.delete() }
            val target = File(directory, UUID.fromString(attachment.id).toString() + suffix)
            if (target.isFile && target.length() == attachment.sizeBytes) return@withLock target
            val pending = File.createTempFile("shared-", ".tmp", directory)
            try {
                api.plannerChatFile(tripId, attachment.id).use { body ->
                    val count = pending.outputStream().use { body.byteStream().copyPlannerFile(it, MAX_PLANNER_FILE_BYTES) }
                    if (count != attachment.sizeBytes) throw IOException("Incomplete file")
                }
                if (!pending.renameTo(target)) throw IOException("Could not save file")
                target
            } finally {
                pending.delete()
            }
        }
    }

    fun send() {
        val current = _state.value
        val text = current.draft.trim()
        if ((text.isNotEmpty() || current.files.isNotEmpty()) && current.enabled == true && !current.selectingFiles) {
            val retry = pendingSend?.takeIf { it.request.text == text && it.files == current.files }
            val request = retry?.request ?: PlannerChatRequest("message", UUID.randomUUID().toString(), text)
            submit(request, current.files)
        }
    }

    fun decide(id: String, apply: Boolean) = submit(PlannerChatRequest(if (apply) "apply" else "dismiss", id))

    private fun submit(request: PlannerChatRequest, files: List<SelectedPlannerFile> = emptyList()) {
        if (_state.value.busy) return
        val outgoing = if (request.type == "message") PlannerChatMessage(
            id = request.id,
            role = "USER",
            body = request.text.orEmpty(),
            author = draftOwner,
            createdAt = Instant.now().toString(),
            attachments = files.map { PlannerChatAttachment("", it.name, "", it.sizeBytes ?: 0) },
        ) else null
        if (outgoing != null) {
            val send = PendingPlannerSend(request, files)
            pendingSend = send
            draftOwner?.let { plannerDrafts.markPending(tripId, it, send) }
        }
        _state.update { it.copy(busy = true, outgoing = outgoing, error = null, errorDetail = null) }
        viewModelScope.launch {
            try {
                val result = try {
                    if (files.isEmpty()) api.postPlannerChat(tripId, request, PlannerChatTimeout)
                    else api.postPlannerChatFiles(
                        tripId, request.id.toRequestBody(), request.text.orEmpty().toRequestBody(),
                        plannerParts(context.contentResolver, files), PlannerChatTimeout,
                    )
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: PlannerFileLimit) {
                    clearPending(request.id)
                    _state.update { it.copy(error = R.string.planner_chat_error_file_limit) }
                    return@launch
                } catch (_: Exception) {
                    null
                }
                val success = result?.isSuccessful == true
                val payload = if (success) result?.body() else result?.errorBody()?.use { body ->
                    runCatching { Json.parseToJsonElement(body.string()).jsonObject }.getOrNull()
                }
                val code = if (success) null else
                    (payload?.get("error") as? JsonPrimitive)?.contentOrNull ?: "request_failed"
                val acceptedByResponse = success || code == "ai_unavailable"
                // The connection can drop after the server saves the message. Check the same
                // message ID before restoring the composer and offering a retry.
                val uncertainDelivery = code == "request_failed" || code == "chat_busy"
                if (outgoing != null && uncertainDelivery && _state.value.messages.none { it.id == outgoing.id }) {
                    withTimeoutOrNull(4_000) { refresh() }
                }
                val acknowledged = outgoing != null && _state.value.messages.any { it.id == outgoing.id }
                val sent = outgoing != null && (acknowledged || acceptedByResponse)
                if (outgoing != null && (sent || !uncertainDelivery)) clearPending(request.id)
                if (sent) draft("")
                val responseMessage = payload?.get("message")?.let { json ->
                    runCatching { Json.decodeFromJsonElement<PlannerChatMessage>(json) }.getOrNull()
                        ?.takeIf { it.id == request.id }
                }
                _state.update { current ->
                    val messages = if (outgoing != null && acceptedByResponse) {
                        val serverMessage = responseMessage ?: current.messages.firstOrNull { it.id == outgoing.id }
                        val settled = (serverMessage ?: outgoing).copy(status = if (code == "ai_unavailable") "FAILED" else null)
                        (current.messages.filterNot { it.id == outgoing.id } + settled)
                            .sortedWith(compareBy({ it.createdAt }, { it.id }))
                    } else current.messages
                    current.copy(
                        messages = messages,
                        files = if (sent) emptyList() else current.files,
                        errorDetail = (payload?.get("detail") as? JsonPrimitive)?.contentOrNull,
                        error = when {
                            code == null || sent -> null
                            code == "attachment_limit" -> R.string.planner_chat_error_file_limit
                            code == "attachment_type" -> R.string.planner_chat_error_file_type
                            code == "chat_busy" -> R.string.planner_chat_error_busy
                            code == "change_failed" -> R.string.planner_chat_error_change
                            code == "already_handled" -> R.string.planner_chat_error_handled
                            else -> R.string.planner_chat_error_generic
                        },
                    )
                }
                if (success && request.type == "apply") syncScheduler.syncTripNow(tripId)
            } finally {
                _state.update { it.copy(busy = false, outgoing = null) }
            }
            refresh()
        }
    }
}
