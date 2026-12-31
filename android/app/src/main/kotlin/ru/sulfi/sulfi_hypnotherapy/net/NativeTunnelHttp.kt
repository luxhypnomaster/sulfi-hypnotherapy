package ru.sulfi.sulfi_hypnotherapy.net

import okhttp3.Call
import okhttp3.Credentials
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.MediaType.Companion.toMediaType
import okio.BufferedSink
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.concurrent.TimeUnit

/** Android URLConnection strips CONNECT credentials. Keep a proxy-scoped authenticator
 * without a global Authenticator, trust override, or automatic business-request retry. */
internal object NativeTunnelHttp {
    private val base = OkHttpClient.Builder()
        .connectTimeout(180, TimeUnit.SECONDS)
        .readTimeout(180, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .build()

    // Even HTTP 503 Retry-After: 0 may trigger a library follow-up. A mutation is one-shot.
    fun jsonMutation(bytes: ByteArray): RequestBody = object : RequestBody() {
        override fun contentType() = "application/json".toMediaType()
        override fun contentLength() = bytes.size.toLong()
        override fun isOneShot() = true
        override fun writeTo(sink: BufferedSink) { sink.write(bytes) }
    }

    fun call(port: Int, password: String, request: Request): Call {
        val proxy = Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", port))
        return base.newBuilder().proxy(proxy)
            .proxyAuthenticator { route, response ->
                if (route?.proxy != proxy || response.request.header("Proxy-Authorization") != null) null
                else response.request.newBuilder()
                    .header("Proxy-Authorization", Credentials.basic("alchemic", password)).build()
            }
            .build().newCall(request)
    }
}
