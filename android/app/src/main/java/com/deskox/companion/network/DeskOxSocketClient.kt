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
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit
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
 * Handles encrypted pairing, SAS verification, mutual authentication, auto-reconnect, and RTT pings.
 */
class DeskOxSocketClient(
    private val store: PairedHostStore,
    private val scope: CoroutineScope,
) {
    private val httpClient = OkHttpClient.Builder()
        .pingInterval(15, TimeUnit.SECONDS)
        .connectTimeout(8, TimeUnit.SECONDS)
        .build()

    private val identity: LocalIdentity = DeskOxCrypto.loadOrCreateIdentity()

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

    private var webSocket: WebSocket? = null
    private var sessionKey: ByteArray? = null
    private var sendSeq = 0
    private var recvSeq = 0
    private var manualDisconnect = false
    private var reconnectAttempt = 0
    private var reconnectJob: Job? = null

    fun startPairing(wsUrl: String, pairingCode: String) {
        val cleanCode = pairingCode.filter { it.isDigit() }
        if (cleanCode.length != 6) {
            _lastError.value = "Enter the 6-digit pairing code displayed on Desk Ox."
            return
        }
        connect(wsUrl = wsUrl, mode = "pair", expectedHost = null, pairingCode = cleanCode)
    }

    fun reconnectIfPaired() {
        val host = store.getPairedHost() ?: return
        if (_state.value == ConnectionState.CONNECTED || _state.value == ConnectionState.CONNECTING) return
        connect(wsUrl = host.wsUrl, mode = "reconnect", expectedHost = host, pairingCode = null)
    }

    fun disconnect(userInitiated: Boolean = true) {
        manualDisconnect = userInitiated
        reconnectJob?.cancel()
        reconnectJob = null
        if (userInitiated && _state.value == ConnectionState.CONNECTED) {
            sendEncrypted(JSONObject().put("kind", "disconnect").put("reason", "Disconnected by Android companion"))
        }
        webSocket?.close(1000, "Client closing")
        webSocket = null
        sessionKey = null
        _state.value = ConnectionState.DISCONNECTED
    }

    fun unpair() {
        disconnect(userInitiated = true)
        store.clearPairedHost()
        _sasCode.value = null
        _rttMs.value = null
        _messages.value = emptyList()
        DiagnosticLogger.warn("Unpaired saved Desk Ox host")
    }

    fun sendChat(text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty() || _state.value != ConnectionState.CONNECTED) return
        val id = UUID.randomUUID().toString()
        sendEncrypted(
            JSONObject()
                .put("kind", "chat")
                .put("id", id)
                .put("text", trimmed)
                .put("sentAt", java.time.Instant.now().toString()),
        )
        _messages.value = (_messages.value + ChatMessage(id, false, trimmed, System.currentTimeMillis())).takeLast(100)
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
        sendSeq = 0
        recvSeq = 0
        var candidateHost: PairedHost? = expectedHost

        val request = try {
            Request.Builder().url(wsUrl).build()
        } catch (e: Exception) {
            _lastError.value = "Invalid host WebSocket URL"
            _state.value = ConnectionState.ERROR
            DiagnosticLogger.error("Invalid WebSocket URL: ${e.message}")
            return
        }

        DiagnosticLogger.info("Connecting to $wsUrl ($mode)")
        webSocket = httpClient.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(ws: WebSocket, response: Response) {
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
                    try {
                        val frame = JSONObject(text)
                        when (frame.optString("type")) {
                            "error" -> {
                                val code = frame.optString("code")
                                val msg = frame.optString("message", "Host error")
                                _lastError.value = msg
                                _state.value = ConnectionState.ERROR
                                DiagnosticLogger.error("Host rejected connection ($code): $msg")
                                if (code == "UNPAIRED_DEVICE" || code == "INVALID_PAIRING_CODE") {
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
                                val seq = frame.getInt("seq")
                                if (seq <= recvSeq) return
                                val payload = DeskOxCrypto.decryptEnvelope(key, "s2c", frame)
                                recvSeq = seq
                                handleAppPayload(payload, candidateHost)
                            }
                        }
                    } catch (e: Exception) {
                        _lastError.value = e.message ?: "Protocol error"
                        _state.value = ConnectionState.ERROR
                        DiagnosticLogger.error("WebSocket frame error: ${e.message}")
                    }
                }

                override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                    sessionKey = null
                    webSocket = null
                    DiagnosticLogger.warn("Connection lost: ${t.message ?: "Network error"}")
                    scheduleReconnectIfNeeded()
                }

                override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                    sessionKey = null
                    webSocket = null
                    DiagnosticLogger.info("Socket closed (code $code)")
                    scheduleReconnectIfNeeded()
                }
            },
        )
    }

    private fun handleAppPayload(payload: JSONObject, candidateHost: PairedHost?) {
        when (payload.optString("kind")) {
            "auth_ok" -> {
                reconnectAttempt = 0
                if (candidateHost != null) store.savePairedHost(candidateHost)
                _state.value = ConnectionState.CONNECTED
                _lastError.value = null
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
                _state.value = ConnectionState.DISCONNECTED
                DiagnosticLogger.info("Host closed session: ${payload.optString("reason")}")
            }
        }
    }

    private fun sendEncrypted(payload: JSONObject) {
        val ws = webSocket ?: return
        val key = sessionKey ?: return
        sendSeq += 1
        val env = DeskOxCrypto.encryptEnvelope(key, "c2s", sendSeq, payload)
        ws.send(env.toString())
    }

    private fun scheduleReconnectIfNeeded() {
        if (manualDisconnect || !store.autoReconnect || store.getPairedHost() == null) {
            _state.value = ConnectionState.DISCONNECTED
            return
        }
        if (reconnectJob?.isActive == true) return
        val delayMs = min(1500.0 * 1.6.pow(reconnectAttempt), 15_000.0).toLong()
        reconnectAttempt += 1
        _state.value = ConnectionState.RECONNECTING
        reconnectJob = scope.launch(Dispatchers.IO) {
            delay(delayMs)
            reconnectIfPaired()
        }
    }
}
