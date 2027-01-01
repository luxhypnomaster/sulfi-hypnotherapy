package ru.sulfi.sulfi_hypnotherapy.net

import java.net.URL

internal object NetOrigin {
    const val HOST = "protocol22-staging-protokol22.onreza.app"
    const val ORIGIN = "https://$HOST"
    fun matches(uri: URL) = uri.protocol == "https" && uri.host == HOST && (uri.port == -1 || uri.port == 443)
}

// A registered module supplies the existing HTTP clients a direct route (null)
// or authenticated loopback CONNECT. The clients retain TLS, IAM and request ownership.
internal interface TransportModule {
    val id: String
    suspend fun open(origin: URL): LocalProxy?
    fun policyChanged() {}
    fun diagnostics(): Map<String, Any?> = emptyMap()
}

internal class LocalProxy(val port: Int, val password: String)
internal class TransportSelection(val id: String, val proxy: LocalProxy?, val revision: Long)

internal object HttpsTransport : TransportModule {
    override val id = "HTTPS"
    override suspend fun open(origin: URL): LocalProxy? = null
}
