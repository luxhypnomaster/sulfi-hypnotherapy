package alchemist.iam

import com.android.keyattestation.verifier.*
import com.android.keyattestation.verifier.challengecheckers.ChallengeMatcher
import com.google.gson.Gson
import com.google.protobuf.ByteString
import java.io.ByteArrayInputStream
import java.math.BigInteger
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.time.Instant
import java.util.Base64

// Local server-only adapter to the pinned Google verifier. No custom path
// validation, no permissive root fallback, no printing certificate contents.
data class AttestationRequest(val certificates: List<String>, val expectedNonce: String, val revokedSerials: List<String>)
object AttestationCli {
 private val gson = Gson()
 private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
 private fun url(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
 private fun num(n: Long) = BigInteger.valueOf(n)
 internal fun verifyEvidence(request: AttestationRequest, instant: Instant): Map<String, Any> {
  require(request.certificates.size in 3..8)
  require(request.revokedSerials.size <= 50000)
  require(request.revokedSerials.all { it.matches(Regex("[a-f1-9][a-f0-9]{0,127}")) })
  val nonce = Base64.getUrlDecoder().decode(request.expectedNonce)
  require(nonce.isNotEmpty() && nonce.size <= 128 && url(nonce) == request.expectedNonce)
  val factory = CertificateFactory.getInstance("X.509")
  val chain = request.certificates.map {
   val der = Base64.getDecoder().decode(it)
   require(der.size in 1..12288 && Base64.getEncoder().encodeToString(der) == it)
   val input = ByteArrayInputStream(der)
   val cert = factory.generateCertificate(input) as X509Certificate
   require(input.available() == 0 && cert.encoded.contentEquals(der))
   cert
  }
  val revoked = request.revokedSerials.toSet()
  require(chain.none { it.serialNumber.toString(16) in revoked })
  var description: KeyDescription? = null
  val hook = object : LogHook {
   override fun createRequestLog() = object : VerifyRequestLog {
    override fun logKeyDescription(keyDescription: KeyDescription) { description = keyDescription }
   }
  }
  val verifier = Verifier(GoogleTrustAnchors, { revoked }, { instant },
   constraintConfig = ConstraintConfig(attestationApplicationId = AttestationApplicationIdConstraint.STRICT))
  val result = verifier.verify(chain, ChallengeMatcher(ByteString.copyFrom(nonce)), log = hook)
  require(result is VerificationResult.Success)
  val desc = requireNotNull(description)
  require(result.challenge.toByteArray().contentEquals(nonce))
  require(result.securityLevel == SecurityLevel.TRUSTED_ENVIRONMENT || result.securityLevel == SecurityLevel.STRONG_BOX)
  require(result.verifiedBootState == VerifiedBootState.VERIFIED && result.deviceLocked)
  val hw = desc.hardwareEnforced
  require(hw.origin == Origin.GENERATED && hw.algorithms == num(3) && hw.ecCurve == num(1) && hw.keySize == num(256))
  require(hw.purposes?.contains(num(2)) == true && hw.purposes!!.all { it == num(2) || it == num(3) })
  require(hw.digests?.contains(num(4)) == true)
  // Strict single-app/single-signer enrollment. No unknown-package fallback,
  // shared UID or ambiguous multiple-signature proof in this MVP.
  val app = requireNotNull(desc.softwareEnforced.attestationApplicationId)
  val pkg = app.packages.single()
  val signature = app.signatures.single().toByteArray()
  // A provider fixture can validly attest version 0. Evidence extraction
  // is not application admission; Node policy requires positive approved version.
  require(signature.size == 32 && pkg.version.signum() >= 0)
  return mapOf("status" to "VERIFIED","challenge" to url(result.challenge.toByteArray()),
   "spki" to url(result.publicKey.encoded),"securityLevel" to result.securityLevel.name,
   "verifiedBootState" to result.verifiedBootState.name,"deviceLocked" to result.deviceLocked,
   "packageName" to pkg.name,"signerSha256" to hex(signature),"versionCode" to pkg.version.toString())
 }
 @JvmStatic fun main(args: Array<String>) {
  try {
   require(args.isEmpty())
   val bytes = System.`in`.readNBytes(2*1024*1024+1)
   require(bytes.size <= 2*1024*1024)
   val request = gson.fromJson(bytes.toString(Charsets.UTF_8), AttestationRequest::class.java)
   require(Base64.getUrlDecoder().decode(request.expectedNonce).size == 32)
   println(gson.toJson(verifyEvidence(request,Instant.now())))
  } catch (_: Exception) {
   // No certificate data, device identifiers or exception text in stdout/stderr.
   println("{\"status\":\"DENIED\"}")
  }
 }
}
