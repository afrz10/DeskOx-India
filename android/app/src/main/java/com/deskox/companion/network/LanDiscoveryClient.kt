package com.deskox.companion.network

import android.content.Context
import android.net.wifi.WifiManager
import com.deskox.companion.data.DiagnosticLogger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets

data class DiscoveredHost(
    val hostId: String,
    val hostName: String,
    val fingerprint: String,
    val wsUrl: String,
)

/**
 * Discovers Desk Ox Windows background services on the local Wi-Fi subnet via UDP 44701.
 * Acquires WifiManager.MulticastLock briefly during the scan and probes both 255.255.255.255
 * and directed subnet broadcast addresses (e.g. 192.168.1.255) for reliability across Android OEMs.
 */
object LanDiscoveryClient {
    const val DISCOVERY_PORT = 44701
    private const val QUERY = "DESK_OX_DISCOVER_V1"

    suspend fun discover(context: Context, timeoutMs: Int = 2600): List<DiscoveredHost> = withContext(Dispatchers.IO) {
        val results = linkedMapOf<String, DiscoveredHost>()
        var socket: DatagramSocket? = null
        var multicastLock: WifiManager.MulticastLock? = null

        try {
            val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            multicastLock = wifiManager?.createMulticastLock("deskox_lan_discovery")?.apply {
                setReferenceCounted(false)
                acquire()
            }

            socket = DatagramSocket().apply {
                broadcast = true
                soTimeout = 500
            }

            val targets = collectBroadcastTargets()
            val payload = QUERY.toByteArray(StandardCharsets.UTF_8)
            sendProbes(socket, payload, targets)

            val start = System.currentTimeMillis()
            val deadline = start + timeoutMs
            var resentProbe = false
            val buf = ByteArray(2048)

            while (System.currentTimeMillis() < deadline) {
                if (!resentProbe && System.currentTimeMillis() - start >= timeoutMs / 2) {
                    resentProbe = true
                    sendProbes(socket, payload, targets)
                }

                val packet = DatagramPacket(buf, buf.size)
                try {
                    socket.receive(packet)
                    val text = String(packet.data, 0, packet.length, StandardCharsets.UTF_8)
                    val json = JSONObject(text)
                    if (json.optString("type") == "DESK_OX_HOST_V1") {
                        val hostId = json.optString("hostId").takeIf { it.isNotBlank() } ?: continue
                        val hostName = json.optString("hostName").takeIf { it.isNotBlank() } ?: continue
                        val fingerprint = json.optString("fingerprint").takeIf { it.isNotBlank() } ?: continue
                        val port = json.optInt("port", 44700).takeIf { it in 1..65535 } ?: continue
                        val path = json.optString("path", "/ws/device").ifBlank { "/ws/device" }
                        val hostAddr = packet.address.hostAddress ?: continue
                        results[hostId] = DiscoveredHost(
                            hostId = hostId,
                            hostName = hostName,
                            fingerprint = fingerprint,
                            wsUrl = "ws://$hostAddr:$port$path",
                        )
                    }
                } catch (_: SocketTimeoutException) {
                    // Continue until overall deadline
                } catch (e: Exception) {
                    DiagnosticLogger.warn("Ignored malformed discovery reply: ${e.message}")
                }
            }
            DiagnosticLogger.info(
                "LAN scan (${targets.joinToString { it.hostAddress ?: "?" }}) found ${results.size} Desk Ox host(s)",
            )
        } catch (e: Exception) {
            DiagnosticLogger.warn("LAN discovery error: ${e.message}")
        } finally {
            try {
                socket?.close()
            } catch (_: Exception) {
            }
            try {
                if (multicastLock?.isHeld == true) multicastLock.release()
            } catch (_: Exception) {
            }
        }
        results.values.toList()
    }

    private fun sendProbes(socket: DatagramSocket, payload: ByteArray, targets: List<InetAddress>) {
        targets.forEach { target ->
            try {
                socket.send(DatagramPacket(payload, payload.size, target, DISCOVERY_PORT))
            } catch (e: Exception) {
                DiagnosticLogger.warn("Discovery probe failed for ${target.hostAddress}: ${e.message}")
            }
        }
    }

    private fun collectBroadcastTargets(): List<InetAddress> {
        val unique = linkedMapOf<String, InetAddress>()
        try {
            unique["255.255.255.255"] = InetAddress.getByName("255.255.255.255")
        } catch (_: Exception) {
        }
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces != null && interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                if (!iface.isUp || iface.isLoopback) continue
                for (addr in iface.interfaceAddresses) {
                    val inet = addr.address
                    val bcast = addr.broadcast ?: continue
                    if (inet is Inet4Address && !inet.isLoopbackAddress && !inet.isLinkLocalAddress) {
                        val key = bcast.hostAddress ?: continue
                        unique[key] = bcast
                    }
                }
            }
        } catch (e: Exception) {
            DiagnosticLogger.warn("Could not enumerate subnet broadcast addresses: ${e.message}")
        }
        return unique.values.toList()
    }
}
