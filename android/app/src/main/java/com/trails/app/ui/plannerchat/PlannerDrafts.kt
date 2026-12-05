package com.trails.app.ui.plannerchat

import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton

/** Keeps unsent text when the drawer replaces the trip's current tab. */
@Singleton
class PlannerDrafts @Inject constructor() {
    private val drafts = ConcurrentHashMap<Pair<String, String>, String>()

    fun read(tripId: String, username: String): String = drafts[tripId to username].orEmpty()

    fun write(tripId: String, username: String, text: String) {
        val key = tripId to username
        if (text.isEmpty()) drafts.remove(key) else drafts[key] = text
    }
}
