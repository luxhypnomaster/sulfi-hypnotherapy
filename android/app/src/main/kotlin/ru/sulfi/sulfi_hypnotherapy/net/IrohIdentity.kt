package ru.sulfi.sulfi_hypnotherapy.net

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import computer.iroh.EndpointAddr
import computer.iroh.EndpointId
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Public configuration is supplied solely by the signed APK, never discovery or IPC. */
internal data class IrohGateway(val id: String, val generation: Long, val validUntil: Long) {
    companion object {
        const val HOST = "protocol22-staging-protokol22.onreza.app"
        const val ORIGIN = "https://$HOST"
        fun parse(json: JSONObject, now: Long): IrohGateway {
            require(json.getInt("version") == 1)
            require(json.getString("environment") == "staging")
            require(json.getString("origin") == ORIGIN)
            require(json.getString("alpn") == IrohByteStream.ALPN)
            require(json.getString("revocationPolicy") == "SIGNED_APK_REPLACEMENT")
            require(json.getJSONObject("discovery").getString("mode") == "IROH_N0_DEFAULT")
            val id = json.getString("endpointId")
            require(id.matches(Regex("[0-9a-f]{64}")))
            val generation = json.getLong("generation")
            val expiry = json.getLong("validUntil")
            require(generation > 0 && expiry > now)
            return IrohGateway(id, generation, expiry)
        }
    }
    fun validateReplacement(oldGeneration: Long, oldId: String) {
        require(generation >= oldGeneration)
        require(generation != oldGeneration || id == oldId)
    }
    fun address() = EndpointAddr(EndpointId.fromString(id), null, emptyList())
}

internal object IrohIdentity {
    private const val ALIAS = "sulfi.net.iroh.seed.v1"
    private fun keys() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    @Synchronized fun config(context: Context): IrohGateway {
        val json = context.assets.open("net_gateway.json").bufferedReader().use { JSONObject(it.readText()) }
        val value = IrohGateway.parse(json, System.currentTimeMillis())
        val pin = AtomicFile(File(context.noBackupFilesDir, "iroh.gateway.pin"))
        if (pin.baseFile.exists() || File(pin.baseFile.path + ".bak").exists()) {
            val old = JSONObject(String(pin.readFully(), Charsets.UTF_8))
            value.validateReplacement(old.getLong("generation"), old.getString("endpointId"))
        }
        // Validate the actual FFI identifier before advancing the high-water mark.
        EndpointId.fromString(value.id).destroy()
        val out = pin.startWrite()
        try {
            out.write(JSONObject().put("generation", value.generation).put("endpointId", value.id).toString().toByteArray())
            pin.finishWrite(out)
        } catch (e: Exception) { pin.failWrite(out); throw e }
        return value
    }

    @Synchronized fun seed(context: Context): ByteArray {
        val file = AtomicFile(File(context.noBackupFilesDir, "iroh.seed.v1"))
        val store = keys()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val key = store.getKey(ALIAS, null) as? SecretKey
        if (file.baseFile.exists() || File(file.baseFile.path + ".bak").exists()) {
            checkNotNull(key) { "NET_IROH_KEY_UNAVAILABLE" }
            val encrypted = file.readFully()
            require(encrypted.size == 60)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, encrypted.copyOfRange(0, 12)))
            return cipher.doFinal(encrypted.copyOfRange(12, encrypted.size)).also { require(it.size == 32) }
        }
        // Existing wrapping key without seed is ambiguous: do not replace identity.
        check(key == null) { "NET_IROH_KEY_UNAVAILABLE" }
        val created = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
        val seed = ByteArray(32).also { SecureRandom().nextBytes(it) }
        cipher.init(Cipher.ENCRYPT_MODE, created)
        require(cipher.iv.size == 12)
        val out = file.startWrite()
        try {
            out.write(cipher.iv + cipher.doFinal(seed))
            file.finishWrite(out)
        } catch (e: Exception) { file.failWrite(out); seed.fill(0); throw e }
        return seed
    }
}
