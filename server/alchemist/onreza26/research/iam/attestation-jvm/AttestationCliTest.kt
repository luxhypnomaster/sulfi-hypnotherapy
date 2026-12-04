package alchemist.iam

import com.android.keyattestation.verifier.KeyDescription
import java.io.ByteArrayInputStream
import java.nio.file.Files
import java.nio.file.Path
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.time.Instant
import java.util.Base64
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails

class AttestationCliTest {
 @Test fun invalidChainDenied() {
  assertFails { AttestationCli.verifyEvidence(AttestationRequest(listOf("AA==","AQ==","Ag=="),"AQ",emptyList()),Instant.now()) }
 }
 @Test fun officialHardwareFixtureVerifiesAndWrongChallengeOrRevocationFails() {
  val pem = Files.readString(Path.of("testdata/tegu/sdk36/TEE_EC_2026_ROOT.pem"))
  val factory = CertificateFactory.getInstance("X.509")
  val certs = factory.generateCertificates(ByteArrayInputStream(pem.toByteArray())).map { it as X509Certificate }
  val desc = requireNotNull(KeyDescription.parseFrom(certs.first()))
  val nonce = Base64.getUrlEncoder().withoutPadding().encodeToString(desc.attestationChallenge.toByteArray())
  val intermediate = certs[1]
  val instant = intermediate.notBefore.toInstant().plusMillis((intermediate.notAfter.time-intermediate.notBefore.time)/2)
  val req = AttestationRequest(certs.map { Base64.getEncoder().encodeToString(it.encoded) },nonce,emptyList())
  val result = AttestationCli.verifyEvidence(req,instant)
  assertEquals("VERIFIED",result["status"])
  assertEquals(nonce,result["challenge"])
  assertEquals("0",result["versionCode"]) // official fixture is not an approved product
  assertFails { AttestationCli.verifyEvidence(req.copy(expectedNonce="AA"),instant) }
  assertFails { AttestationCli.verifyEvidence(req.copy(revokedSerials=listOf(intermediate.serialNumber.toString(16))),instant) }
 }
}
