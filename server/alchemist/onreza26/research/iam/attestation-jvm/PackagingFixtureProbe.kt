package alchemist.iam

import com.android.keyattestation.verifier.KeyDescription
import java.io.ByteArrayInputStream
import java.nio.file.Files
import java.nio.file.Path
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Base64

// TEST ONLY. Never put this class or a historical-time input in runtime jar.
object PackagingFixtureProbe {
 @JvmStatic fun main(args: Array<String>) {
  require(args.size == 1)
  val pem = Files.readString(Path.of(args[0]))
  val factory = CertificateFactory.getInstance("X.509")
  val certs = factory.generateCertificates(ByteArrayInputStream(pem.toByteArray())).map { it as X509Certificate }
  val desc = requireNotNull(KeyDescription.parseFrom(certs.first()))
  val nonce = Base64.getUrlEncoder().withoutPadding().encodeToString(desc.attestationChallenge.toByteArray())
  val intermediate = certs[1]
  val instant = intermediate.notBefore.toInstant().plusMillis((intermediate.notAfter.time-intermediate.notBefore.time)/2)
  val req = AttestationRequest(certs.map { Base64.getEncoder().encodeToString(it.encoded) },nonce,emptyList())
  check(AttestationCli.verifyEvidence(req,instant)["status"] == "VERIFIED")
  check(runCatching { AttestationCli.verifyEvidence(req.copy(expectedNonce="AA"),instant) }.isFailure)
  check(runCatching { AttestationCli.verifyEvidence(req.copy(revokedSerials=listOf(intermediate.serialNumber.toString(16))),instant) }.isFailure)
  println("FIXTURE_PASS")
 }
}
