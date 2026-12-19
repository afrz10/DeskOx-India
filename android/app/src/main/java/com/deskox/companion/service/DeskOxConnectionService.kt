package com.deskox.companion.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Binder
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.deskox.companion.data.DiagnosticLogger
import com.deskox.companion.data.PairedHostStore
import com.deskox.companion.network.DeskOxSocketClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Foreground service maintaining persistent encrypted Wi-Fi connection to the Desk Ox Windows host.
 * Automatically attempts reconnection when Wi-Fi becomes available.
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
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            if (store.autoReconnect && store.getPairedHost() != null) {
                DiagnosticLogger.info("Wi-Fi network available; triggering auto-reconnect")
                client.reconnectIfPaired()
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        store = PairedHostStore(this)
        client = DeskOxSocketClient(store, serviceScope)
        ensureNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification("Standby — Ready to connect"))

        connectivityManager = getSystemService(ConnectivityManager::class.java)
        val req = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .build()
        connectivityManager?.registerNetworkCallback(req, networkCallback)

        serviceScope.launch {
            client.state.collect { state ->
                val text = when (state) {
                    com.deskox.companion.network.ConnectionState.CONNECTED ->
                        "Connected to ${store.getPairedHost()?.hostName ?: "Desk Ox"}"
                    com.deskox.companion.network.ConnectionState.AWAITING_APPROVAL ->
                        "Waiting for pairing approval on host"
                    com.deskox.companion.network.ConnectionState.RECONNECTING ->
                        "Reconnecting to paired host…"
                    com.deskox.companion.network.ConnectionState.CONNECTING ->
                        "Connecting…"
                    com.deskox.companion.network.ConnectionState.ERROR ->
                        "Connection error"
                    com.deskox.companion.network.ConnectionState.DISCONNECTED ->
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
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onDestroy() {
        try {
            connectivityManager?.unregisterNetworkCallback(networkCallback)
        } catch (_: Exception) {
        }
        client.disconnect(userInitiated = false)
        serviceScope.cancel()
        super.onDestroy()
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
