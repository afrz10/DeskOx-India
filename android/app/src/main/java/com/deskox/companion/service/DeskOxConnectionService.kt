package com.deskox.companion.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.deskox.companion.data.DiagnosticLogger
import com.deskox.companion.data.PairedHostStore
import com.deskox.companion.network.ConnectionState
import com.deskox.companion.network.DeskOxSocketClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Foreground service maintaining persistent encrypted Wi-Fi connection to the Desk Ox Windows host.
 * Automatically reacts to Wi-Fi availability/loss and holds a bounded WifiLock while active.
 */
class DeskOxConnectionService : Service() {
    inner class LocalBinder : Binder() {
        val service: DeskOxConnectionService get() = this@DeskOxConnectionService
    }

    private val binder = LocalBinder()
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    lateinit var store: PairedHostStore
        private set
    lateinit var client: DeskOxSocketClient
        private set

    private var connectivityManager: ConnectivityManager? = null
    private var wifiLock: WifiManager.WifiLock? = null

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            if (store.autoReconnect && store.getPairedHost() != null) {
                DiagnosticLogger.info("Wi-Fi network available; triggering auto-reconnect")
                client.reconnectIfPaired()
            }
        }

        override fun onLost(network: Network) {
            DiagnosticLogger.warn("Wi-Fi network lost")
            client.onNetworkLost()
        }
    }

    override fun onCreate() {
        super.onCreate()
        store = PairedHostStore(this)
        client = DeskOxSocketClient(store, serviceScope)
        ensureNotificationChannel()

        try {
            startForeground(NOTIFICATION_ID, buildNotification("Standby — Ready to connect"))
        } catch (e: Exception) {
            DiagnosticLogger.error("Unable to promote foreground service: ${e.message}")
        }

        val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        wifiLock = wifiManager?.createWifiLock(
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            },
            "deskox_wifi_keepalive",
        )?.apply {
            setReferenceCounted(false)
        }

        connectivityManager = getSystemService(ConnectivityManager::class.java)
        val req = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .build()
        try {
            connectivityManager?.registerNetworkCallback(req, networkCallback)
        } catch (e: Exception) {
            DiagnosticLogger.warn("Could not register Wi-Fi callback: ${e.message}")
        }

        serviceScope.launch {
            client.state.collect { state ->
                updateWifiLock(state)
                val text = when (state) {
                    ConnectionState.CONNECTED ->
                        "Connected to ${store.getPairedHost()?.hostName ?: "Desk Ox"}"
                    ConnectionState.AWAITING_APPROVAL ->
                        "Waiting for pairing approval on host"
                    ConnectionState.RECONNECTING ->
                        "Reconnecting to paired host…"
                    ConnectionState.CONNECTING ->
                        "Connecting…"
                    ConnectionState.ERROR ->
                        "Connection error"
                    ConnectionState.DISCONNECTED ->
                        "Disconnected"
                }
                getSystemService(NotificationManager::class.java)
                    ?.notify(NOTIFICATION_ID, buildNotification(text))
            }
        }

        if (store.autoReconnect) {
            client.reconnectIfPaired()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (store.autoReconnect && store.getPairedHost() != null) {
            client.reconnectIfPaired()
        }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onDestroy() {
        releaseWifiLock()
        try {
            connectivityManager?.unregisterNetworkCallback(networkCallback)
        } catch (_: Exception) {
        }
        client.disconnect(userInitiated = false)
        serviceScope.cancel()
        super.onDestroy()
    }

    fun isIgnoringBatteryOptimizations(): Boolean {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        return pm.isIgnoringBatteryOptimizations(packageName)
    }

    private fun updateWifiLock(state: ConnectionState) {
        val shouldHold = state == ConnectionState.CONNECTED ||
            state == ConnectionState.CONNECTING ||
            state == ConnectionState.AWAITING_APPROVAL ||
            state == ConnectionState.RECONNECTING
        if (shouldHold) {
            try {
                if (wifiLock?.isHeld == false) wifiLock?.acquire()
            } catch (e: Exception) {
                DiagnosticLogger.warn("Could not acquire Wi-Fi lock: ${e.message}")
            }
        } else {
            releaseWifiLock()
        }
    }

    private fun releaseWifiLock() {
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Desk Ox Connectivity",
                NotificationManager.IMPORTANCE_LOW,
            )
            getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(statusText: String): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Desk Ox Companion")
            .setContentText(statusText)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setOngoing(true)
            .build()

    companion object {
        private const val CHANNEL_ID = "deskox_connectivity"
        private const val NOTIFICATION_ID = 4470
    }
}
