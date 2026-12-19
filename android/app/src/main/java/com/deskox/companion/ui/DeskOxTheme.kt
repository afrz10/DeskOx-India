package com.deskox.companion.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

object OxColors {
    val Canvas = Color(0xFF0E1116)
    val Surface = Color(0xFF151921)
    val SurfaceAlt = Color(0xFF1B212C)
    val Border = Color(0xFF242B38)
    val TextPrimary = Color(0xFFF1F4F9)
    val TextMuted = Color(0xFF93A0B4)
    val TextSubtle = Color(0xFF647187)
    val Accent = Color(0xFF3B82F6)
    val Ok = Color(0xFF22C55E)
    val Warn = Color(0xFFF59E0B)
    val Err = Color(0xFFEF4444)
}

private val DeskOxDarkScheme = darkColorScheme(
    primary = OxColors.Accent,
    onPrimary = Color.White,
    background = OxColors.Canvas,
    onBackground = OxColors.TextPrimary,
    surface = OxColors.Surface,
    onSurface = OxColors.TextPrimary,
    surfaceVariant = OxColors.SurfaceAlt,
    onSurfaceVariant = OxColors.TextMuted,
    outline = OxColors.Border,
    error = OxColors.Err,
)

@Composable
fun DeskOxTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DeskOxDarkScheme,
        content = content,
    )
}
