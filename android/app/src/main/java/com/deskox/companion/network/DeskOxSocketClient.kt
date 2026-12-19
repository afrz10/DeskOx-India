package com.deskox.companion.network

import android.os.Build
import com.deskox.companion.crypto.DeskOxCrypto
import com.deskox.companion.crypto.LocalIdentity
import com.deskox.companion.data.DiagnosticLogger
import com.deskox.companion.data.PairedHost
import com.deskox.companion.data.PairedHostStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.min
import kotlin.math.pow

enum class ConnectionState {
    DISCONNECTED,
    CONNECTING,
    AWAITING_APPROVAL,
    CONNECTED,
    RECONNECTING,
    ERROR,
}

data class ChatMessage(
    val id: String,
    val fromHost: Boolean,
    val text: String,
    val timestampMs: Long,
)

/**
 * OkHttp WebSocket client speaking Desk Ox Wire Protocol v1 (deskox/1).
 * Handles encrypted pairing, SAS verification, mutual authentication, thread-safe anti-replay
 * sequence counters, heartbeat timeout detection, DHCP IP updates, and automatic reconnection.
 */
class DeskOxSocketClient(
    private val store: PairedHostStore,
    private val scope: CoroutineScope,
) {
    private val httpClient = OkHttpClient.Builder()
        .pingInterval(15, TimeUnit.SECONDS)
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    private val identity: LocalIdentity = DeskOxCrypto.loadOrCreateIdentity()
    private val sendLock = Any()

    private val _state = MutableStateFlow(ConnectionState.DISCONNECTED)
    val state: StateFlow<ConnectionState> = _state

    private val _sasCode = MutableStateFlow<String?>(null)
    val sasCode: StateFlow<String?> = _sasCode

    private val _lastError = MutableStateFlow<String?>(null)
    val lastError: StateFlow<String?> = _lastError

    private val _rttMs = MutableStateFlow<Long?>(null)
    val rttMs: StateFlow<Long?> = _rttMs

    private val _messages = MutableStateFlow<List<ChatMessage>>(emptyList())
    val messages: StateFlow<List<ChatMessage>> = _messages

    val localFingerprint: String get() = identity.fingerprint

    @Volatile
    private var webSocket: WebSocket? = null
    @Volatile
    private var sessionKey: ByteArray? = null
    @Volatile
    private var sendSeq = 0
    @Volatile
    private var recvSeq = 0
    @Volatile
    private var lastAliveAtMs = 0L
    @Volatile
    private var manualDisconnect = false
    private val connectionGeneration = AtomicLong(0L)
    private var reconnectAttempt = 0
    private var reconnectJob: Job? = null
    private var heartbeatJob: Job? = null

    fun normalizeHostWsUrl(rawInput: String, defaultPort: Int = DEFAULT_WS_PORT): String? {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty()) return null

        val candidate = when {
            trimmed.startsWith("ws://", ignoreCase = true) || trimmed.startsWith("wss://", ignoreCase = true) -> trimmed
            trimmed.startsWith("http://", ignoreCase = true) -> "ws://${trimmed.substring(7)}"
            trimmed.startsWith("https://", ignoreCase = true) -> "wss://${trimmed.substring(8)}"
            trimmed.contains("/") -> "ws://$trimmed"
            trimmed.contains(":") -> "ws://$trimmed/ws/device"
            else -> "ws://$trimmed:$defaultPort/ws/device"
        }

        val httpEquivalent = when {
            candidate.startsWith("ws://", ignoreCase = true) -> "http://${candidate.substring(5)}"
            candidate.startsWith("wss://", ignoreCase = true) -> "https://${candidate.substring(6)}"
            else -> return null
        }

        val parsed = httpEquivalent.toHttpUrlOrNull() ?: return null
        if (parsed.host.isBlank()) return null

        val scheme = if (candidate.startsWith("wss://", ignoreCase = true)) "wss" else "ws"
        val normalizedPath = if (parsed.encodedPath == "/" || parsed.encodedPath.isBlank()) "/ws/device" else parsed.encodedPath
        val hostPart = if (parsed.host.contains(":") && !parsed.host.startsWith("[")) "[${parsed.host}]" else parsed.host
        return "$scheme://$hostPart:${parsed.port}$normalizedPath"
    }

    fun startPairing(rawHostInput: String, pairingCode: String) {
        val wsUrl = normalizeHostWsUrl(rawHostInput)
        if (wsUrl == null) {
            _lastError.value = "Enter a valid host IP (e.g. 192.168.1.42) or ws:// URL."
            _state.value = ConnectionState.ERROR
            return
        }
        val cleanCode = pairingCode.filter { it.isDigit() }
        if (cleanCode.length != 6) {
            _lastError.value = "Enter the 6-digit pairing code displayed on Desk Ox."
            _state.value = ConnectionState.ERROR
            return
        }
        reconnectAttempt = 0
        connect(wsUrl = wsUrl, mode = "pair", expectedHost = null, pairingCode = cleanCode)
    }

    /**
     * Reconnects to the saved paired host. If [overrideHostInput] is provided, updates the
     * target WebSocket endpoint while still strictly pinning the saved host ECDSA public key.
     */
    fun reconnectIfPaired(overrideHostInput: String? = null, userInitiated: Boolean = false) {
        val host = store.getPairedHost() ?: return
        if (!userInitiated && (
                _state.value == ConnectionState.CONNECTED ||
                    _state.value == ConnectionState.CONNECTING ||
                    _state.value == ConnectionState.AWAITING_APPROVAL
                )
        ) {
            return
        }

        val targetUrl = if (!overrideHostInput.isNullOrBlank()) {
            normalizeHostWsUrl(overrideHostInput) ?: run {
                _lastError.value = "Enter a valid host IP or ws:// URL."
                _state.value = ConnectionState.ERROR
                return
            }
        } else {
            host.wsUrl
        }

        if (userInitiated) reconnectAttempt = 0
        connect(wsUrl = targetUrl, mode = "reconnect", expectedHost = host, pairingCode = null)
    }

    fun onNetworkLost() {
        if (_state.value == ConnectionState.DISCONNECTED) return
        DiagnosticLogger.warn("Wi-Fi network lost; closing active socket for reconnect")
        val old = webSocket
        webSocket = null
        sessionKey = null
        stopHeartbeatMonitor()
        _rttMs.value = null
        old?.cancel()
        scheduleReconnectIfNeeded()
    }

    fun disconnect(userInitiated: Boolean = true) {
        connectionGeneration.incrementAndGet()
        manualDisconnect = userInitiated
        reconnectJob?.cancel()
        reconnectJob = null
        stopHeartbeatMonitor()
        if (userInitiated) reconnectAttempt = 0

        val activeWs = webSocket
        if (userInitiated && _state.value == ConnectionState.CONNECTED) {
            sendEncrypted(JSONObject().put("kind", "disconnect").put("reason", "Disconnected by Android companion"))
        }

        // Detach before closing so asynchronous onClosed/onFailure callbacks ignore the stale socket
        webSocket = null
        sessionKey = null
        activeWs?.close(1000, "Client closing")
        _rttMs.value = null
        if (userInitiated) {
            _state.value = ConnectionState.DISCONNECTED
        }
    }

    fun unpair() {
        disconnect(userInitiated = true)
        store.clearPairedHost()
        reconnectAttempt = 0
        _sasCode.value = null
        _rttMs.value = null
        _lastError.value = null
        _messages.value = emptyList()
        DiagnosticLogger.warn("Unpaired saved Desk Ox host")
    }

    fun sendChat(text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty() || _state.value != ConnectionState.CONNECTED) return
        val id = UUID.randomUUID().toString()
        val ok = sendEncrypted(
            JSONObject()
                .put("kind", "chat")
                .put("id", id)
                .put("text", trimmed)
                .put("sentAt", java.time.Instant.now().toString()),
        )
        if (ok) {
            _messages.value = (_messages.value + ChatMessage(id, false, trimmed, System.currentTimeMillis())).takeLast(100)
        }
    }

    fun sendPing() {
        if (_state.value != ConnectionState.CONNECTED) return
        sendEncrypted(
            JSONObject()
                .put("kind", "ping")
                .put("id", UUID.randomUUID().toString())
                .put("sentAt", System.currentTimeMillis()),
        )
    }

    private fun startHeartbeatMonitor(activeWs: WebSocket) {
        stopHeartbeatMonitor()
        lastAliveAtMs = System.currentTimeMillis()
        heartbeatJob = scope.launch(Dispatchers.IO) {
            while (isActive && webSocket === activeWs && _state.value == ConnectionState.CONNECTED) {
                delay(HEARTBEAT_INTERVAL_MS)
                if (webSocket !== activeWs || _state.value != ConnectionState.CONNECTED) break

                val silentMs = System.currentTimeMillis() - lastAliveAtMs
                if (silentMs > HEARTBEAT_TIMEOUT_MS) {
                    DiagnosticLogger.warn("Host heartbeat timed out after ${silentMs / 1000}s; reconnecting")
                    _lastError.value = "Host stopped responding — reconnecting…"
                    activeWs.cancel()
                    break
                }
                sendPing()
            }
        }
    }

    private fun stopHeartbeatMonitor() {
        heartbeatJob?.cancel()
        heartbeatJob = null
    }

    private fun connect(
        wsUrl: String,
        mode: String,
        expectedHost: PairedHost?,
        pairingCode: String?,
    ) {
        disconnect(userInitiated = false)
        manualDisconnect = false
        _lastError.value = null
        _sasCode.value = null
        _state.value = if (mode == "reconnect" && reconnectAttempt > 0) {
            ConnectionState.RECONNECTING
        } else {
            ConnectionState.CONNECTING
        }

        val ephemeral = DeskOxCrypto.generateEphemeralEcdh()
        val clientNonce = DeskOxCrypto.generateNonceBase64(32)
        synchronized(sendLock) {
            sendSeq = 0
            recvSeq = 0
        }
        var candidateHost: PairedHost? = expectedHost
        var terminalError = false

        val request = try {
            Request.Builder().url(wsUrl).build()
        } catch (e: Exception) {
            _lastError.value = "Invalid host WebSocket URL"
            _state.value = ConnectionState.ERROR
            DiagnosticLogger.error("Invalid WebSocket URL: ${e.message}")
            return
        }

        DiagnosticLogger.info("Connecting to $wsUrl ($mode)")
        val attemptId = connectionGeneration.incrementAndGet()
        val newSocket = httpClient.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(ws: WebSocket, response: Response) {
                    if (connectionGeneration.get() != attemptId) return
                    val hello = JSONObject()
                        .put("type", "hello")
                        .put("protocol", "deskox/1")
                        .put("mode", mode)
                        .put("deviceId", identity.deviceId)
                        .put("deviceName", store.deviceName)
                        .put("platform", "android")
                        .put("model", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                        .put("appVersion", "0.1.0")
                        .put("identityPubKey", identity.publicKeySpkiBase64)
                        .put("ephemeralPubKey", ephemeral.publicKeySpkiBase64)
                        .put("nonce", clientNonce)
                    if (mode == "pair" && pairingCode != null) {
                        hello.put("pairingCode", pairingCode)
                    }
                    ws.send(hello.toString())
                }

                override fun onMessage(ws: WebSocket, text: String) {
                    if (connectionGeneration.get() != attemptId) return
                    try {
                        val frame = JSONObject(text)
                        when (frame.optString("type")) {
                            "error" -> {
                                val code = frame.optString("code")
                                val msg = frame.optString("message", "Host error")
                                _lastError.value = msg
                                _state.value = ConnectionState.ERROR
                                DiagnosticLogger.error("Host rejected connection ($code): $msg")
                                if (code in TERMINAL_ERROR_CODES) {
                                    terminalError = true
                                    manualDisconnect = true
                                }
                            }

                            "server_hello" -> {
                                val serverPub = frame.getString("identityPubKey")
                                val serverEph = frame.getString("ephemeralPubKey")
                                val serverNonce = frame.getString("nonce")
                                val serverSig = frame.getString("signature")
                                val hostId = frame.getString("hostId")
                                val hostName = frame.getString("hostName")

                                if (mode == "reconnect" && expectedHost != null && serverPub != expectedHost.identityPubKey) {
                                    terminalError = true
                                    manualDisconnect = true
                                    _lastError.value = "Host identity key mismatch — refusing connection."
                                    _state.value = ConnectionState.ERROR
                                    DiagnosticLogger.error("Host key mismatch detected; aborted reconnect")
                                    ws.close(4001, "Host key mismatch")
                                    return
                                }

                                val serverTranscript = DeskOxCrypto.buildServerTranscript(
                                    clientNonce = clientNonce,
                                    serverNonce = serverNonce,
                                    clientEphemeralPub = ephemeral.publicKeySpkiBase64,
                                    serverEphemeralPub = serverEph,
                                    clientIdentityPub = identity.publicKeySpkiBase64,
                                )
                                if (!DeskOxCrypto.verifyTranscriptP1363(serverPub, serverTranscript, serverSig)) {
                                    terminalError = true
                                    manualDisconnect = true
                                    _lastError.value = "Host signature verification failed."
                                    _state.value = ConnectionState.ERROR
                                    ws.close(4001, "Invalid host signature")
                                    return
                                }

                                val computedSas = DeskOxCrypto.computeSasCode(
                                    serverIdentityPub = serverPub,
                                    clientIdentityPub = identity.publicKeySpkiBase64,
                                    serverNonce = serverNonce,
                                    clientNonce = clientNonce,
                                )
                                _sasCode.value = computedSas

                                sessionKey = DeskOxCrypto.deriveSessionKey(
                                    localEphemeralPrivateKey = ephemeral.privateKey,
                                    peerEphemeralSpkiBase64 = serverEph,
                                    clientNonceBase64 = clientNonce,
                                    serverNonceBase64 = serverNonce,
                                )

                                val (_, fp) = DeskOxCrypto.computeIdentityFingerprint(serverPub)
                                candidateHost = PairedHost(hostId, hostName, wsUrl, serverPub, fp)

                                val clientTranscript = DeskOxCrypto.buildClientTranscript(
                                    serverNonce = serverNonce,
                                    clientNonce = clientNonce,
                                    serverEphemeralPub = serverEph,
                                    clientEphemeralPub = ephemeral.publicKeySpkiBase64,
                                    serverIdentityPub = serverPub,
                                )
                                val clientSig = DeskOxCrypto.signTranscriptP1363(identity.privateKey, clientTranscript)
                                ws.send(JSONObject().put("type", "client_auth").put("signature", clientSig).toString())
                            }

                            "pair_pending" -> {
                                _sasCode.value = frame.optString("sasCode")
                                _state.value = ConnectionState.AWAITING_APPROVAL
                                DiagnosticLogger.info("Awaiting pairing approval on Windows host")
                            }

                            "enc" -> {
                                val key = sessionKey ?: return
                                val seq = frame.optInt("seq", -1)
                                if (seq <= recvSeq) {
                                    DiagnosticLogger.warn("Ignored out-of-order/replayed frame seq=$seq (last=$recvSeq)")
                                    return
                                }
                                val payload = DeskOxCrypto.decryptEnvelope(key, "s2c", frame)
                                recvSeq = seq
                                lastAliveAtMs = System.currentTimeMillis()
                                handleAppPayload(ws, payload, candidateHost)
                            }
                        }
                    } catch (e: Exception) {
                        terminalError = true
                        _lastError.value = e.message ?: "Protocol error"
                        _state.value = ConnectionState.ERROR
                        DiagnosticLogger.error("WebSocket frame error: ${e.message}")
                        ws.close(4002, "Frame error")
                    }
                }

                override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                    if (connectionGeneration.get() != attemptId) return
                    webSocket = null
                    sessionKey = null
                    stopHeartbeatMonitor()
                    _rttMs.value = null
                    val reason = t.message ?: "Network error"
                    _lastError.value = reason
                    DiagnosticLogger.warn("Connection lost: $reason")
                    if (terminalError) {
                        _state.value = ConnectionState.ERROR
                    } else {
                        scheduleReconnectIfNeeded()
                    }
                }

                override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                    if (connectionGeneration.get() != attemptId) return
                    webSocket = null
                    sessionKey = null
                    stopHeartbeatMonitor()
                    _rttMs.value = null
                    DiagnosticLogger.info("Socket closed (code $code${if (reason.isNotBlank()) ": $reason" else ""})")
                    if (terminalError) {
                        _state.value = ConnectionState.ERROR
                    } else {
                        scheduleReconnectIfNeeded()
                    }
                }
            },
        )
        if (connectionGeneration.get() == attemptId) {
            webSocket = newSocket
        } else {
            newSocket.close(1000, "Superseded")
        }
    }

    private fun handleAppPayload(activeWs: WebSocket, payload: JSONObject, candidateHost: PairedHost?) {
        when (payload.optString("kind")) {
            "auth_ok" -> {
                reconnectAttempt = 0
                if (candidateHost != null) {
                    store.savePairedHost(candidateHost)
                }
                _state.value = ConnectionState.CONNECTED
                _lastError.value = null
                startHeartbeatMonitor(activeWs)
                DiagnosticLogger.info("Encrypted session established with ${payload.optString("hostName")}")
            }

            "pair_rejected" -> {
                manualDisconnect = true
                _lastError.value = payload.optString("reason", "Rejected by host")
                _state.value = ConnectionState.DISCONNECTED
                DiagnosticLogger.warn("Pairing rejected by host")
            }

            "ping" -> {
                sendEncrypted(
                    JSONObject()
                        .put("kind", "pong")
                        .put("id", payload.getString("id"))
                        .put("echoSentAt", payload.getLong("sentAt"))
                        .put("respondedAt", System.currentTimeMillis()),
                )
            }

            "pong" -> {
                _rttMs.value = (System.currentTimeMillis() - payload.getLong("echoSentAt")).coerceAtLeast(0L)
            }

            "chat" -> {
                val id = payload.getString("id")
                val text = payload.getString("text")
                _messages.value = (_messages.value + ChatMessage(id, true, text, System.currentTimeMillis())).takeLast(100)
                sendEncrypted(
                    JSONObject()
                        .put("kind", "chat_ack")
                        .put("id", id)
                        .put("receivedAt", java.time.Instant.now().toString()),
                )
            }

            "disconnect" -> {
                manualDisconnect = true
                stopHeartbeatMonitor()
                _state.value = ConnectionState.DISCONNECTED
                DiagnosticLogger.info("Host closed session: ${payload.optString("reason")}")
            }
        }
    }

    private fun sendEncrypted(payload: JSONObject): Boolean {
        synchronized(sendLock) {
            val ws = webSocket ?: return false
            val key = sessionKey ?: return false
            return try {
                sendSeq += 1
                val env = DeskOxCrypto.encryptEnvelope(key, "c2s", sendSeq, payload)
                ws.send(env.toString())
            } catch (e: Exception) {
                DiagnosticLogger.error("Failed to send encrypted frame: ${e.message}")
                false
            }
        }
    }

    private fun scheduleReconnectIfNeeded() {
        if (manualDisconnect || !store.autoReconnect || store.getPairedHost() == null) {
            if (_state.value != ConnectionState.ERROR) {
                _state.value = ConnectionState.DISCONNECTED
            }
            return
        }
        if (reconnectJob?.isActive == true) return
        val delayMs = min(1500.0 * 1.6.pow(reconnectAttempt), 15_000.0).toLong()
        reconnectAttempt += 1
        _state.value = ConnectionState.RECONNECTING
        DiagnosticLogger.info("Scheduling reconnect attempt #$reconnectAttempt in ${delayMs}ms")
        reconnectJob = scope.launch(Dispatchers.IO) {
            delay(delayMs)
            reconnectIfPaired()
        }
    }

    companion object {
        const val DEFAULT_WS_PORT = 44700
        private const val HEARTBEAT_INTERVAL_MS = 10_000L
        private const val HEARTBEAT_TIMEOUT_MS = 35_000L
        private val TERMINAL_ERROR_CODES = setOf(
            "UNPAIRED_DEVICE",
            "INVALID_PAIRING_CODE",
            "PAIRING_CLOSED",
            "AUTH_SIGNATURE_INVALID",
            "PROTOCOL_MISMATCH",
        )
    }
}
