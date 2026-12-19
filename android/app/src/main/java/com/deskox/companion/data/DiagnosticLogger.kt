package com.deskox.companion.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class CompanionLogEntry(
    val timestamp: String,
    val level: String,
    val message: String,
)

object DiagnosticLogger {
    private const val MAX_ENTRIES = 150
    private val fmt = SimpleDateFormat("HH:mm:ss", Locale.US)
    private val _entries = MutableStateFlow<List<CompanionLogEntry>>(emptyList())
    val entries: StateFlow<List<CompanionLogEntry>> = _entries

    fun info(message: String) = append("INFO", message)
    fun warn(message: String) = append("WARN", message)
    fun error(message: String) = append("ERROR", message)

    private fun append(level: String, message: String) {
        val next = CompanionLogEntry(fmt.format(Date()), level, message)
        _entries.value = (_entries.value + next).takeLast(MAX_ENTRIES)
    }

    fun clear() {
        _entries.value = emptyList()
    }
}
