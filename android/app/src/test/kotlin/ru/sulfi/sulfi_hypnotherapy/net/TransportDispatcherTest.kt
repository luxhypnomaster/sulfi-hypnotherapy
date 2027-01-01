package ru.sulfi.sulfi_hypnotherapy.net

import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import java.net.URL
import javax.net.ssl.SSLHandshakeException

class TransportDispatcherTest {
    private val url = URL(NetOrigin.ORIGIN)
    private fun state(mode: String, revision: Long = 1) = mapOf<String, Any?>(
        "transportMode" to mode, "revision" to revision, "ready" to true)
    private class Fake(override val id: String, private val route: LocalProxy) : TransportModule {
        var opens = 0
        var retired = 0
        override suspend fun open(origin: URL): LocalProxy { opens++; return route }
        override fun policyChanged() { retired++ }
    }

    @Test fun thirdModuleSelectedViaProductionRegistryAndRemembered() = runBlocking {
        var current = state("AUTO")
        var tick = 100L
        val second = Fake("IROH", LocalProxy(1234, "test"))
        val third = Fake("THIRD", LocalProxy(5678, "test"))
        val attempts = mutableListOf<Int?>()
        val core = TransportDispatcher(listOf(HttpsTransport, second, third), { current }, { tick },
            { proxy ->
                attempts.add(proxy?.port)
                if (proxy?.port != 5678) error("not ready")
            }, alternateDelay = 15)
        val chosen = withTimeout(2000) { core.select(current, url) { true } }
        assertEquals("THIRD", chosen.id)
        assertEquals(5678, chosen.proxy?.port)
        assertEquals(listOf("HTTPS", "IROH", "THIRD"), core.diagnostics()["availableTransports"])
        assertEquals("THIRD", core.diagnostics()["lastSuccessfulTransport"])
        assertEquals("SELECTED", core.diagnostics()["transportSelectionResult"])
        attempts.clear()
        assertEquals("THIRD", core.select(current, url) { true }.id)
        assertTrue(attempts.isEmpty())
        core.transportFailure("REQUEST_FAILED")
        assertEquals("THIRD", core.select(current, url) { true }.id)
        assertEquals(listOf(5678), attempts)
        attempts.clear()
        current = state("AUTO", 2)
        assertEquals("THIRD", core.select(current, url) { true }.id)
        assertNull(attempts.first())
        core.policyChanged()
        assertEquals(1, third.retired)
        assertEquals(1, second.retired)
        tick++
    }

    @Test fun missingIrohFailsClosedAndHttpsStillWorks() = runBlocking {
        var current = state("HTTPS_ONLY")
        var probed = 0
        val core = TransportDispatcher(listOf(HttpsTransport), { current }, { 100L },
            { assertNull(it); probed++ }, alternateDelay = 1)
        val direct = core.select(current, url) { true }
        assertEquals("HTTPS", direct.id)
        assertNull(direct.proxy)
        assertEquals(0, probed)
        core.recordSuccess(direct)
        assertEquals("HTTPS", core.diagnostics()["lastSuccessfulTransport"])
        current = state("IROH_ONLY", 2)
        try {
            core.select(current, url) { true }
            fail("unavailable forced module must not fall back")
        } catch (e: IllegalStateException) { assertEquals("NETWORK_TRANSPORT_UNAVAILABLE", e.message) }
        assertEquals("MODULE_NOT_INCLUDED", core.diagnostics()["transportSelectionResult"])
        assertEquals(0, probed)
        current = state("AUTO", 3)
        assertEquals("HTTPS", core.select(current, url) { true }.id)
        assertEquals(1, probed)
    }

    @Test fun invalidAlternateRouteCannotBecomeDirectHttps() = runBlocking {
        val current = state("THIRD_ONLY")
        val invalid = object : TransportModule {
            override val id = "THIRD"
            override suspend fun open(origin: URL): LocalProxy? = null
        }
        val core = TransportDispatcher(listOf(HttpsTransport, invalid), { current }, { 100L },
            { fail("must not probe a mismatched route") })
        try {
            core.select(current, url) { true }
            fail("must reject direct fallback")
        } catch (e: IllegalStateException) { assertEquals("NET_ROUTE_INVALID", e.message) }
    }

    @Test fun tlsRejectionDoesNotSelectThirdTransport() = runBlocking {
        val current = state("AUTO")
        val third = Fake("THIRD", LocalProxy(5678, "test"))
        val core = TransportDispatcher(listOf(HttpsTransport, third), { current }, { 100L },
            { throw SSLHandshakeException("rejected") }, alternateDelay = 100)
        try {
            core.select(current, url) { true }
            fail("TLS denial must not fall back")
        } catch (e: IllegalStateException) { assertEquals("NET_TLS_REJECTED", e.message) }
        assertEquals(0, third.opens)
    }

    @Test fun compiledRegistryMatchesActualFfiClasspath() {
        val optional = BuiltTransportModules.optional { error("must not initialize Android or endpoint") }
        val present = runCatching { Class.forName("computer.iroh.Endpoint", false, javaClass.classLoader) }.isSuccess
        assertEquals(present, optional.any { it.id == "IROH" })
        assertEquals(if (present) listOf("IROH") else emptyList<String>(), optional.map { it.id })
    }
}
