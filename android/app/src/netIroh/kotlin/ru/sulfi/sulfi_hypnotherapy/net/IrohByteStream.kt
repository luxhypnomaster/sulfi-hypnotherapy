package ru.sulfi.sulfi_hypnotherapy.net

import computer.iroh.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.CancellationException

/** Connection ownership is separate from individual TLS streams. */
internal class IrohConnectionPool(private val endpoint: Endpoint, private val trustedAddress: EndpointAddr,
    private val onClose: (String) -> Unit = {}) {
    private val lock = Mutex()
    @Volatile private var connection: Connection? = null

    fun path(): String = runCatching {
        val selected = connection?.paths().orEmpty().filter { it.isSelected }
        when {
            selected.any { it.isIp } && selected.any { it.isRelay } -> "MIXED"
            selected.any { it.isIp } -> "DIRECT"
            selected.any { it.isRelay } -> "RELAY"
            else -> "UNKNOWN"
        }
    }.getOrDefault("UNKNOWN")

    private var connectedBefore = false

    private suspend fun acquire(): Connection = lock.withLock {
        if (connection?.closeReason() != null) { onClose("TERMINAL_FAILURE"); connection = null }
        connection ?: withTimeout(if (connectedBefore) 60000L else 120000L) {
            endpoint.connect(trustedAddress, IrohByteStream.ALPN.encodeToByteArray()).also {
                if (!it.remoteId().toBytes().contentEquals(trustedAddress.id().toBytes())) {
                    it.close(1L, byteArrayOf())
                    onClose("PEER_ID_REJECTED")
                    error("NET_IROH_PEER")
                }
                connection = it
                connectedBefore = true
            }
        }
    }

    suspend fun open(): IrohByteStream {
        val current = acquire()
        val stream = try { current.openBi() } catch (e: Exception) {
            // Terminal failure before any business bytes; new stream may reconnect.
            if (e is CancellationException || current.closeReason() == null) throw e
            acquire().openBi()
        }
        return IrohByteStream(stream.send(), stream.recv())
    }

    // Only the owner may retire a connection after policy or terminal failure.
    suspend fun retire(reason: String = "OWNER_RETIRED") = lock.withLock {
        connection?.let { it.close(0L, byteArrayOf()); onClose(reason) }
        connection = null
    }
}

internal class IrohByteStream(
    private val send: SendStream,
    private val recv: RecvStream
) {
    companion object { const val ALPN = "alchemic/https/1" }
    suspend fun write(bytes: ByteArray) {
        require(bytes.size <= 65536)
        send.writeAll(bytes)
    }
    suspend fun read(): ByteArray = recv.read(65536u)
    suspend fun finish() = send.finish()
    suspend fun close() {
        try { send.reset(0uL) } finally { recv.stop(0uL) }
    }
}
