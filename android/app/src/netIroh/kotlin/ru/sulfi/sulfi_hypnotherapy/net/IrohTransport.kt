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
import java.security.SecureRandom
import android.util.Base64

/** Existing Iroh endpoint/connection lifecycle. Only present in Iroh builds. */
internal class IrohTransport(private val context: () -> Context) : TransportModule {
    override val id = "IROH"
    private val CONNECT = 120000L
    private val IDLE = 120000L
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val slots = Semaphore(8)
    @Volatile private var pool: IrohConnectionPool? = null
    private var endpoint: Endpoint? = null
    @Volatile private var gateway: IrohGateway? = null
    private val policyGeneration = AtomicLong()
    private var preparedGeneration = -1L
    @Volatile private var listener: ServerSocket? = null
    @Volatile private var proxySecret: String? = null
    @Volatile private var closeReason = "NONE"
    override fun diagnostics() = mapOf("irohPath" to (pool?.path() ?: "UNKNOWN"), "irohCloseReason" to closeReason)

    private val endpointLock = Mutex()

    override fun policyChanged() {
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
    override suspend fun open(origin: URL): LocalProxy = endpointLock.withLock {
        check(NetOrigin.matches(origin)) { "NET_ORIGIN_MISMATCH" }
        val context = context()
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
        val port = listener?.takeIf { !it.isClosed }?.localPort ?: startListener().localPort
        LocalProxy(port, checkNotNull(proxySecret))
    }

    private fun authorization(secret: String) = "Basic " + Base64.encodeToString(
        "alchemic:$secret".toByteArray(), Base64.NO_WRAP
    )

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
        check(state["ready"] == true && state["transportMode"] in setOf("AUTO", "${id}_ONLY"))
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
