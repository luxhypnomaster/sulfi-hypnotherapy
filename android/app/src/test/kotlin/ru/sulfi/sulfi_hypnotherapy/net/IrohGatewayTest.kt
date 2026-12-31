package ru.sulfi.sulfi_hypnotherapy.net

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class IrohGatewayTest {
    private val id = "523c7996bad77424e96786cf7a7205115337a5b4565cd25506a0f297b191a5ea"
    private fun config() = JSONObject()
        .put("version", 1).put("endpointId", id)
        .put("environment", "staging").put("origin", IrohGateway.ORIGIN)
        .put("alpn", "alchemic/https/1").put("generation", 2L)
        .put("validUntil", 200L).put("revocationPolicy", "SIGNED_APK_REPLACEMENT")
        .put("discovery", JSONObject().put("mode", "IROH_N0_DEFAULT"))

    @Test fun signedArtifactContract() {
        val gateway = IrohGateway.parse(config(), 100L)
        assertEquals(id, gateway.id)
        gateway.validateReplacement(2L, id)
        gateway.validateReplacement(1L, "a".repeat(64))
    }

    @Test fun rejectsWrongTrustAndRollback() {
        for ((key, value) in listOf(
            "environment" to "production", "origin" to "http://example.test",
            "alpn" to "other", "validUntil" to 99L, "version" to 2,
            "endpointId" to "broken", "generation" to 0
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                IrohGateway.parse(config().put(key, value), 100L)
            }
        }
        val gateway = IrohGateway.parse(config(), 100L)
        assertThrows(IllegalArgumentException::class.java) { gateway.validateReplacement(3, id) }
        assertThrows(IllegalArgumentException::class.java) { gateway.validateReplacement(2, "a".repeat(64)) }
    }
}
