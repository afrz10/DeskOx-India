package com.deskox.companion

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.deskox.companion.data.DiagnosticLogger
import com.deskox.companion.network.ConnectionState
import com.deskox.companion.network.DiscoveredHost
import com.deskox.companion.network.LanDiscoveryClient
import com.deskox.companion.service.DeskOxConnectionService
import com.deskox.companion.ui.DeskOxTheme
import com.deskox.companion.ui.OxColors
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private var boundService by mutableStateOf<DeskOxConnectionService?>(null)
    private var notifGranted by mutableStateOf(true)

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            notifGranted = granted
        }

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            boundService = (service as DeskOxConnectionService.LocalBinder).service
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            boundService = null
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        notifGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }

        val serviceIntent = Intent(this, DeskOxConnectionService::class.java)
        startForegroundService(serviceIntent)
        bindService(serviceIntent, serviceConnection, Context.BIND_AUTO_CREATE)

        setContent {
            DeskOxTheme {
                CompanionRoot(
                    service = boundService,
                    notificationsGranted = notifGranted,
                    onRequestNotifications = {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        }
                    },
                )
            }
        }
    }

    override fun onDestroy() {
        try {
            unbindService(serviceConnection)
        } catch (_: Exception) {
        }
        super.onDestroy()
    }
}

@Composable
private fun CompanionRoot(
    service: DeskOxConnectionService?,
    notificationsGranted: Boolean,
    onRequestNotifications: () -> Unit,
) {
    var selectedTab by remember { mutableIntStateOf(0) }
    val tabs = listOf("Connection", "Preferences", "Permissions", "Logs")

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(OxColors.Canvas),
    ) {
        Column(modifier = Modifier.padding(horizontal = 20.dp, vertical = 18.dp)) {
            Text(
                text = "Desk Ox",
                fontSize = 22.sp,
                fontWeight = FontWeight.SemiBold,
                color = OxColors.TextPrimary,
            )
            Text(
                text = service?.let { "Device fingerprint · ${it.client.localFingerprint}" }
                    ?: "Starting background service…",
                fontSize = 12.sp,
                fontFamily = FontFamily.Monospace,
                color = OxColors.TextSubtle,
            )
        }

        TabRow(
            selectedTabIndex = selectedTab,
            containerColor = OxColors.Surface,
            contentColor = OxColors.TextPrimary,
        ) {
            tabs.forEachIndexed { idx, label ->
                Tab(
                    selected = selectedTab == idx,
                    onClick = { selectedTab = idx },
                    text = { Text(label, fontSize = 12.sp) },
                )
            }
        }

        if (service == null) {
            Column(
                modifier = Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("Initializing Desk Ox service…", color = OxColors.TextMuted)
            }
            return@Column
        }

        when (selectedTab) {
            0 -> ConnectionTab(service)
            1 -> PreferencesTab(service)
            2 -> PermissionsTab(service, notificationsGranted, onRequestNotifications)
            3 -> LogsTab()
        }
    }
}

@Composable
private fun ConnectionTab(service: DeskOxConnectionService) {
    val state by service.client.state.collectAsState()
    val sasCode by service.client.sasCode.collectAsState()
    val lastError by service.client.lastError.collectAsState()
    val rttMs by service.client.rttMs.collectAsState()
    val messages by service.client.messages.collectAsState()
    val pairedHost = remember(state) { service.store.getPairedHost() }

    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var wsUrl by remember(pairedHost?.wsUrl) { mutableStateOf(pairedHost?.wsUrl ?: "192.168.1.10") }
    var pairingCode by remember { mutableStateOf("") }
    var draft by remember { mutableStateOf("") }
    var discovered by remember { mutableStateOf<List<DiscoveredHost>>(emptyList()) }
    var scanning by remember { mutableStateOf(false) }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(OxColors.Surface, RoundedCornerShape(16.dp))
                    .border(1.dp, OxColors.Border, RoundedCornerShape(16.dp))
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text("Status", fontSize = 12.sp, color = OxColors.TextSubtle)
                Text(
                    text = state.name.replace('_', ' '),
                    fontSize = 20.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = if (state == ConnectionState.CONNECTED) OxColors.Ok else OxColors.TextPrimary,
                )
                if (pairedHost != null) {
                    Text(
                        text = "${pairedHost.hostName} · ${pairedHost.fingerprint} · RTT ${rttMs?.let { "$it ms" } ?: "—"}",
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace,
                        color = OxColors.TextMuted,
                    )
                }
                if (lastError != null) {
                    Text(text = lastError!!, fontSize = 12.sp, color = OxColors.Err)
                }
                if (state == ConnectionState.AWAITING_APPROVAL && sasCode != null) {
                    Spacer(Modifier.height(4.dp))
                    Text("Verify matching code on Windows host:", fontSize = 12.sp, color = OxColors.TextMuted)
                    Text(
                        text = sasCode!!,
                        fontSize = 28.sp,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.SemiBold,
                        color = OxColors.TextPrimary,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (pairedHost != null && state != ConnectionState.CONNECTED) {
                        Button(
                            onClick = { service.client.reconnectIfPaired(wsUrl.takeIf { it.isNotBlank() }, userInitiated = true) },
                            colors = ButtonDefaults.buttonColors(containerColor = OxColors.Accent),
                        ) {
                            Text("Reconnect")
                        }
                    }
                    if (state == ConnectionState.CONNECTED) {
                        OutlinedButton(onClick = { service.client.sendPing() }) { Text("Ping") }
                        OutlinedButton(onClick = { service.client.disconnect() }) { Text("Disconnect") }
                    }
                    if (pairedHost != null) {
                        OutlinedButton(onClick = { service.client.unpair() }) { Text("Unpair") }
                    }
                }
            }
        }

        if (pairedHost == null) {
            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(OxColors.Surface, RoundedCornerShape(16.dp))
                        .border(1.dp, OxColors.Border, RoundedCornerShape(16.dp))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text("Pair with Windows Host", fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = OxColors.TextPrimary)
                    OutlinedButton(
                        enabled = !scanning,
                        onClick = {
                            scanning = true
                            scope.launch {
                                discovered = LanDiscoveryClient.discover(context)
                                scanning = false
                            }
                        },
                    ) {
                        Text(if (scanning) "Scanning LAN…" else "Scan Local Wi-Fi")
                    }
                    discovered.forEach { host ->
                        OutlinedButton(onClick = { wsUrl = host.wsUrl }) {
                            Text("${host.hostName} (${host.fingerprint})")
                        }
                    }
                    OutlinedTextField(
                        value = wsUrl,
                        onValueChange = { wsUrl = it },
                        label = { Text("Host IP or WebSocket URL") },
                        placeholder = { Text("192.168.1.42 or ws://192.168.1.42:44700/ws/device") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = pairingCode,
                        onValueChange = { pairingCode = it.filter { ch -> ch.isDigit() }.take(6) },
                        label = { Text("6-Digit Pairing Code") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Button(
                        onClick = { service.client.startPairing(wsUrl.trim(), pairingCode) },
                        enabled = pairingCode.length == 6,
                        colors = ButtonDefaults.buttonColors(containerColor = OxColors.Accent),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Request Secure Pairing")
                    }
                }
            }
        } else {
            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(OxColors.Surface, RoundedCornerShape(16.dp))
                        .border(1.dp, OxColors.Border, RoundedCornerShape(16.dp))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (state != ConnectionState.CONNECTED) {
                        OutlinedTextField(
                            value = wsUrl,
                            onValueChange = { wsUrl = it },
                            label = { Text("Update Host IP (if DHCP changed)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    Text("Encrypted Messages", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = OxColors.TextPrimary)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(
                            value = draft,
                            onValueChange = { draft = it },
                            placeholder = { Text("Message host…") },
                            singleLine = true,
                            modifier = Modifier.weight(1f),
                        )
                        Button(
                            onClick = {
                                service.client.sendChat(draft)
                                draft = ""
                            },
                            enabled = state == ConnectionState.CONNECTED && draft.isNotBlank(),
                            colors = ButtonDefaults.buttonColors(containerColor = OxColors.Accent),
                        ) {
                            Text("Send")
                        }
                    }
                }
            }
            items(messages) { msg ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(OxColors.SurfaceAlt, RoundedCornerShape(12.dp))
                        .padding(12.dp),
                ) {
                    Text(msg.text, color = OxColors.TextPrimary, fontSize = 14.sp)
                    Text(if (msg.fromHost) "Desk Ox Host" else "This device", color = OxColors.TextSubtle, fontSize = 11.sp)
                }
            }
        }
    }
}

@Composable
private fun PreferencesTab(service: DeskOxConnectionService) {
    var autoReconnect by remember { mutableStateOf(service.store.autoReconnect) }
    var preferWifi by remember { mutableStateOf(service.store.preferWifi) }
    var deviceName by remember { mutableStateOf(service.store.deviceName) }

    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        OutlinedTextField(
            value = deviceName,
            onValueChange = {
                deviceName = it.take(36)
                service.store.deviceName = deviceName
            },
            label = { Text("Device Display Name") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text("Automatic reconnection", color = OxColors.TextPrimary, fontSize = 15.sp)
                Text("Reconnect when paired host is reachable", color = OxColors.TextMuted, fontSize = 12.sp)
            }
            Switch(
                checked = autoReconnect,
                onCheckedChange = {
                    autoReconnect = it
                    service.store.autoReconnect = it
                },
            )
        }
        HorizontalDivider(color = OxColors.Border)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text("Prefer Wi-Fi transport", color = OxColors.TextPrimary, fontSize = 15.sp)
                Text("USB & Bluetooth fallback planned for Milestone 2", color = OxColors.TextMuted, fontSize = 12.sp)
            }
            Switch(
                checked = preferWifi,
                onCheckedChange = {
                    preferWifi = it
                    service.store.preferWifi = it
                },
            )
        }
    }
}

@Composable
private fun PermissionsTab(
    service: DeskOxConnectionService,
    notificationsGranted: Boolean,
    onRequestNotifications: () -> Unit,
) {
    val context = LocalContext.current
    val unrestrictedBattery = remember { service.isIgnoringBatteryOptimizations() }

    Column(
        modifier = Modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        PermissionRow(
            title = "Notifications (Foreground Service)",
            status = if (notificationsGranted) "Granted" else "Not granted",
            actionLabel = if (notificationsGranted) null else "Grant",
            onAction = onRequestNotifications,
        )
        PermissionRow(
            title = "Background Battery Restrictions",
            status = if (unrestrictedBattery) "Unrestricted (recommended)" else "Optimized — may interrupt reconnects",
            actionLabel = "Open",
            onAction = {
                try {
                    context.startActivity(
                        Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                } catch (_: Exception) {
                }
            },
        )
        PermissionRow("Wi-Fi & Local Network", "Declared in Manifest", null, {})
        PermissionRow("Notification Listener / Media Info", "Scheduled · Milestone 2", null, {})
        PermissionRow("Bluetooth Connect", "Scheduled · Milestone 2", null, {})
        PermissionRow("USB Accessory", "Scheduled · Milestone 2", null, {})
    }
}

@Composable
private fun PermissionRow(title: String, status: String, actionLabel: String?, onAction: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(OxColors.Surface, RoundedCornerShape(14.dp))
            .border(1.dp, OxColors.Border, RoundedCornerShape(14.dp))
            .padding(16.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = OxColors.TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium)
            Text(status, color = OxColors.TextMuted, fontSize = 12.sp)
        }
        if (actionLabel != null) {
            Button(
                onClick = onAction,
                colors = ButtonDefaults.buttonColors(containerColor = OxColors.Accent),
            ) { Text(actionLabel) }
        }
    }
}

@Composable
private fun LogsTab() {
    val entries by DiagnosticLogger.entries.collectAsState()
    Column(modifier = Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("Diagnostic Logs (${entries.size})", color = OxColors.TextPrimary, fontWeight = FontWeight.SemiBold)
            OutlinedButton(onClick = { DiagnosticLogger.clear() }) { Text("Clear") }
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            items(entries.reversed()) { entry ->
                Text(
                    text = "${entry.timestamp} [${entry.level}] ${entry.message}",
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    color = when (entry.level) {
                        "ERROR" -> OxColors.Err
                        "WARN" -> OxColors.Warn
                        else -> OxColors.TextMuted
                    },
                )
            }
        }
    }
}
