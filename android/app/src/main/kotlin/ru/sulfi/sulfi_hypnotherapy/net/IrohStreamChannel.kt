package ru.sulfi.sulfi_hypnotherapy.net

import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import kotlinx.coroutines.*
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** Experimental bridge. Native caller supplies trusted endpoint and owns network lease.
 * No endpoint, destination, credentials or TLS policy accepted from Flutter.
 */
internal class IrohStreamChannel(
    messenger: BinaryMessenger,
    private val openTrusted: suspend () -> IrohByteStream
) : AutoCloseable {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val channel = MethodChannel(messenger, "ru.sulfi/iroh_stream")
    private val streams = ConcurrentHashMap<Int, IrohByteStream>()
    private val ids = AtomicInteger()
    private var opening = 0

    init {
        channel.setMethodCallHandler { call, result ->
            scope.launch {
                try {
                    val id = call.argument<Int>("id")
                    val value: Any? = when (call.method) {
                        "open" -> {
                            check(streams.size + opening < 2)
                            opening++
                            try {
                                val stream = withTimeout(120000) { openTrusted() }
                                val key = ids.incrementAndGet()
                                streams[key] = stream
                                key
                            } finally { opening-- }
                        }
                        "write" -> {
                            val bytes = requireNotNull(call.argument<ByteArray>("bytes"))
                            withTimeout(120000) { requireNotNull(streams[id]).write(bytes) }
                            null
                        }
                        "read" -> withTimeout(120000) { requireNotNull(streams[id]).read() }
                        "finish" -> {
                            withTimeout(120000) { requireNotNull(streams[id]).finish() }
                            null
                        }
                        "close" -> { if (id != null) streams.remove(id)?.close(); null }
                        else -> { result.notImplemented(); return@launch }
                    }
                    result.success(value)
                } catch (failure: Exception) {
                    withContext(NonCancellable) {
                        call.argument<Int>("id")?.let { streams.remove(it)?.let { stream -> runCatching { stream.close() } } }
                    }
                    result.error("NET_IROH_STREAM", "Transport operation failed", null)
                }
            }
        }
    }

    override fun close() {
        channel.setMethodCallHandler(null)
        val pending = streams.values.toList()
        streams.clear()
        scope.cancel()
        CoroutineScope(Dispatchers.IO).launch {
            pending.forEach { runCatching { it.close() } }
        }
    }
}
