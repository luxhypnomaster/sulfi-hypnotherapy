package ru.sulfi.sulfi_hypnotherapy.net

import android.content.Context
import computer.iroh.Endpoint
import computer.iroh.EndpointOptions
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import ru.sulfi.sulfi_hypnotherapy.AppNetworkPolicy
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLException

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
    @Volatile private var active = "NONE"
    @Volatile private var failure = "NONE"
    @Volatile private var latency = 0L
    private var successRevision = -1L
    private var successAt = 0L
    private var last = "HTTPS"

    fun diagnostics() = mapOf(
        "activeTransport" to active,
        "irohPath" to (pool?.path() ?: "UNKNOWN"),
        "transportFailure" to failure,
        "probeLatencyMs" to latency
    )

    /** Only called after a native network lease has been obtained. */
    suspend fun select(context: Context, state: Map<String, Any?>, uri: URL, needed: () -> Boolean = { true }): Int? {
        val mode = state["transportMode"] as? String ?: "HTTPS_ONLY"
        if (mode == "HTTPS_ONLY") {
            active = "HTTPS"
            return null
        }
        check(uri.protocol == "https" && uri.host == IrohGateway.HOST && (uri.port == -1 || uri.port == 443)) {
            "NET_ORIGIN_MISMATCH"
        }
        return lock.withLock {
            var revision = (state["revision"] as Number).toLong()
            val port = if (mode == "IROH_ONLY") {
                val p = prepare(context)
                if (successRevision != revision || last != "IROH" ||
                    android.os.SystemClock.elapsedRealtime() - successAt >= 15000) {
                    val start = android.os.SystemClock.elapsedRealtime()
                    probe(p)
                    latency = android.os.SystemClock.elapsedRealtime() - start
                    successRevision = revision
                    successAt = android.os.SystemClock.elapsedRealtime()
                    last = "IROH"
                }
                active = "IROH"
                p
            } else {
                val elapsed = android.os.SystemClock.elapsedRealtime() - successAt
                if (successRevision == revision && elapsed < 15000) {
                    if (last == "IROH") prepare(context) else null
                } else {
                    var cycle = 0
                    var chosen: String? = null
                    var chosenPort: Int? = null
                    while (chosen == null) {
                        currentCoroutineContext().ensureActive()
                        check(needed()) { "NETWORK_CANCELLED" }
                        val current = AppNetworkPolicy.status()
                        check(current["ready"] == true) { "NETWORK_UNAVAILABLE" }
                        check(current["transportMode"] == mode) { "NETWORK_MODE_CHANGED" }
                        val nextRevision = (current["revision"] as Number).toLong()
                        if (nextRevision != revision) { revision = nextRevision; cycle = 0 }
                        val order = if (successRevision == revision && last == "IROH")
                            listOf("IROH", "HTTPS") else listOf("HTTPS", "IROH")
                        // Only unauthenticated readiness probes may race. Never a business request.
                        val results = kotlinx.coroutines.channels.Channel<Pair<String, Int?>>(2)
                        val jobs = order.mapIndexed { index, name ->
                            scope.launch {
                                try {
                                    if (index != 0) delay(5000)
                                    val p = if (name == "IROH") prepare(context) else null
                                    val start = android.os.SystemClock.elapsedRealtime()
                                    probe(p)
                                    latency = android.os.SystemClock.elapsedRealtime() - start
                                    results.send(name to p)
                                } catch (e: CancellationException) { throw e }
                                catch (e: SSLException) { results.send("TLS_REJECTED" to null) }
                                catch (e: SecurityException) { results.send("TLS_REJECTED" to null) }
                                catch (_: Exception) { results.send("FAILED" to null) }
                            }
                        }
                        try {
                            var received = 0
                            while (chosen == null && received < 2) {
                                check(needed()) { "NETWORK_CANCELLED" }
                                val pair = withTimeoutOrNull(1000) { results.receive() } ?: continue
                                received++
                                val (name, p) = pair
                                if (name == "TLS_REJECTED") error("NET_TLS_REJECTED")
                                if (name != "FAILED") { chosen = name; chosenPort = p }
                            }
                        } finally {
                            jobs.forEach { it.cancel() }
                            results.cancel()
                        }
                        if (chosen == null) {
                            failure = "ALL_TRANSPORTS_UNAVAILABLE"
                            val wait = listOf(5, 10, 20, 30, 60)[cycle.coerceAtMost(4)] * 1000L
                            cycle++
                            val until = android.os.SystemClock.elapsedRealtime() + wait + kotlin.random.Random.nextLong(1000)
                            while (android.os.SystemClock.elapsedRealtime() < until) {
                                delay(1000)
                                check(needed()) { "NETWORK_CANCELLED" }
                                if (AppNetworkPolicy.status()["revision"] != revision) break
                            }
                        }
                    }
                    last = checkNotNull(chosen)
                    successRevision = revision
                    successAt = android.os.SystemClock.elapsedRealtime()
                    chosenPort
                }
            }
            failure = "NONE"
            active = if (port == null) "HTTPS" else "IROH"
            port
        }
    }

    private val endpointLock = Mutex()

    fun policyChanged() {
        active = "NONE"
        val generation = policyGeneration.incrementAndGet()
        listener?.close()
        scope.launch {
            endpointLock.withLock {
                if (preparedGeneration < generation) {
                    listener?.close(); listener = null
                    pool?.retire(); pool = null
                    endpoint?.shutdown(); endpoint = null; gateway = null
                }
            }
        }
    }
    private suspend fun prepare(context: Context): Int = endpointLock.withLock {
        val trusted = IrohIdentity.config(context)
        val policy = policyGeneration.get()
        if (gateway != trusted || preparedGeneration != policy) {
            listener?.close()
            listener = null
            pool?.retire()
            endpoint?.shutdown()
            pool = null
            endpoint = null
            gateway = null
            val seed = IrohIdentity.seed(context)
            val ep = try { withTimeout(CONNECT) { Endpoint.bind(EndpointOptions(secretKey = seed)) } }
                finally { seed.fill(0) }
            endpoint = ep
            pool = IrohConnectionPool(ep, trusted.address())
            gateway = trusted
            preparedGeneration = policy
        }
        listener?.takeIf { !it.isClosed }?.localPort ?: startListener().localPort
    }

    fun proxy(port: Int?) = if (port == null) Proxy.NO_PROXY
        else Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", port))

    private suspend fun probe(port: Int?) = withContext(Dispatchers.IO) {
        val url = URL(IrohGateway.ORIGIN + "/readyz")
        val conn = (if (port == null) url.openConnection() else url.openConnection(proxy(port))) as HttpsURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = if (port == null) 30000 else CONNECT.toInt()
            conn.readTimeout = IDLE.toInt()
            conn.setRequestProperty("Cache-Control", "no-store")
            conn.setRequestProperty("Connection", "close")
            val code = conn.responseCode
            if (code == 401 || code == 403) throw SecurityException("NET_READY_DENIED")
            check(code == 200) { "NET_NOT_READY" }
        } finally { conn.disconnect() }
    }

    private fun startListener(): ServerSocket {
        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        listener = server
        scope.launch {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                if (!slots.tryAcquire()) { socket.close(); continue }
                launch {
                    try { serve(socket) }
                    catch (_: Exception) { /* no request data or credentials in logs */ }
                    finally { socket.close(); slots.release() }
                }
            }
        }
        return server
    }

    private suspend fun serve(socket: Socket) {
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
        val state = AppNetworkPolicy.status()
        check(state["ready"] == true && state["transportMode"] != "HTTPS_ONLY")
        check((state["activeRequests"] as Number).toInt() > 0)
        check((gateway?.validUntil ?: 0) > System.currentTimeMillis())
        val stream = withTimeout(CONNECT) { checkNotNull(pool).open() }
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
