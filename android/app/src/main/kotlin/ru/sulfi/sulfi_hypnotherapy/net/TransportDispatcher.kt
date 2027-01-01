package ru.sulfi.sulfi_hypnotherapy.net

import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.net.URL

/** The production dispatcher is tested with the same registry contract as built modules. */
internal class TransportDispatcher(
    modules: List<TransportModule>,
    private val state: () -> Map<String, Any?>,
    private val now: () -> Long,
    private val probe: suspend (LocalProxy?) -> Unit,
    private val alternateDelay: Long = 5000
) {
    private val registry = modules.associateBy { it.id }
    init { require(registry.size == modules.size && "HTTPS" in registry &&
        registry.keys.none { it in setOf("AUTO", "FAILED", "TLS_REJECTED", "NONE") }) }
    val available = registry.keys.toList()
    private val lock = Mutex()
    private data class Success(val id: String, val revision: Long, val at: Long)
    @Volatile private var success: Success? = null
    @Volatile private var active = "NONE"
    @Volatile private var failure = "NONE"
    @Volatile private var latency = 0L
    @Volatile private var switchReason = "NONE"
    @Volatile private var result = "NONE"

    fun transportFailure(code: String) {
        failure = code
        success = success?.copy(at = 0)
    }
    fun recordSuccess(selection: TransportSelection) {
        success = Success(selection.id, selection.revision, now())
    }
    fun diagnostics(): Map<String, Any?> = registry.values.fold(mapOf<String, Any?>(
        "irohPath" to "UNKNOWN", "irohCloseReason" to "NONE"
    )) { acc, module -> acc + module.diagnostics() } + mapOf(
        "availableTransports" to available, "activeTransport" to active,
        "lastSuccessfulTransport" to (success?.id ?: "NONE"),
        "lastSuccessfulRevision" to success?.revision,
        "transportSelectionResult" to result,
        "transportFailure" to failure, "probeLatencyMs" to latency,
        "transportSwitchReason" to switchReason
    )
    fun policyChanged() {
        active = "NONE"
        switchReason = "POLICY_CHANGED"
        result = "NONE"
        success = success?.copy(at = 0)
        registry.values.forEach { it.policyChanged() }
    }

    private suspend fun open(id: String, uri: URL): LocalProxy? {
        val route = registry.getValue(id).open(uri)
        // Only the ordinary HTTPS module can return direct HTTP routing.
        check((id == "HTTPS") == (route == null)) { "NET_ROUTE_INVALID" }
        return route
    }

    suspend fun select(initial: Map<String, Any?>, uri: URL, needed: () -> Boolean): TransportSelection {
        val mode = initial["transportMode"] as? String ?: "HTTPS_ONLY"
        val revision = (initial["revision"] as Number).toLong()
        val allowed = if (mode == "AUTO") available else available.filter { "${it}_ONLY" == mode }
        if (allowed.isEmpty()) {
            result = "MODULE_NOT_INCLUDED"
            error("NETWORK_TRANSPORT_UNAVAILABLE")
        }
        // Keep ordinary HTTPS unchanged; alternate modules only serve the trusted ONREZA origin.
        if (mode != "HTTPS_ONLY") check(NetOrigin.matches(uri)) { "NET_ORIGIN_MISMATCH" }
        return try {
            lock.withLock {
                check(needed()) { "NETWORK_CANCELLED" }
                val history = success
                val cached = history?.takeIf { it.revision == revision && it.id in allowed &&
                    it.at > 0 && now() - it.at < 15000 && initial["ready"] == true }
                val selection = if (mode == "HTTPS_ONLY") {
                    TransportSelection("HTTPS", open("HTTPS", uri), revision)
                } else if (cached != null) {
                    TransportSelection(cached.id, open(cached.id, uri), revision)
                } else if (mode != "AUTO") {
                    val id = allowed.single()
                    val route = open(id, uri)
                    val start = now()
                    probe(route)
                    latency = now() - start
                    TransportSelection(id, route, revision).also { recordSuccess(it) }
                } else {
                    val selected = NetSearch.find(
                        network = {
                            val current = state()
                            check(current["transportMode"] == mode) { "NETWORK_MODE_CHANGED" }
                            check(current["ready"] == true ||
                                current["state"] !in setOf("NETWORK_BUSY", "NETWORK_OS_DENIED", "NETWORK_BIND_FAILED")) {
                                "NETWORK_UNAVAILABLE"
                            }
                            NetSearch.Network((current["revision"] as Number).toLong(), current["ready"] == true)
                        },
                        order = { generation ->
                            val preferred = success?.takeIf { it.revision == generation && it.id in allowed }?.id ?: "HTTPS"
                            listOf(preferred) + allowed.filter { it != preferred }
                        },
                        needed = needed,
                        onWait = { failure = it; result = "WAITING" },
                        alternateDelay = alternateDelay
                    ) { id ->
                        val route = open(id, uri)
                        val start = now()
                        probe(route)
                        route to (now() - start)
                    }
                    latency = selected.value.second
                    TransportSelection(selected.name, selected.value.first, selected.revision).also { recordSuccess(it) }
                }
                check(needed()) { "NETWORK_CANCELLED" }
                failure = "NONE"
                result = "SELECTED"
                if (active != selection.id) switchReason = if (mode == "AUTO") "READINESS_SELECTED" else mode
                active = selection.id
                selection
            }
        } catch (e: CancellationException) {
            result = "CANCELLED"
            throw e
        } catch (e: Exception) {
            result = if (e.message == "NETWORK_CANCELLED") "CANCELLED" else "FAILED"
            throw e
        }
    }
}
