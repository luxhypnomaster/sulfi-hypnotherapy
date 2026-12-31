package ru.sulfi.sulfi_hypnotherapy.net

import java.security.MessageDigest

internal object LocalTunnelAuth {
    fun matches(header: String, expected: String): Boolean {
        val supplied = header.split("\r\n").drop(1)
            .filter { it.substringBefore(':').equals("Proxy-Authorization", ignoreCase = true) }
            .map { it.substringAfter(':').trim() }
        return supplied.size == 1 &&
            MessageDigest.isEqual(supplied.single().toByteArray(), expected.toByteArray())
    }
}
