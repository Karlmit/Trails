package com.trails.app.ui.plannerchat

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okio.BufferedSink

internal const val MAX_PLANNER_FILES = 4
internal const val MAX_PLANNER_FILE_BYTES = 10L * 1024 * 1024
internal const val MAX_PLANNER_TOTAL_BYTES = 20L * 1024 * 1024
internal val plannerFileTypes = arrayOf("application/pdf", "image/jpeg", "image/png", "image/webp")

data class SelectedPlannerFile(val uri: Uri, val name: String, val sizeBytes: Long?)

internal class PlannerFileLimit : IOException()

internal fun ContentResolver.describePlannerFile(uri: Uri, fallback: String): SelectedPlannerFile {
    val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
    return query(uri, columns, null, null, null)?.use { cursor ->
        if (!cursor.moveToFirst()) return@use null
        val name = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        val size = cursor.getColumnIndex(OpenableColumns.SIZE)
        SelectedPlannerFile(
            uri,
            (if (name < 0 || cursor.isNull(name)) fallback else cursor.getString(name)).take(160),
            if (size < 0 || cursor.isNull(size)) null else cursor.getLong(size).takeIf { it >= 0 },
        )
    } ?: SelectedPlannerFile(uri, fallback, null)
}

internal fun plannerParts(resolver: ContentResolver, files: List<SelectedPlannerFile>): List<MultipartBody.Part> {
    var remaining = MAX_PLANNER_TOTAL_BYTES
    return files.map { file ->
        val body = object : RequestBody() {
            override fun contentType() = null

            override fun isOneShot() = true

            override fun writeTo(sink: BufferedSink) {
                val input = resolver.openInputStream(file.uri) ?: throw IOException("File unavailable")
                val bytes = input.use { it.copyPlannerFile(sink.outputStream(), minOf(remaining, MAX_PLANNER_FILE_BYTES)) }
                remaining -= bytes
            }
        }
        MultipartBody.Part.createFormData("files", file.name, body)
    }
}

internal fun InputStream.copyPlannerFile(destination: OutputStream, limit: Long): Long {
    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
    var total = 0L
    while (true) {
        val count = read(buffer)
        if (count < 0) return total
        total += count
        if (total > limit) throw PlannerFileLimit()
        destination.write(buffer, 0, count)
    }
}
