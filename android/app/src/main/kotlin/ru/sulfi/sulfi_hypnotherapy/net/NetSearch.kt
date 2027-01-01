package ru.sulfi.sulfi_hypnotherapy.net

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import javax.net.ssl.SSLException

/** Race readiness only. A timeout is a failed attempt, not a dead search. */
internal object NetSearch {
    fun backoffSeconds(cycle: Int) = listOf(5, 10, 20, 30, 60)[cycle.coerceIn(0, 4)]
    data class Network(val revision: Long, val ready: Boolean)
    data class Selection<T>(val name: String, val value: T, val revision: Long)

    suspend fun <T> find(
        network: () -> Network,
        order: (Long) -> List<String>,
        needed: () -> Boolean,
        onWait: (String) -> Unit,
        alternateDelay: Long = 5000,
        poll: Long = 1000,
        jitter: () -> Long = { kotlin.random.Random.nextLong(1000) },
        sleep: suspend (Long) -> Unit = { delay(it) },
        probe: suspend (String) -> T
    ): Selection<T> {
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

    suspend fun <T> race(
        order: List<String>,
        alternateDelay: Long = 5000,
        poll: Long = 1000,
        needed: () -> Boolean,
        sameNetwork: () -> Boolean,
        probe: suspend (String) -> T
    ): Pair<String, T>? = coroutineScope {
        val results = Channel<Result<Pair<String, T>>>(order.size)
        val jobs = order.mapIndexed { index, name ->
            launch {
                try {
                    if (index != 0) delay(alternateDelay)
                    results.send(Result.success(name to probe(name)))
                } catch (e: TimeoutCancellationException) {
                    currentCoroutineContext().ensureActive()
                    results.send(Result.failure(e))
                } catch (e: CancellationException) { throw e }
                catch (e: Exception) { results.send(Result.failure(e)) }
            }
        }
        try {
            var received = 0
            while (received < order.size) {
                check(needed()) { "NETWORK_CANCELLED" }
                if (!sameNetwork()) return@coroutineScope null
                val result = withTimeoutOrNull(poll) { results.receive() } ?: continue
                received++
                val failure = result.exceptionOrNull()
                if (failure is SSLException || failure is SecurityException) error("NET_TLS_REJECTED")
                if (result.isSuccess && sameNetwork()) return@coroutineScope result.getOrThrow()
            }
            null
        } finally {
            jobs.forEach { it.cancel() }
            results.cancel()
        }
    }
}
