package com.deskox.companion.data

import android.content.Context
import android.os.Build
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

data class PairedHost(
    val hostId: String,
    val hostName: String,
    val wsUrl: String,
    val identityPubKey: String,
    val fingerprint: String,
)

class PairedHostStore(context: Context) {
    private val masterKey = MasterKey.Builder(context)
        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        .build()

    private val prefs = EncryptedSharedPreferences.create(
        context,
        "deskox_secure_prefs",
        masterKey,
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
}
