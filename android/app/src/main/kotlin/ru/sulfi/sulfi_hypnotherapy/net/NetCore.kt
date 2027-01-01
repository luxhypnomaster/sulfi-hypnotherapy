package ru.sulfi.sulfi_hypnotherapy.net

import android.content.Context
import kotlinx.coroutines.*
import ru.sulfi.sulfi_hypnotherapy.AppNetworkPolicy
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Process composition and shared readiness probe; no transport SDK dependency. */
internal object NetCore {
    private lateinit var context: Context
    fun initialize(c: Context) { context = c.applicationContext }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val dispatcher by lazy {
        TransportDispatcher(listOf(HttpsTransport) + BuiltTransportModules.optional { context },
            AppNetworkPolicy::status, android.os.SystemClock::elapsedRealtime, ::probe)
    }
    fun diagnostics() = dispatcher.diagnostics()
    fun policyChanged() = dispatcher.policyChanged()
    fun transportFailure(code: String) = dispatcher.transportFailure(code)
    fun recordSuccess(selection: TransportSelection) = dispatcher.recordSuccess(selection)
    fun availableModes() = dispatcher.available.map { "${it}_ONLY" } + "AUTO"
    suspend fun select(state: Map<String, Any?>, uri: URL, needed: () -> Boolean) =
        dispatcher.select(state, uri, needed)

    private suspend fun probe(proxy: LocalProxy?): Unit = suspendCancellableCoroutine { continuation ->
        val url = URL(NetOrigin.ORIGIN + "/readyz")
        val conn = if (proxy == null) url.openConnection() as HttpsURLConnection else null
        val call = proxy?.let {
            NativeTunnelHttp.call(it.port, it.password, okhttp3.Request.Builder().url(url).header("Cache-Control", "no-store")
                .header("Connection", "close").build())
        }
        val job = scope.launch {
            try {
                val code = if (conn != null) {
                    conn.instanceFollowRedirects = false
                    conn.connectTimeout = 30000
                    conn.readTimeout = 120000
                    conn.setRequestProperty("Cache-Control", "no-store")
                    conn.setRequestProperty("Connection", "close")
                    conn.responseCode
                } else checkNotNull(call).execute().use { it.code }
                if (code == 401 || code == 403) throw SecurityException("NET_READY_DENIED")
                check(code == 200) { "NET_NOT_READY" }
                continuation.resume(Unit)
            } catch (e: Exception) { continuation.resumeWithException(e) }
            finally { conn?.disconnect() }
        }
        continuation.invokeOnCancellation {
            job.cancel()
            call?.cancel()
            scope.launch { conn?.disconnect() }
        }
    }

}
