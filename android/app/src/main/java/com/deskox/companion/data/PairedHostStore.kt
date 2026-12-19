package com.deskox.companion.data

import android.content.Context
import android.os.Build
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.security.GeneralSecurityException

data class PairedHost(
    val hostId: String,
    val hostName: String,
    val wsUrl: String,
    val identityPubKey: String,
    val fingerprint: String,
)

class PairedHostStore(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = createEncryptedPrefs()

    private fun createEncryptedPrefs() = try {
        buildEncryptedPrefs()
    } catch (e: GeneralSecurityException) {
        // Keystore key invalidated (e.g. backup restore or device security reset).
        // Never fall back to plaintext SharedPreferences — reset encrypted store so user can re-pair safely.
        DiagnosticLogger.error("Encrypted store key invalidated (${e.javaClass.simpleName}); resetting paired host store")
        appContext.deleteSharedPreferences(PREFS_NAME)
        buildEncryptedPrefs()
    }

    private fun buildEncryptedPrefs() = EncryptedSharedPreferences.create(
        appContext,
        PREFS_NAME,
        MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )

    fun savePairedHost(host: PairedHost) {
        prefs.edit()
            .putString("host_id", host.hostId)
            .putString("host_name", host.hostName)
            .putString("ws_url", host.wsUrl)
            .putString("identity_pub", host.identityPubKey)
            .putString("fingerprint", host.fingerprint)
            .apply()
    }

    /**
     * Updates the WebSocket endpoint URL (e.g. after Windows laptop DHCP IP changes)
     * while preserving the pinned host ECDSA identity public key and fingerprint.
     */
    fun updateHostWsUrl(wsUrl: String): Boolean {
        val current = getPairedHost() ?: return false
        savePairedHost(current.copy(wsUrl = wsUrl))
        return true
    }

    fun getPairedHost(): PairedHost? {
        val hostId = prefs.getString("host_id", null) ?: return null
        val hostName = prefs.getString("host_name", null) ?: return null
        val wsUrl = prefs.getString("ws_url", null) ?: return null
        val pub = prefs.getString("identity_pub", null) ?: return null
        val fp = prefs.getString("fingerprint", null) ?: return null
        return PairedHost(hostId, hostName, wsUrl, pub, fp)
    }

    fun clearPairedHost() {
        prefs.edit()
            .remove("host_id")
            .remove("host_name")
            .remove("ws_url")
            .remove("identity_pub")
            .remove("fingerprint")
            .apply()
    }

    var autoReconnect: Boolean
        get() = prefs.getBoolean("auto_reconnect", true)
        set(value) = prefs.edit().putBoolean("auto_reconnect", value).apply()

    var preferWifi: Boolean
        get() = prefs.getBoolean("prefer_wifi", true)
        set(value) = prefs.edit().putBoolean("prefer_wifi", value).apply()

    var deviceName: String
        get() = prefs.getString("device_name", null) ?: "${Build.MANUFACTURER} ${Build.MODEL}".trim()
        set(value) = prefs.edit().putString("device_name", value.take(36)).apply()

    companion object {
        private const val PREFS_NAME = "deskox_secure_prefs"
    }
}
