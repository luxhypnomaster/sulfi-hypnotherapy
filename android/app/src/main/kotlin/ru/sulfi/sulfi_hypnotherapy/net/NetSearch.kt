package ru.sulfi.sulfi_hypnotherapy.net

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import javax.net.ssl.SSLException

/** Race readiness only. A timeout is a failed attempt, not a dead search. */
internal object NetSearch {
    fun backoffSeconds(cycle: Int) = listOf(5, 10, 20, 30, 60)[cycle.coerceIn(0, 4)]
    data class Network(val revision: Long, val ready: Boolean)
    data class Selection(val name: String, val port: Int?, val revision: Long)

    suspend fun find(
        network: () -> Network,
        order: (Long) -> List<String>,
        needed: () -> Boolean,
        onWait: (String) -> Unit,
        alternateDelay: Long = 5000,
        poll: Long = 1000,
        jitter: () -> Long = { kotlin.random.Random.nextLong(1000) },
        sleep: suspend (Long) -> Unit = { delay(it) },
        probe: suspend (String) -> Int?
    ): Selection {
        var previous = Long.MIN_VALUE
        var cycle = 0
        while (true) {
            currentCoroutineContext().ensureActive()
            check(needed()) { "NETWORK_CANCELLED" }
            val current = network()
            if (current.revision != previous) { previous = current.revision; cycle = 0 }
            if (!current.ready) {
                onWait("NETWORK_UNAVAILABLE")
                sleep(poll)
                continue
            }
            val winner = race(order(current.revision), alternateDelay, poll, needed,
                { network() == current }, probe)
            if (network() != current) continue
            if (winner != null) return Selection(winner.first, winner.second, current.revision)
            onWait("ALL_TRANSPORTS_UNAVAILABLE")
            var remaining = backoffSeconds(cycle) * 1000L + jitter()
            cycle++
            while (remaining > 0) {
                check(needed()) { "NETWORK_CANCELLED" }
                val step = minOf(poll, remaining)
                sleep(step)
                if (network() != current) break
                remaining -= step
            }
        }
    }

    suspend fun race(
        order: List<String>,
        alternateDelay: Long = 5000,
        poll: Long = 1000,
        needed: () -> Boolean,
        sameNetwork: () -> Boolean,
        probe: suspend (String) -> Int?
    ): Pair<String, Int?>? = coroutineScope {
        val results = Channel<Pair<String, Int?>>(order.size)
        val jobs = order.mapIndexed { index, name ->
            launch {
                try {
                    if (index != 0) delay(alternateDelay)
                    results.send(name to probe(name))
                } catch (_: TimeoutCancellationException) {
                    currentCoroutineContext().ensureActive()
                    results.send("FAILED" to null)
                } catch (e: CancellationException) { throw e }
                catch (_: SSLException) { results.send("TLS_REJECTED" to null) }
                catch (_: SecurityException) { results.send("TLS_REJECTED" to null) }
                catch (_: Exception) { results.send("FAILED" to null) }
            }
        }
        try {
            var received = 0
            while (received < order.size) {
                check(needed()) { "NETWORK_CANCELLED" }
                if (!sameNetwork()) return@coroutineScope null
                val result = withTimeoutOrNull(poll) { results.receive() } ?: continue
                received++
                if (result.first == "TLS_REJECTED") error("NET_TLS_REJECTED")
                if (result.first != "FAILED" && sameNetwork()) return@coroutineScope result
            }
            null
        } finally {
            jobs.forEach { it.cancel() }
            results.cancel()
        }
    }
}
