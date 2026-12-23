package ru.sulfi.sulfi_hypnotherapy.net

import computer.iroh.*

/** Experimental transport only. No HTTP framing or TLS termination. */
internal class IrohByteStream private constructor(
    private val connection: Connection,
    private val send: SendStream,
    private val recv: RecvStream
) {
    companion object {
        const val ALPN = "alchemic/https/1"
        suspend fun open(endpoint: Endpoint, trustedAddress: EndpointAddr): IrohByteStream {
            val connection = endpoint.connect(trustedAddress, ALPN.encodeToByteArray())
            try {
                check(connection.remoteId().toBytes().contentEquals(trustedAddress.id().toBytes()))
                val stream = connection.openBi()
                return IrohByteStream(connection, stream.send(), stream.recv())
            } catch (failure: Throwable) {
                connection.close(1L, byteArrayOf())
                throw failure
            }
        }
    }

    suspend fun write(bytes: ByteArray) {
        require(bytes.size <= 65536)
        send.writeAll(bytes)
    }

    suspend fun read(): ByteArray = recv.read(65536u)
    suspend fun finish() = send.finish()
    fun close() { connection.close(0L, byteArrayOf()) }
}
