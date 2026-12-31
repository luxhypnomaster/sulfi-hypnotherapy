package ru.sulfi.sulfi_hypnotherapy.net

import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import javax.net.ssl.SSLHandshakeException

class NetSearchTest {
    private val order = listOf("HTTPS", "IROH")

    @Test fun prefersFirstAvailableAndBackoffSequence() = runBlocking {
        val attempts = mutableListOf<String>()
        val winner = NetSearch.race(order, 25, 1, { true }, { true }) {
            attempts.add(it)
            null
        }
        assertEquals("HTTPS", winner?.first)
        assertEquals(listOf("HTTPS"), attempts)
        assertEquals(listOf(5, 10, 20, 30, 60, 60), (0..5).map(NetSearch::backoffSeconds))
    }

    @Test fun alternativeDoesNotCancelSlowFirstBeforeSuccess() = runBlocking {
        var firstRunning = false
        val winner = NetSearch.race(order, 10, 1, { true }, { true }) {
            if (it == "HTTPS") {
                firstRunning = true
                try { delay(1000); null } finally { firstRunning = false }
            } else {
                assertTrue(firstRunning)
                1234
            }
        }
        assertEquals("IROH" to 1234, winner)
        assertFalse(firstRunning)
    }

    @Test fun bothFailThenRecoverInSameSearch() = runBlocking {
        var slept = 0L
        val attempts = mutableListOf<String>()
        val winner = withTimeout(2000) {
            NetSearch.find({ NetSearch.Network(9, true) }, { order }, { true }, {},
                alternateDelay = 1, poll = 1000, jitter = { 0 }, sleep = { slept += it }) {
                attempts.add(it)
                if (it == "IROH" && slept >= 5000) 1234 else error("unavailable")
            }
        }
        assertEquals(NetSearch.Selection("IROH", 1234, 9), winner)
        assertEquals(5000L, slept)
        assertEquals(4, attempts.size)
    }

    @Test fun systemOfflineDemandSurvivesUntilNewNetwork() = runBlocking {
        var ready = false
        var waits = 0
        val winner = withTimeout(1000) {
            NetSearch.find({ NetSearch.Network(if (ready) 2 else 1, ready) },
                { order }, { true }, {},
                alternateDelay = 10, poll = 1, jitter = { 0 },
                sleep = { waits++; ready = true }) {
                assertTrue(ready)
                null
            }
        }
        assertEquals(1, waits)
        assertEquals(NetSearch.Selection("HTTPS", null, 2), winner)
    }

    @Test fun timeoutAndNetworkChangeCancelOnlyProbe() = runBlocking {
        assertNull(withTimeout(1000) {
            NetSearch.race(order, 1, 1, { true }, { true }) {
                withTimeout(5) { delay(1000); null }
            }
        })
        var changed = false
        var closed = false
        assertNull(NetSearch.race(order, 10, 1, { true }, { !changed }) {
            changed = true
            try { delay(1000); null } finally { closed = true }
        })
        assertTrue(closed)
    }

    @Test fun cancelsWhenDemandEndsAndTlsRejectionIsTerminal() = runBlocking {
        var needed = true
        var closed = false
        try {
            NetSearch.race(order, 50, 1, { needed }, { true }) {
                needed = false
                try { delay(1000); null } finally { closed = true }
            }
            fail("cancel expected")
        } catch (e: IllegalStateException) { assertEquals("NETWORK_CANCELLED", e.message) }
        assertTrue(closed)
        var alternative = false
        try {
            NetSearch.race(order, 100, 1, { true }, { true }) {
                if (it == "HTTPS") throw SSLHandshakeException("rejected")
                alternative = true
                1234
            }
            fail("TLS denial must stop discovery")
        } catch (e: IllegalStateException) { assertEquals("NET_TLS_REJECTED", e.message) }
        assertFalse(alternative)
    }
}
