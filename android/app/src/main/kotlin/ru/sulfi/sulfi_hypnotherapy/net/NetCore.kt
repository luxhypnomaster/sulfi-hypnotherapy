package ru.sulfi.sulfi_hypnotherapy.net

import android.content.Context
import computer.iroh.Endpoint
import computer.iroh.EndpointOptions
import computer.iroh.IrohAndroid
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import ru.sulfi.sulfi_hypnotherapy.AppNetworkPolicy
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.HttpsURLConnection
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import java.security.SecureRandom
import android.util.Base64

/**
 * One process dispatcher for Flutter and native R1. The local CONNECT listener
 * accepts only the pinned origin, never plaintext HTTP or arbitrary targets.
 * TLS and IAM remain entirely with the original HTTP clients.
 */
internal object NetCore {
    private const val CONNECT = 120000L
    private const val IDLE = 120000L
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Mutex()
    private val slots = Semaphore(8)
    @Volatile private var pool: IrohConnectionPool? = null
    private var endpoint: Endpoint? = null
    @Volatile private var gateway: IrohGateway? = null
    private val policyGeneration = AtomicLong()
    private var preparedGeneration = -1L
    @Volatile private var listener: ServerSocket? = null
    @Volatile private var proxySecret: String? = null
    @Volatile private var active = "NONE"
    @Volatile private var failure = "NONE"
    @Volatile private var latency = 0L
    @Volatile private var switchReason = "NONE"
    @Volatile private var closeReason = "NONE"
    private var successRevision = -1L
    @Volatile private var successAt = 0L
    private var last = "HTTPS"

    fun transportFailure(code: String) { failure = code; successAt = 0L }

    fun diagnostics() = mapOf(
        "activeTransport" to active,
        "irohPath" to (pool?.path() ?: "UNKNOWN"),
        "transportFailure" to failure,
        "probeLatencyMs" to latency,
        "transportSwitchReason" to switchReason,
        "irohCloseReason" to closeReason
    )

    /** Only called after a native network lease has been obtained. */
    suspend fun select(context: Context, state: Map<String, Any?>, uri: URL, needed: () -> Boolean = { true }): Int? {
        val mode = state["transportMode"] as? String ?: "HTTPS_ONLY"
        if (mode == "HTTPS_ONLY") {
            if (active != "HTTPS") switchReason = "HTTPS_ONLY"
            active = "HTTPS"
            failure = "NONE"
            return null
        }
        check(uri.protocol == "https" && uri.host == IrohGateway.HOST && (uri.port == -1 || uri.port == 443)) {
            "NET_ORIGIN_MISMATCH"
        }
        return lock.withLock {
            val revision = (state["revision"] as Number).toLong()
            val port = if (mode == "IROH_ONLY") {
                val p = prepare(context)
                if (successAt == 0L || successRevision != revision || last != "IROH" ||
                    android.os.SystemClock.elapsedRealtime() - successAt >= 15000) {
                    val start = android.os.SystemClock.elapsedRealtime()
                    probe(p)
                    latency = android.os.SystemClock.elapsedRealtime() - start
                    successRevision = revision
                    successAt = android.os.SystemClock.elapsedRealtime()
                    last = "IROH"
                }
                p
            } else {
                val elapsed = android.os.SystemClock.elapsedRealtime() - successAt
                if (state["ready"] == true && successAt > 0 && successRevision == revision && elapsed < 15000) {
                    if (last == "IROH") prepare(context) else null
                } else {
                    val selection = NetSearch.find(
                        network = {
                            val current = AppNetworkPolicy.status()
                            check(current["transportMode"] == mode) { "NETWORK_MODE_CHANGED" }
                            check(current["ready"] == true ||
                                current["state"] !in setOf("NETWORK_BUSY", "NETWORK_OS_DENIED", "NETWORK_BIND_FAILED")) {
                                "NETWORK_UNAVAILABLE"
                            }
                            NetSearch.Network((current["revision"] as Number).toLong(), current["ready"] == true)
                        },
                        order = { generation ->
                            if (successRevision == generation && last == "IROH") listOf("IROH", "HTTPS")
                            else listOf("HTTPS", "IROH")
                        },
                        needed = needed,
                        onWait = { failure = it }
                    ) { name ->
                        val p = if (name == "IROH") prepare(context) else null
                        val start = android.os.SystemClock.elapsedRealtime()
                        probe(p)
                        latency = android.os.SystemClock.elapsedRealtime() - start
                        p
                    }
                    last = selection.name
                    successRevision = selection.revision
                    successAt = android.os.SystemClock.elapsedRealtime()
                    selection.port
                }
            }
            failure = "NONE"
            val chosen = if (port == null) "HTTPS" else "IROH"
            if (active != chosen) switchReason = if (mode == "AUTO") "READINESS_SELECTED" else mode
            active = chosen
            port
        }
    }

    private val endpointLock = Mutex()

    fun policyChanged() {
        active = "NONE"
        switchReason = "POLICY_CHANGED"
        val generation = policyGeneration.incrementAndGet()
        listener?.close()
        scope.launch {
            endpointLock.withLock {
                if (preparedGeneration < generation) {
                    listener?.close(); listener = null
                    pool?.retire("POLICY_CHANGED"); pool = null
                    endpoint?.shutdown(); endpoint = null; gateway = null
                }
            }
        }
    }
    private suspend fun prepare(context: Context): Int = endpointLock.withLock {
        IrohAndroid.installAndroidContext(context.applicationContext)
        val trusted = IrohIdentity.config(context)
        val policy = policyGeneration.get()
        if (gateway != trusted || preparedGeneration != policy) {
            listener?.close()
            listener = null
            pool?.retire("TRUST_OR_POLICY_CHANGED")
            endpoint?.shutdown()
            pool = null
            endpoint = null
            gateway = null
            val seed = IrohIdentity.seed(context)
            val ep = try { withTimeout(CONNECT) { Endpoint.bind(EndpointOptions(secretKey = seed)) } }
                finally { seed.fill(0) }
            endpoint = ep
            pool = IrohConnectionPool(ep, trusted.address()) { closeReason = it }
            gateway = trusted
            preparedGeneration = policy
        }
        listener?.takeIf { !it.isClosed }?.localPort ?: startListener().localPort
    }

    fun password(port: Int): String {
        check(listener?.localPort == port && listener?.isClosed == false)
        return checkNotNull(proxySecret)
    }

    private fun authorization(secret: String) = "Basic " + Base64.encodeToString(
        "alchemic:$secret".toByteArray(), Base64.NO_WRAP
    )

    fun nativeCall(port: Int, request: okhttp3.Request) = NativeTunnelHttp.call(port, password(port), request)


    private suspend fun probe(port: Int?): Unit = suspendCancellableCoroutine { continuation ->
        val url = URL(IrohGateway.ORIGIN + "/readyz")
        val conn = if (port == null) url.openConnection() as HttpsURLConnection else null
        val call = port?.let {
            nativeCall(it, okhttp3.Request.Builder().url(url).header("Cache-Control", "no-store")
                .header("Connection", "close").build())
        }
        val job = scope.launch {
            try {
                val code = if (conn != null) {
                    conn.instanceFollowRedirects = false
                    conn.connectTimeout = 30000
                    conn.readTimeout = IDLE.toInt()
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

    private fun startListener(): ServerSocket {
        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val secret = ByteArray(32).also { SecureRandom().nextBytes(it) }
        proxySecret = Base64.encodeToString(secret, Base64.NO_WRAP or Base64.URL_SAFE or Base64.NO_PADDING)
        secret.fill(0)
        listener = server
        scope.launch {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                if (!slots.tryAcquire()) { socket.close(); continue }
                launch {
                    try { serve(socket, server) }
                    catch (_: Exception) { /* no request data or credentials in logs */ }
                    finally { socket.close(); slots.release() }
                }
            }
        }
        return server
    }

    private suspend fun serve(socket: Socket, server: ServerSocket) {
        socket.soTimeout = 10000
        val input = socket.getInputStream()
        val output = socket.getOutputStream()
        // Read exactly the CONNECT header; do not consume following TLS bytes.
        val header = StringBuilder()
        val headerDeadline = android.os.SystemClock.elapsedRealtime() + 10000
        while (!header.endsWith("\r\n\r\n")) {
            val remaining = headerDeadline - android.os.SystemClock.elapsedRealtime()
            if (remaining <= 0) return
            socket.soTimeout = remaining.toInt()
            val b = input.read()
            if (b < 0 || header.length >= 8192) return
            header.append(b.toChar())
        }
        if (header.toString().substringBefore("\r\n") !in setOf(
            "CONNECT ${IrohGateway.HOST}:443 HTTP/1.1",
            "CONNECT ${IrohGateway.HOST}:443 HTTP/1.0"
        )) return
        val expected = if (listener == server && !server.isClosed) proxySecret else null
        if (expected == null || !LocalTunnelAuth.matches(header.toString(), authorization(expected))) {
            output.write(("HTTP/1.1 407 Proxy Authentication Required\r\n" +
                "Proxy-Authenticate: Basic realm=\"alchemic-loopback\"\r\n" +
                "Connection: close\r\nContent-Length: 0\r\n\r\n").toByteArray())
            output.flush()
            return
        }
        val state = AppNetworkPolicy.status()
        check(state["ready"] == true && state["transportMode"] != "HTTPS_ONLY")
        check((state["activeRequests"] as Number).toInt() > 0)
        check((gateway?.validUntil ?: 0) > System.currentTimeMillis())
        val stream = withTimeout(CONNECT + 30000) { checkNotNull(pool).open() }
        try {
            output.write("HTTP/1.1 200 Connection Established\r\n\r\n".toByteArray())
            output.flush()
            socket.soTimeout = 0
            coroutineScope {
                val progress = AtomicLong(android.os.SystemClock.elapsedRealtime())
                val watchdog = launch {
                    while (true) {
                        delay(1000)
                        if (android.os.SystemClock.elapsedRealtime() - progress.get() >= IDLE) {
                            socket.close()
                            this@coroutineScope.cancel()
                            break
                        }
                    }
                }
                val upload = launch(Dispatchers.IO) {
                    try {
                        val buf = ByteArray(65536)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            withTimeout(IDLE) { stream.write(buf.copyOf(n)) }
                            progress.set(android.os.SystemClock.elapsedRealtime())
                        }
                        withTimeout(IDLE) { stream.finish() }
                    } catch (e: Exception) { socket.close(); throw e }
                }
                try {
                    while (true) {
                        val chunk = stream.read()
                        if (chunk.isEmpty()) break
                        output.write(chunk)
                        output.flush()
                        progress.set(android.os.SystemClock.elapsedRealtime())
                    }
                } finally {
                    watchdog.cancel()
                    socket.close()
                    upload.cancel()
                }
            }
        } finally {
            withContext(NonCancellable) { withTimeoutOrNull(5000) { runCatching { stream.close() } } }
        }
    }
}
