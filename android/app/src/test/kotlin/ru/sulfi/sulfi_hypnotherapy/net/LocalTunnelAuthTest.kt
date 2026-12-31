package ru.sulfi.sulfi_hypnotherapy.net

import org.junit.Assert.*
import org.junit.Test

class LocalTunnelAuthTest {
    @Test fun onlySingleMatchingProxyCredentialIsAccepted() {
        val prefix = "CONNECT example.test:443 HTTP/1.1\r\n"
        val expected = "Basic fixture"
        assertTrue(LocalTunnelAuth.matches(prefix + "proxy-authorization: $expected\r\n\r\n", expected))
        assertFalse(LocalTunnelAuth.matches(prefix + "\r\n", expected))
        assertFalse(LocalTunnelAuth.matches(prefix + "Authorization: $expected\r\n\r\n", expected))
        assertFalse(LocalTunnelAuth.matches(prefix + "Proxy-Authorization: Basic other\r\n\r\n", expected))
        assertFalse(LocalTunnelAuth.matches(prefix + "Proxy-Authorization: $expected\r\nProxy-Authorization: $expected\r\n\r\n", expected))
    }
}
