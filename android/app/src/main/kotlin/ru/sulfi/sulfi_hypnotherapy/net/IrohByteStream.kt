package ru.sulfi.sulfi_hypnotherapy.net

import computer.iroh.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Connection ownership is separate from individual TLS streams. */
internal class IrohConnectionPool(private val endpoint: Endpoint, private val trustedAddress: EndpointAddr) {
    private val lock = Mutex()
    private var connection: Connection? = null

    suspend fun open(): IrohByteStream = lock.withLock {
        val current = connection ?: endpoint.connect(trustedAddress, IrohByteStream.ALPN.encodeToByteArray()).also {
            if (!it.remoteId().toBytes().contentEquals(trustedAddress.id().toBytes())) {
                it.close(1L, byteArrayOf())
                error("NET_IROH_PEER")
            }
            connection = it
        }
        val stream = current.openBi()
        IrohByteStream(stream.send(), stream.recv())
    }

    // Only the owner may retire a connection after policy or terminal failure.
    suspend fun retire() = lock.withLock {
        connection?.close(0L, byteArrayOf())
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
