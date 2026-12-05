package com.trails.app.ui.plannerchat

import com.trails.app.network.dto.PlannerChatRequest
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton

internal data class PendingPlannerSend(val request: PlannerChatRequest, val files: List<SelectedPlannerFile>)

/** Keeps unsent text and delivery IDs when the drawer replaces the trip's current tab. */
@Singleton
class PlannerDrafts @Inject constructor() {
    private val drafts = ConcurrentHashMap<Pair<String, String>, String>()
    private val pending = ConcurrentHashMap<Pair<String, String>, PendingPlannerSend>()

    internal fun pending(tripId: String, username: String) = pending[tripId to username]

    internal fun markPending(tripId: String, username: String, send: PendingPlannerSend) {
        pending[tripId to username] = send
    }

    internal fun clearPending(tripId: String, username: String, id: String) {
        pending.computeIfPresent(tripId to username) { _, send -> send.takeUnless { it.request.id == id } }
    }

    fun read(tripId: String, username: String): String = drafts[tripId to username].orEmpty()

    fun write(tripId: String, username: String, text: String) {
        val key = tripId to username
        if (text.isEmpty()) drafts.remove(key) else drafts[key] = text
    }
}
