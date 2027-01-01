package ru.sulfi.sulfi_hypnotherapy

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import io.flutter.plugin.common.MethodChannel
import io.flutter.embedding.engine.FlutterEngine
import kotlinx.coroutines.*
import ru.sulfi.sulfi_hypnotherapy.net.NetCore
import ru.sulfi.sulfi_hypnotherapy.net.TransportSelection
import java.net.URL

/**
 * NET-VPN-01. One process policy shared by foreground and headless engines.
 * No VPN service, credentials, proxy, TLS override or automatic request replay.
 * Network leases prevent a user mode change from racing an in-flight request.
 */
object AppNetworkPolicy {
    private var context: Context? = null
    private var revision = 0L
    private var lastRoute = ""
    private var serial = 0L
    private val leases = mutableMapOf<Long, String>()
    private val selectedRoutes = mutableMapOf<Long, TransportSelection>()
    private val selections = mutableMapOf<String, CoroutineScope>()
    private val selectionJobs = mutableMapOf<Long, Job>()
    private const val SYSTEM = "system"
    private const val DIRECT = "direct"
    private fun prefs(c: Context) = c.getSharedPreferences("sulfi_network_v1", Context.MODE_PRIVATE)
    private fun manager(c: Context) = c.getSystemService(ConnectivityManager::class.java)
    private fun mode(c: Context) = if (prefs(c).getString("mode", SYSTEM) == DIRECT) DIRECT else SYSTEM
    // Keep an existing forced-Iroh preference fail-closed in builds without that module.
    private val transportModes get() = NetCore.availableModes() + "IROH_ONLY"
    private fun transportMode(c: Context) = prefs(c).getString("transportMode", "HTTPS_ONLY").let {
        if (it != null && (it == "AUTO" || it.matches(Regex("[A-Z][A-Z0-9_]{0,31}_ONLY")))) it else "HTTPS_ONLY"
    }
    @Synchronized fun initialize(c: Context) { context = c.applicationContext; NetCore.initialize(c) }

    fun engineOwner(engine: FlutterEngine): String {
        val owner = java.util.UUID.randomUUID().toString()
        synchronized(this) { selections[owner] = CoroutineScope(SupervisorJob() + Dispatchers.Main) }
        engine.addEngineLifecycleListener(object : FlutterEngine.EngineLifecycleListener {
            override fun onPreEngineRestart() { releaseOwner(owner) }
            override fun onEngineWillDestroy() { releaseOwner(owner) }
        })
        return owner
    }
    @Synchronized private fun releaseOwner(owner: String) {
        leases.filterValues { it == owner }.keys.toList().forEach { end(it) }
        selections.remove(owner)?.cancel()
    }

    private fun directCap(cm: ConnectivityManager, n: Network): NetworkCapabilities? {
        val cap = cm.getNetworkCapabilities(n) ?: return null
        return cap.takeIf {
            it.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            it.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
            !it.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
            it.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        }
    }

    // Reconcile before each request and diagnostic read, including after process
    // restart, Wi-Fi loss or VPN changes. No polling service/requestNetwork.
    @Synchronized fun status(): Map<String, Any?> {
        val c = context ?: throw IllegalStateException("NETWORK_NOT_INITIALIZED")
        val cm = manager(c)
        val requested = mode(c)
        var code = "NETWORK_UNAVAILABLE"
        var selected: Network? = null
        var ready = false
        try {
            val bound = cm.boundNetworkForProcess
            if (requested == SYSTEM) {
                if (bound != null && leases.isNotEmpty()) code = "NETWORK_BUSY"
                else if (bound == null || cm.bindProcessToNetwork(null)) {
                    selected = cm.activeNetwork
                    ready = selected != null
                    code = if (ready) "SYSTEM" else "NETWORK_UNAVAILABLE"
                } else code = "NETWORK_BIND_FAILED"
            } else {
                @Suppress("DEPRECATION")
                val candidates = cm.allNetworks.filter { directCap(cm, it) != null }
                selected = bound?.takeIf { it in candidates }
                    ?: cm.activeNetwork?.takeIf { it in candidates }
                    ?: candidates.sortedBy {
                        if (directCap(cm, it)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true) 0 else 1
                    }.firstOrNull()
                code = when {
                    selected == null -> "DIRECT_NETWORK_UNAVAILABLE"
                    bound != selected && leases.isNotEmpty() -> "NETWORK_BUSY"
                    bound != selected && !cm.bindProcessToNetwork(selected) -> "NETWORK_BIND_FAILED"
                    cm.boundNetworkForProcess != selected -> "NETWORK_BIND_FAILED"
                    else -> { ready = true; "DIRECT_BOUND" }
                }
            }
        } catch (_: SecurityException) { code = "NETWORK_OS_DENIED"; ready = false }
          catch (_: Exception) { code = "NETWORK_UNAVAILABLE"; ready = false }
        val cap = selected?.let { cm.getNetworkCapabilities(it) }
        val defaultCap = cm.activeNetwork?.let { cm.getNetworkCapabilities(it) }
        val route = "$requested:$selected:$code:${defaultCap?.hasTransport(NetworkCapabilities.TRANSPORT_VPN)}"
        if (route != lastRoute) { revision++; lastRoute = route }
        return mapOf(
            "transportMode" to transportMode(c), "vpnRouteEvidence" to "UNKNOWN",
            "mode" to requested, "state" to code, "ready" to ready,
            "revision" to revision,
            "vpnOnDefault" to (defaultCap?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true),
            "transport" to when {
                cap == null -> "none"
                cap.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
                cap.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                cap.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                cap.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                else -> "other"
            },
            "metered" to (cap?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) != true),
            "activeRequests" to leases.size
        ) + NetCore.diagnostics()
    }

    // AUTO may retain demand through loss of the system network. Explicit DIRECT
    // must not acquire an unbound lease or fall back to the VPN.
    private fun canSelect(state: Map<String, Any?>) = state["ready"] == true ||
        (state["transportMode"] == "AUTO" && state["mode"] == SYSTEM && state["state"] == "NETWORK_UNAVAILABLE")

    @Synchronized fun begin(owner: String = "native-http"): Map<String, Any?> {
        val state = status()
        check(canSelect(state)) { state["state"].toString() }
        val id = ++serial
        leases[id] = owner
        return state + mapOf("lease" to id)
    }
    internal suspend fun selectNative(state: Map<String, Any?>, uri: URL, needed: () -> Boolean): TransportSelection {
        val selected = NetCore.select(state, uri, needed)
        synchronized(this) {
            val lease = state["lease"] as Long
            check(leases.containsKey(lease)) { "NETWORK_CANCELLED" }
            selectedRoutes[lease] = selected
        }
        return selected
    }
    @Synchronized internal fun recordSuccess(lease: Long) {
        selectedRoutes[lease]?.takeIf { it.revision == status()["revision"] }?.let { NetCore.recordSuccess(it) }
    }
    @Synchronized fun end(id: Long) { selectionJobs.remove(id)?.cancel(); leases.remove(id); selectedRoutes.remove(id) }

    @Synchronized private fun setMode(value: String): Map<String, Any?> {
        require(value == SYSTEM || value == DIRECT) { "NETWORK_MODE_INVALID" }
        val c = context ?: throw IllegalStateException("NETWORK_NOT_INITIALIZED")
        check(leases.isEmpty()) { "NETWORK_BUSY" }
        check(prefs(c).edit().putString("mode", value).commit()) { "NETWORK_SAVE_FAILED" }
        NetCore.policyChanged()
        // Keep the requested preference even when Android/VPN refuses binding.
        // DIRECT failure never silently falls back to system/VPN.
        return status()
    }
    @Synchronized private fun setTransportMode(value: String): Map<String, Any?> {
        require(value in transportModes) { "NETWORK_MODE_INVALID" }
        val c = context ?: throw IllegalStateException("NETWORK_NOT_INITIALIZED")
        check(leases.isEmpty()) { "NETWORK_BUSY" }
        check(prefs(c).edit().putString("transportMode", value).commit()) { "NETWORK_SAVE_FAILED" }
        NetCore.policyChanged()
        revision++
        return status()
    }
    fun handle(method: String, arguments: Any?, result: MethodChannel.Result, owner: String): Boolean {
        if (!method.startsWith("network.")) return false
        if (method == "network.select") {
            try {
                val args = arguments as Map<*, *>
                val lease = (args["lease"] as Number).toLong()
                val uri = URL(args["url"] as String)
                val job = synchronized(this) {
                    check(leases[lease] == owner)
                    selections[owner] ?: CoroutineScope(SupervisorJob() + Dispatchers.Main).also { selections[owner] = it }
                }
                val state = status()
                check(canSelect(state))
                val running = job.launch(start = CoroutineStart.LAZY) {
                    try {
                        val selected = withContext(Dispatchers.IO) {
                            NetCore.select(state, uri) { synchronized(this@AppNetworkPolicy) { leases[lease] == owner } }
                        }
                        synchronized(this@AppNetworkPolicy) {
                            check(leases[lease] == owner) { "NETWORK_CANCELLED" }
                            selectedRoutes[lease] = selected
                        }
                        result.success(mapOf("transportId" to selected.id, "proxyPort" to selected.proxy?.port,
                            "proxyPassword" to selected.proxy?.password))
                    } catch (e: CancellationException) { result.error("NETWORK_CANCELLED", "NETWORK_CANCELLED", null) }
                    catch (e: Exception) {
                        val code = if (e.message == "NET_TLS_REJECTED" || e is javax.net.ssl.SSLException || e is SecurityException)
                            "NETWORK_TLS_REJECTED" else "NETWORK_TRANSPORT_UNAVAILABLE"
                        NetCore.transportFailure(code)
                        result.error(code, code, null)
                    } finally { synchronized(this@AppNetworkPolicy) { selectionJobs.remove(lease) } }
                }
                synchronized(this) {
                    check(leases[lease] == owner)
                    check(selectionJobs[lease] == null)
                    selectionJobs[lease] = running
                }
                running.start()
            } catch (_: Exception) { result.error("NETWORK_TRANSPORT_UNAVAILABLE", "NETWORK_TRANSPORT_UNAVAILABLE", null) }
            return true
        }
        try {
            val value: Any? = when (method) {
                "network.status" -> status()
                "network.set" -> setMode(arguments as String)
                "network.setTransport" -> setTransportMode(arguments as String)
                "network.begin" -> begin(owner)
                "network.end" -> { end((arguments as Number).toLong()); null }
                "network.success" -> {
                    val id = (arguments as Number).toLong()
                    synchronized(this) { if (leases[id] == owner) recordSuccess(id) }
                    null
                }
                "network.failure" -> {
                    val args = arguments as Map<*, *>
                    val id = (args["lease"] as Number).toLong()
                    val code = args["code"] as String
                    synchronized(this) {
                        if (leases[id] == owner && code in setOf("CONNECT_FAILED", "TLS_REJECTED", "REQUEST_FAILED"))
                            NetCore.transportFailure(code)
                    }
                    null
                }
                "network.cancelSelection" -> { synchronized(this) {
                    val lease = (arguments as Number).toLong()
                    if (leases[lease] == owner) selectionJobs[lease]?.cancel()
                }; null }
                else -> { result.notImplemented(); return true }
            }
            result.success(value)
        } catch (e: Exception) {
            val code = e.message?.takeIf { it.matches(Regex("NETWORK_[A-Z_]{1,48}")) } ?: "NETWORK_UNAVAILABLE"
            result.error(code, code, null)
        }
        return true
    }
}
