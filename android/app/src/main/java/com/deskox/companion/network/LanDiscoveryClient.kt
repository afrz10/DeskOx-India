package com.deskox.companion.network

import com.deskox.companion.data.DiagnosticLogger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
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
 * Matches /service/src/discovery.ts.
 */
object LanDiscoveryClient {
    private const val DISCOVERY_PORT = 44701
    private const val QUERY = "DESK_OX_DISCOVER_V1"

    suspend fun discover(timeoutMs: Int = 2200): List<DiscoveredHost> = withContext(Dispatchers.IO) {
        val results = linkedMapOf<String, DiscoveredHost>()
        var socket: DatagramSocket? = null
        try {
            socket = DatagramSocket()
            socket.broadcast = true
            socket.soTimeout = 600

            val payload = QUERY.toByteArray(StandardCharsets.UTF_8)
            val broadcastAddr = InetAddress.getByName("255.255.255.255")
            socket.send(DatagramPacket(payload, payload.size, broadcastAddr, DISCOVERY_PORT))

            val deadline = System.currentTimeMillis() + timeoutMs
            val buf = ByteArray(2048)
            while (System.currentTimeMillis() < deadline) {
                val packet = DatagramPacket(buf, buf.size)
                try {
                    socket.receive(packet)
                    val text = String(packet.data, 0, packet.length, StandardCharsets.UTF_8)
                    val json = JSONObject(text)
                    if (json.optString("type") == "DESK_OX_HOST_V1") {
                        val hostId = json.getString("hostId")
                        val port = json.getInt("port")
                        val path = json.optString("path", "/ws/device")
                        val hostAddr = packet.address.hostAddress ?: continue
                        results[hostId] = DiscoveredHost(
                            hostId = hostId,
                            hostName = json.getString("hostName"),
                            fingerprint = json.getString("fingerprint"),
                            wsUrl = "ws://$hostAddr:$port$path",
                        )
                    }
                } catch (_: SocketTimeoutException) {
                    // Continue until overall deadline
                }
            }
            DiagnosticLogger.info("LAN scan found ${results.size} Desk Ox host(s)")
        } catch (e: Exception) {
            DiagnosticLogger.warn("LAN discovery error: ${e.message}")
        } finally {
            socket?.close()
        }
        results.values.toList()
    }
}
