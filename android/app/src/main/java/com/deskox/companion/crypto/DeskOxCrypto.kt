package com.deskox.companion.crypto

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

data class LocalIdentity(
    val deviceId: String,
    val fingerprint: String,
    val publicKeySpkiBase64: String,
    val privateKey: PrivateKey,
)

data class EphemeralKeyPair(
    val privateKey: PrivateKey,
    val publicKeySpkiBase64: String,
)

data class EncryptedEnvelope(
    val seq: Int,
    val ivBase64: String,
    val ctBase64: String,
)

/**
 * Android Keystore & JCA implementation of Desk Ox Wire Protocol v1 (deskox/1).
 * Byte-for-byte compatible with /service/src/crypto.ts (Node.js) and /src/lib/webCrypto.ts.
 */
object DeskOxCrypto {
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val IDENTITY_ALIAS = "deskox_device_identity_p256"
    private val rng = SecureRandom()

    fun loadOrCreateIdentity(): LocalIdentity {
        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val entry = ks.getEntry(IDENTITY_ALIAS, null) as? KeyStore.PrivateKeyEntry

        val privateKey: PrivateKey
        val publicKey: PublicKey

        if (entry != null) {
            privateKey = entry.privateKey
            publicKey = entry.certificate.publicKey
        } else {
            val kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER)
            val spec = KeyGenParameterSpec.Builder(
                IDENTITY_ALIAS,
                KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY,
            )
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(false)
                .build()
            kpg.initialize(spec)
            val kp = kpg.generateKeyPair()
            privateKey = kp.private
            publicKey = kp.public
        }

        val spkiBase64 = Base64.encodeToString(publicKey.encoded, Base64.NO_WRAP)
        val (deviceId, fingerprint) = computeIdentityFingerprint(spkiBase64)
        return LocalIdentity(
            deviceId = deviceId,
            fingerprint = fingerprint,
            publicKeySpkiBase64 = spkiBase64,
            privateKey = privateKey,
        )
    }

    fun computeIdentityFingerprint(spkiBase64: String): Pair<String, String> {
        val spkiBytes = Base64.decode(spkiBase64, Base64.NO_WRAP)
        val digest = MessageDigest.getInstance("SHA-256").digest(spkiBytes)
        val hex = digest.joinToString("") { "%02X".format(it) }
        val deviceId = hex.substring(0, 16).lowercase()
        val fingerprint = "${hex.substring(0, 4)}-${hex.substring(4, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}"
        return deviceId to fingerprint
    }

    fun generateEphemeralEcdh(): EphemeralKeyPair {
        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"), rng)
        val kp: KeyPair = kpg.generateKeyPair()
        val spkiBase64 = Base64.encodeToString(kp.public.encoded, Base64.NO_WRAP)
        return EphemeralKeyPair(kp.private, spkiBase64)
    }

    fun generateNonceBase64(bytes: Int = 32): String {
        val buf = ByteArray(bytes)
        rng.nextBytes(buf)
        return Base64.encodeToString(buf, Base64.NO_WRAP)
    }

    fun buildServerTranscript(
        clientNonce: String,
        serverNonce: String,
        clientEphemeralPub: String,
        serverEphemeralPub: String,
        clientIdentityPub: String,
    ): ByteArray = listOf(
        "deskox-v1-server",
        clientNonce,
        serverNonce,
        clientEphemeralPub,
        serverEphemeralPub,
        clientIdentityPub,
    ).joinToString("|").toByteArray(StandardCharsets.UTF_8)

    fun buildClientTranscript(
        serverNonce: String,
        clientNonce: String,
        serverEphemeralPub: String,
        clientEphemeralPub: String,
        serverIdentityPub: String,
    ): ByteArray = listOf(
        "deskox-v1-client",
        serverNonce,
        clientNonce,
        serverEphemeralPub,
        clientEphemeralPub,
        serverIdentityPub,
    ).joinToString("|").toByteArray(StandardCharsets.UTF_8)

    fun signTranscriptP1363(privateKey: PrivateKey, transcript: ByteArray): String {
        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initSign(privateKey)
        sig.update(transcript)
        val derSig = sig.sign()
        val p1363 = derToP1363(derSig, 32)
        return Base64.encodeToString(p1363, Base64.NO_WRAP)
    }

    fun verifyTranscriptP1363(
        publicKeySpkiBase64: String,
        transcript: ByteArray,
        p1363Base64: String,
    ): Boolean {
        return try {
            val pubBytes = Base64.decode(publicKeySpkiBase64, Base64.NO_WRAP)
            val pubKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(pubBytes))
            val p1363 = Base64.decode(p1363Base64, Base64.NO_WRAP)
            if (p1363.size != 64) return false
            val derSig = p1363ToDer(p1363)
            val verifier = Signature.getInstance("SHA256withECDSA")
            verifier.initVerify(pubKey)
            verifier.update(transcript)
            verifier.verify(derSig)
        } catch (_: Exception) {
            false
        }
    }

    fun deriveSessionKey(
        localEphemeralPrivateKey: PrivateKey,
        peerEphemeralSpkiBase64: String,
        clientNonceBase64: String,
        serverNonceBase64: String,
    ): ByteArray {
        val peerBytes = Base64.decode(peerEphemeralSpkiBase64, Base64.NO_WRAP)
        val peerKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(peerBytes))
        val ka = KeyAgreement.getInstance("ECDH")
        ka.init(localEphemeralPrivateKey)
        ka.doPhase(peerKey, true)
        val sharedSecret = ka.generateSecret()

        val md = MessageDigest.getInstance("SHA-256")
        md.update(Base64.decode(clientNonceBase64, Base64.NO_WRAP))
        md.update(Base64.decode(serverNonceBase64, Base64.NO_WRAP))
        val salt = md.digest()

        return hkdfSha256(
            ikm = sharedSecret,
            salt = salt,
            info = "deskox-v1-session-key".toByteArray(StandardCharsets.UTF_8),
            length = 32,
        )
    }

    fun computeSasCode(
        serverIdentityPub: String,
        clientIdentityPub: String,
        serverNonce: String,
        clientNonce: String,
    ): String {
        val material = listOf(
            "deskox-v1-sas",
            serverIdentityPub,
            clientIdentityPub,
            serverNonce,
            clientNonce,
        ).joinToString("|").toByteArray(StandardCharsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(material)
        val unsigned = ByteBuffer.wrap(digest, 0, 4).int.toLong() and 0xFFFFFFFFL
        val code = (unsigned % 1_000_000L).toString().padStart(6, '0')
        return "${code.substring(0, 3)} ${code.substring(3, 6)}"
    }

    fun encryptEnvelope(
        sessionKey: ByteArray,
        direction: String,
        seq: Int,
        payload: JSONObject,
    ): JSONObject {
        val iv = ByteArray(12).also { rng.nextBytes(it) }
        val aad = "deskox/1|$direction|$seq".toByteArray(StandardCharsets.UTF_8)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(sessionKey, "AES"), GCMParameterSpec(128, iv))
        cipher.updateAAD(aad)
        val ctWithTag = cipher.doFinal(payload.toString().toByteArray(StandardCharsets.UTF_8))
        return JSONObject()
            .put("type", "enc")
            .put("seq", seq)
            .put("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
            .put("ct", Base64.encodeToString(ctWithTag, Base64.NO_WRAP))
    }

    fun decryptEnvelope(
        sessionKey: ByteArray,
        direction: String,
        envelope: JSONObject,
    ): JSONObject {
        val seq = envelope.getInt("seq")
        val iv = Base64.decode(envelope.getString("iv"), Base64.NO_WRAP)
        require(iv.size == 12) { "Invalid GCM IV length: ${iv.size}" }
        val ctWithTag = Base64.decode(envelope.getString("ct"), Base64.NO_WRAP)
        require(ctWithTag.size >= 16) { "Invalid GCM ciphertext length: ${ctWithTag.size}" }
        val aad = "deskox/1|$direction|$seq".toByteArray(StandardCharsets.UTF_8)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(sessionKey, "AES"), GCMParameterSpec(128, iv))
        cipher.updateAAD(aad)
        val plaintext = cipher.doFinal(ctWithTag)
        return JSONObject(String(plaintext, StandardCharsets.UTF_8))
    }

    private fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(salt, "HmacSHA256"))
        val prk = mac.doFinal(ikm)

        mac.init(SecretKeySpec(prk, "HmacSHA256"))
        val out = ByteArray(length)
        var t = ByteArray(0)
        var offset = 0
        var counter: Byte = 1
        while (offset < length) {
            mac.reset()
            mac.update(t)
            mac.update(info)
            mac.update(counter)
            t = mac.doFinal()
            val copyLen = minOf(t.size, length - offset)
            System.arraycopy(t, 0, out, offset, copyLen)
            offset += copyLen
            counter++
        }
        return out
    }

    private fun derToP1363(der: ByteArray, componentLen: Int): ByteArray {
        require(der.isNotEmpty() && der[0] == 0x30.toByte()) { "Invalid DER sequence" }
        var idx = 2
        if ((der[1].toInt() and 0x80) != 0) idx = 2 + (der[1].toInt() and 0x7F)
        require(der[idx++] == 0x02.toByte()) { "Invalid DER r marker" }
        val rLen = der[idx++].toInt() and 0xFF
        val rBytes = der.copyOfRange(idx, idx + rLen)
        idx += rLen
        require(der[idx++] == 0x02.toByte()) { "Invalid DER s marker" }
        val sLen = der[idx++].toInt() and 0xFF
        val sBytes = der.copyOfRange(idx, idx + sLen)

        val out = ByteArray(componentLen * 2)
        copyFixedInt(rBytes, out, 0, componentLen)
        copyFixedInt(sBytes, out, componentLen, componentLen)
        return out
    }

    private fun copyFixedInt(src: ByteArray, dst: ByteArray, dstOffset: Int, len: Int) {
        var sOff = 0
        var sLen = src.size
        while (sLen > len && sOff < src.size && src[sOff] == 0.toByte()) {
            sOff++
            sLen--
        }
        require(sLen <= len) { "DER integer exceeds expected length $len" }
        val dOff = dstOffset + (len - sLen)
        System.arraycopy(src, sOff, dst, dOff, sLen)
    }

    private fun p1363ToDer(p1363: ByteArray): ByteArray {
        val r = encodeDerInt(p1363.copyOfRange(0, 32))
        val s = encodeDerInt(p1363.copyOfRange(32, 64))
        val seqLen = r.size + s.size
        return byteArrayOf(0x30, seqLen.toByte()) + r + s
    }

    private fun encodeDerInt(raw: ByteArray): ByteArray {
        var start = 0
        while (start < raw.size - 1 && raw[start] == 0.toByte()) start++
        val trimmed = raw.copyOfRange(start, raw.size)
        val padded = if ((trimmed[0].toInt() and 0x80) != 0) byteArrayOf(0x00) + trimmed else trimmed
        return byteArrayOf(0x02, padded.size.toByte()) + padded
    }
}
