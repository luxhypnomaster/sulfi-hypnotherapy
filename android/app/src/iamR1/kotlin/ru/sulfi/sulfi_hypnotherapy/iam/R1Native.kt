package ru.sulfi.sulfi_hypnotherapy.iam

import android.app.Activity
import android.content.Context
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import ru.sulfi.sulfi_hypnotherapy.transfer.TransferPlatform
import java.io.File
import java.io.RandomAccessFile
import java.net.URL
import ru.sulfi.sulfi_hypnotherapy.net.NativeTunnelHttp
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.runBlocking
import ru.sulfi.sulfi_hypnotherapy.AppNetworkPolicy
import ru.sulfi.sulfi_hypnotherapy.net.NetCore

/** Opt-in R1 credential coordinator. One executor for both Flutter engines.
 * Only short-lived access tokens and one-use proofs cross the native channel.
 * No automatic re-enrollment on denied/unknown resume.
 */
object R1Native {
    private const val host = "https://protocol22-staging-protokol22.onreza.app"
    private const val channel = "ru.sulfi/iam_r1"
    private val executor = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val generation = AtomicLong()
    private val gate = Any()
    @Volatile private var credentialCancel: CancellationSignal? = null
    private var current: JSONObject? = null
    private val id = Regex("^[A-Za-z0-9_-]{1,128}$")
    private val hashPattern = Regex("^[a-f0-9]{64}$")
    private class Fault(val code: String) : Exception()
    private fun demand(ok: Boolean, code: String = "IAM_R1_PROOF_INVALID") {
        if (!ok) throw Fault(code)
    }
    private fun now() = System.currentTimeMillis() / 1000
    private fun bytes(s: String) = s.toByteArray(Charsets.UTF_8)
    private fun sha(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b)
    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun url(b: ByteArray) = Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    private fun decode(s: String) = Base64.decode(s, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    private fun opaque(s: String): ByteArray = decode(s).also { demand(it.size == 32 && url(it) == s) }
    private fun obj(vararg pairs: Pair<String, Any?>) = JSONObject().apply {
        pairs.forEach { (k,v) -> put(k,v ?: JSONObject.NULL) }
    }
    private fun array(values: List<Any?>) = JSONArray().apply {
        values.forEach { put(it ?: JSONObject.NULL) }
    }.toString()
    private fun jwt(token: String): JSONObject {
        val parts = token.split('.')
        demand(parts.size == 3 && token.length <= 16384 && parts.all { it.matches(Regex("^[A-Za-z0-9_-]+$")) })
        return JSONObject(String(decode(parts[1]), Charsets.UTF_8))
    }
    private data class Binding(val owner: String, val product: String, val endpoint: String,
        val environment: String, val audience: String, val googleAudience: String, val minValidity: Long, val workerEpoch: String? = null)
    private fun binding(c: Context, m: Map<*, *>, workerEpoch: String?, opening: Boolean = false): Binding {
        val b = Binding(m["owner"] as String,m["product"] as String,m["scopeEndpoint"] as String,
            m["environment"] as String,m["audience"] as String,m["googleAudience"] as String,
            (m["minValidityMs"] as? Number)?.toLong() ?: 0,workerEpoch)
        val actual = when(c.packageName) {
            "com.alchemic.master" -> "MASTER"
            "com.alchemic.client" -> "CLIENT"
            else -> throw Fault("IAM_R1_PRODUCT_REQUIRED")
        }
        demand((b.owner.matches(hashPattern) || opening && b.owner.isEmpty()) && b.product == actual &&
            b.endpoint == host &&
            b.environment.matches(id) && b.audience.matches(id) &&
            b.googleAudience.matches(Regex("^[A-Za-z0-9_-]+\\.apps\\.googleusercontent\\.com$")) &&
            b.minValidity in 0..140000,"IAM_R1_CONFIG_REQUIRED")
        return b
    }
    private fun checkFence(c: Context, b: Binding, g: Long, worker: Boolean) {
        demand(generation.get() == g,"ACCOUNT_CHANGED")
        if (worker) {
            val lease = TransferPlatform.lease(c)
            demand(lease!=null && lease.optBoolean("r1") && lease.optString("ownerBinding")==b.owner &&
                lease.optString("endpoint")==b.endpoint && b.workerEpoch!=null &&
                lease.optString("epoch")==b.workerEpoch,"ACCOUNT_CHANGED")
            val network=c.getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
            demand(network.activeNetwork!=null,"WAITING_NETWORK")
            demand(lease!!.optString("networkPolicy")!="unmetered" || !network.isActiveNetworkMetered,"WAITING_POLICY")
        }
    }

    private class Store(c: Context) {
        private val dir = File(c.noBackupFilesDir,"iam-r1")
        private val data = AtomicFile(File(dir,"state.aesgcm"))
        private val alias = "sulfi.iam.r1.state"
        private val aad = bytes("P22_R1_STATE_V1:"+c.packageName)
        fun <T> exclusive(block: () -> T): T {
            check(dir.exists() || dir.mkdirs())
            RandomAccessFile(File(dir,"state.lock"),"rw").use { f -> f.channel.lock().use { return block() } }
        }
        private fun key(): SecretKey {
            val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (ks.getKey(alias,null) as? SecretKey)?.let { return it }
            return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").apply {
                init(KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true).build())
            }.generateKey()
        }
        fun load(): JSONObject? {
            if (!data.baseFile.exists() && !File(data.baseFile.path+".bak").exists()) return null
            try {
                demand(data.baseFile.length()<=65536 && File(data.baseFile.path+".bak").length()<=65536)
                val enc = data.openRead().use { it.readBytes() }
                demand(enc.size in 29..65536)
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE,key(),GCMParameterSpec(128,enc.copyOfRange(0,12)))
                cipher.updateAAD(aad)
                return JSONObject(String(cipher.doFinal(enc.copyOfRange(12,enc.size)),Charsets.UTF_8)).also {
                    demand(it.getInt("version")==1)
                }
            } catch (_: Exception) { throw Fault("IAM_R1_SECURE_STORAGE_UNREADABLE") }
        }
        fun save(state: JSONObject) {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE,key()); cipher.updateAAD(aad)
            val enc = cipher.iv + cipher.doFinal(bytes(state.toString()))
            val out = data.startWrite()
            try { out.write(enc); out.fd.sync(); data.finishWrite(out) }
            catch(e: Exception) { data.failWrite(out); throw e }
        }
    }
    private fun keys() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun alias(iid: String): String {
        demand(iid.matches(id)); return "sulfi.iam.r1.ec."+iid
    }
    private fun registerKey(iid: String, challenge: ByteArray) {
        demand(!keys().containsAlias(alias(iid)),"IAM_R1_KEY_EXISTS")
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC,"AndroidKeyStore").apply {
            initialize(KeyGenParameterSpec.Builder(alias(iid),KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256).setAttestationChallenge(challenge).build())
        }.generateKeyPair()
    }
    private fun sign(iid: String, transcript: List<Any?>): String {
        val privateKey = keys().getKey(alias(iid),null) as? PrivateKey ?: throw Fault("IAM_R1_KEY_UNAVAILABLE")
        return url(Signature.getInstance("SHA256withECDSA").run {
            initSign(privateKey); update(bytes(array(transcript))); sign()
        })
    }
    private fun post(path: String, body: JSONObject, bearer: String? = null): JSONObject {
        demand(path in setOf("enroll/challenge","enroll/complete","resume/challenge","resume/complete","session/logout"))
        val state = AppNetworkPolicy.begin()
        val lease = state["lease"] as Long
        try {
        val url = URL(host+"/_iam/r1/"+path)
        val expectedGeneration = generation.get()
        val route = runBlocking { AppNetworkPolicy.selectNative(state, url) { generation.get() == expectedGeneration } }
        val proxy = route.proxy
        val payload=bytes(body.toString()); demand(payload.size<=128*1024)
        try {
            if (proxy != null) {
                val request = okhttp3.Request.Builder().url(url)
                    .header("Cache-Control", "no-store").header("Connection", "close")
                    .post(NativeTunnelHttp.jsonMutation(payload))
                if (bearer != null) request.header("Authorization", "Bearer "+bearer)
                return NativeTunnelHttp.call(proxy.port, proxy.password, request.build()).execute().use {
                    if (it.code in 200..299) AppNetworkPolicy.recordSuccess(lease)
                    decodePost(path, it.code, it.body?.byteStream())
                }
            }
            val conn = url.openConnection() as HttpsURLConnection
            try {
                conn.instanceFollowRedirects=false; conn.requestMethod="POST"
                conn.connectTimeout=30000; conn.readTimeout=120000; conn.doOutput=true; conn.useCaches=false
                conn.setRequestProperty("Content-Type","application/json")
                conn.setRequestProperty("Cache-Control","no-store")
                conn.setRequestProperty("Connection","close")
                if(bearer!=null)conn.setRequestProperty("Authorization","Bearer "+bearer)
                conn.setFixedLengthStreamingMode(payload.size)
                conn.outputStream.use { it.write(payload) }
                val status=conn.responseCode
                if (status in 200..299) AppNetworkPolicy.recordSuccess(lease)
                return decodePost(path,status,if(status==200)conn.inputStream else conn.errorStream)
            } finally { conn.disconnect() }
        } catch (e: java.io.IOException) {
            NetCore.transportFailure(if(e is javax.net.ssl.SSLException) "TLS_REJECTED" else "REQUEST_FAILED")
            throw e
        }
        } finally { AppNetworkPolicy.end(lease) }
    }
    private fun decodePost(path: String, status: Int, input: java.io.InputStream?): JSONObject {
            if(status!=200){
                val error=try{input?.use{input->
                    val out=java.io.ByteArrayOutputStream();val buf=ByteArray(1024)
                    while(true){val n=input.read(buf);if(n<0)break;demand(out.size()+n<=8192);out.write(buf,0,n)}
                    JSONObject(String(out.toByteArray(),Charsets.UTF_8)).optString("error")
                }}catch(_:Exception){null}
                // Preserve only bounded machine codes; never show raw bodies.
                if(path.startsWith("resume/")&&((status==401&&error=="IAM_RESUME_DENIED")||
                    (status==403&&error in setOf("IAM_EXTERNAL_GRANT_DENIED","SESSION_REVOKED"))))throw Fault(error!!)
                if(status==409 && error=="IAM_ENROLLMENT_PENDING")throw Fault(error)
                if(path=="enroll/challenge" && status==409 && error=="IAM_EFFECT_BUSY")throw Fault(error)
                if(status==404)throw Fault("IAM_R1_ROUTE_NOT_AVAILABLE")
                if(status==503 && error=="IAM_R1_NOT_ADMITTED")throw Fault(error)
                throw Fault(if(status in 401..403) "IAM_R1_DENIED" else "IAM_R1_UNAVAILABLE")
            }
            val reply=checkNotNull(input).use { input ->
                val out=java.io.ByteArrayOutputStream(); val buf=ByteArray(4096)
                while(true){val n=input.read(buf);if(n<0)break;demand(out.size()+n<=131072);out.write(buf,0,n)}
                out.toByteArray()
            }
            return JSONObject(String(reply,Charsets.UTF_8))
    }
    private fun challenge(q: JSONObject,b: Binding,ttl: Long) {
        demand(q.getString("environment")==b.environment && q.getString("audience")==b.audience)
        opaque(q.getString("challengeId")); opaque(q.getString("nonce"))
        val created=q.getLong("createdAt");val expires=q.getLong("expiresAt")
        demand(created>=0 && created<=now()+60 && expires>now() && expires>created && expires-created<=ttl)
    }
    private fun fields(q: JSONObject,vararg names: String): List<Any?> =
        names.map { demand(q.has(it)); if(q.isNull(it)) null else q.get(it) }
    private fun derived(label: String,t: List<Any?>) = url(sha(bytes(array(listOf(label)+t))))
    private fun ownerFor(b: Binding,sub: String): String {
        demand(sub.matches(id))
        val scope="account:"+hex(sha(bytes("alchemist:"+b.endpoint+":"+sub)))
        return hex(sha(bytes(b.endpoint+"|"+scope)))
    }
    private fun checkGoogle(token: String,b: Binding,nonce: String) {
        // Local account fence only. Google signature and claims are independently
        // verified by the server before issuance of R1 authority.
        val q=jwt(token);val sub=q.getString("sub")
        demand(sub.matches(id) && q.getString("aud")==b.googleAudience && q.getString("nonce")==nonce &&
            q.getLong("exp")>now() && q.getBoolean("email_verified"))
        // An empty owner is permitted only during foreground first enrollment.
        // This is a local routing hint, never a verified identity or grant.
        demand(b.owner.isEmpty() || ownerFor(b,sub)==b.owner,"ACCOUNT_CHANGED")
    }
    private fun google(activity: Activity?,b: Binding,nonce: String,g: Long,knownAccount: Boolean = false): String {
        if(knownAccount)demand(b.owner.matches(hashPattern),"ACCOUNT_CHANGED")
        val a=activity ?: throw Fault("IAM_R1_INTERACTIVE_REQUIRED")
        val latch=CountDownLatch(1);var token: String?=null
        var failure="IAM_R1_GOOGLE_UNAVAILABLE"
        val cancel=CancellationSignal()
        synchronized(gate){demand(generation.get()==g,"ACCOUNT_CHANGED");credentialCancel=cancel}
        main.post {
            try {
                demand(!a.isFinishing && !a.isDestroyed && generation.get()==g,"ACCOUNT_CHANGED")
                val option=GetGoogleIdOption.Builder().setServerClientId(b.googleAudience)
                    .setFilterByAuthorizedAccounts(knownAccount).setAutoSelectEnabled(knownAccount).setNonce(nonce).build()
                val request=GetCredentialRequest.Builder().addCredentialOption(option).build()
                CredentialManager.create(a).getCredentialAsync(a,request,cancel,Executor{main.post(it)},
                    object: CredentialManagerCallback<GetCredentialResponse,GetCredentialException>{
                        override fun onResult(result: GetCredentialResponse){
                            try {
                                val c=result.credential
                                if(c is CustomCredential && c.type==GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL)
                                    token=GoogleIdTokenCredential.createFrom(c.data).idToken
                            }catch(_:Exception){}finally{latch.countDown()}
                        }
                        override fun onError(e: GetCredentialException){
                            failure=if(e is GetCredentialCancellationException)
                                "IAM_R1_GOOGLE_CANCELED" else "IAM_R1_GOOGLE_UNAVAILABLE"
                            latch.countDown()
                        }
                    })
            }catch(_:Exception){latch.countDown()}
        }
        try {
            if(!latch.await(100,TimeUnit.SECONDS)){cancel.cancel();throw Fault("IAM_R1_GOOGLE_TIMEOUT")}
            demand(generation.get()==g,"ACCOUNT_CHANGED")
            return token?.also{checkGoogle(it,b,nonce)} ?: throw Fault(failure)
        } finally { synchronized(gate){if(credentialCancel===cancel)credentialCancel=null} }
    }
    private fun result(q: JSONObject,b: Binding,iid: String,uid: String?=null): JSONObject {
        val token=q.getString("token");val t=jwt(token);val actualUid=q.getString("uid")
        val exp=q.getLong("expiresAt")
        demand(token.length<=4096 && actualUid.matches(id) && (uid==null || uid==actualUid) &&
            q.getString("installationId")==iid && q.getString("product")==b.product &&
            t.getString("sub")==actualUid && t.getString("iid")==iid && t.getString("product")==b.product &&
            t.getString("kind")=="iam-r1-session" && t.getString("iss")=="urn:alchemist:p22:iam-r1:"+b.environment &&
            t.getString("aud")=="protocol22-iam-r1:"+b.environment && t.getString("sid").matches(id) &&
            t.getLong("exp")*1000==exp && exp>System.currentTimeMillis()+b.minValidity &&
            exp<=System.currentTimeMillis()+301000)
        val result=obj("token" to token,"uid" to actualUid,"installationId" to iid,"product" to b.product,"expiresAt" to exp)
        q.optJSONObject("identity")?.let { identity ->
            val sub=identity.getString("subject");val role=identity.getString("role")
            demand(ownerFor(b,sub)==b.owner && role in setOf("OWNER","ADMIN","EDITOR","CLIENT") &&
                (b.product!="CLIENT" || role=="CLIENT"),"IAM_R1_IDENTITY_MISMATCH")
            result.put("subject",sub).put("role",role)
        }
        return result
    }
    private fun bindStored(state: JSONObject,b: Binding) {
        demand(state.getString("product")==b.product && state.getString("environment")==b.environment &&
            state.getString("audience")==b.audience && state.getString("endpoint")==b.endpoint,"ACCOUNT_CHANGED")
    }
    private fun active(state: JSONObject,b: Binding): JSONObject {
        bindStored(state,b)
        return (state.optJSONObject("family") ?: throw Fault("IAM_R1_INTERACTIVE_REQUIRED")).also {
            demand(it.getString("owner")==b.owner,"ACCOUNT_CHANGED")
        }
    }
    private fun resume(c: Context,b: Binding,g: Long,worker: Boolean,state: JSONObject,f: JSONObject): JSONObject {
        val iid=state.getString("iid");val family=f.getString("familyId");val secret=f.getString("secret")
        opaque(family);opaque(secret)
        checkFence(c,b,g,worker)
        val q=post("resume/challenge",obj("familyId" to family,"secret" to secret))
        challenge(q,b,120)
        demand(q.getString("purpose")=="P22_RESUME_V1" && q.getString("iid")==iid &&
            q.getString("familyId")==family && q.getString("product")==b.product &&
            q.getString("uid").matches(id) && (!f.has("uid")||f.getString("uid")==q.getString("uid")) &&
            q.getLong("keyVersion")>=1)
        val transcript=listOf("P22_RESUME_V1")+fields(q,"environment","audience","challengeId","nonce","uid","iid","product","familyId","keyVersion","createdAt","expiresAt")
        checkFence(c,b,g,worker)
        return result(post("resume/complete",obj("familyId" to family,"challengeId" to q.getString("challengeId"),
            "secret" to secret,"signature" to sign(iid,transcript))),b,iid,q.getString("uid"))
    }
    // Only a positively acknowledged pending enrollment can take this bounded
    // LINK path. Never retry a REGISTER, completed proof, unknown transport
    // result or denied resume, and never generate a replacement key.
    private fun pendingLinkChallenge(c: Context,b: Binding,g: Long,worker: Boolean,iid: String): JSONObject {
        demand(b.owner.matches(hashPattern) && keys().containsAlias(alias(iid)),"IAM_R1_KEY_UNAVAILABLE")
        for(attempt in 0..2){
            checkFence(c,b,g,worker)
            try {
                return post("enroll/challenge",obj("purpose" to "LINK","iid" to iid,"product" to b.product))
            }catch(e:Fault){
                if(e.code!="IAM_ENROLLMENT_PENDING" && e.code!="IAM_EFFECT_BUSY")throw e
                if(attempt==2)throw Fault("IAM_ENROLLMENT_PENDING")
                Thread.sleep(if(attempt==0) 1000L else 2000L)
            }
        }
        throw Fault("IAM_ENROLLMENT_PENDING")
    }

    private fun restore(c: Context,a: Activity?,initial: Binding,g: Long,worker: Boolean,store: Store,forceOnline: Boolean = false,pendingContinuation: Boolean = false): JSONObject {
        var b=initial
        checkFence(c,b,g,worker)
        val old=store.load()
        if(old!=null)bindStored(old,b)
        if(b.owner.isEmpty()){
            demand(!worker,"IAM_R1_INTERACTIVE_REQUIRED")
            val bound=old?.optJSONObject("family")?.optString("owner")
                ?: old?.optString("pendingOwner").orEmpty()
            if(bound.isNotEmpty()){
                demand(bound.matches(hashPattern),"IAM_R1_IDENTITY_MISMATCH")
                b=b.copy(owner=bound)
            }
        }
        demand(old?.optBoolean("logoutPending")!=true,"IAM_R1_LOGOUT_PENDING")
        if(old!=null && old.optJSONObject("family")!=null){
            val f=active(old,b)
            // A foreground explicit rights check cannot be satisfied by
            // an unexpired RAM token. Keep the durable family and key.
            if(forceOnline)current=null
            val cached=current
            if(cached!=null && cached.getString("installationId")==old.getString("iid") &&
                f.optString("uid")==cached.getString("uid") && cached.getLong("expiresAt")>System.currentTimeMillis()+b.minValidity)
                return cached
            val reply=try{resume(c,b,g,worker,old,f)}catch(e:Fault){
                // Positive revocation only: interactive same-key LINK, never new installation.
                if(worker||a==null||!old.optBoolean("registered")||e.code !in setOf("IAM_RESUME_DENIED","IAM_EXTERNAL_GRANT_DENIED","SESSION_REVOKED"))throw e
                synchronized(gate){checkFence(c,b,g,worker);old.remove("family");old.put("pendingOwner",b.owner);store.save(old);current=null}
                null
            }
            if(reply!=null){
                synchronized(gate){
                    checkFence(c,b,g,worker)
                    f.put("uid",reply.getString("uid"));old.put("registered",true)
                    store.save(old);current=reply
                }
                return reply
            }
        }
        if(worker||a==null)throw Fault("IAM_R1_INTERACTIVE_REQUIRED")
        val state=old ?: obj("version" to 1,"iid" to UUID.randomUUID().toString(),"product" to b.product,
            "environment" to b.environment,"audience" to b.audience,"endpoint" to b.endpoint,"registered" to false)
        val iid=state.getString("iid")
        val pendingLink=state.optBoolean("pendingAdmission")
        if(pendingLink)demand(state.optString("pendingOwner")==b.owner,"ACCOUNT_CHANGED")
        if(pendingContinuation)demand(pendingLink && state.optJSONObject("family")==null,"ACCOUNT_CHANGED")
        val purpose=if(state.getBoolean("registered")||pendingLink)"LINK" else "REGISTER"
        val q=if(pendingLink)pendingLinkChallenge(c,b,g,worker,iid)
            else post("enroll/challenge",obj("purpose" to purpose,"iid" to iid,"product" to b.product))
        challenge(q,b,600)
        demand(q.getString("purpose")==purpose && q.getString("iid")==iid && q.getString("product")==b.product &&
            (if(purpose=="REGISTER")q.isNull("existingKeyVersion") else q.getLong("existingKeyVersion")>=1))
        val t=listOf("P22_ENROLL_V1")+fields(q,"environment","audience","purpose","challengeId","nonce","iid","product","existingKeyVersion","createdAt","expiresAt")
        val nonce=derived("P22_GOOGLE_NONCE_V1",t);val attNonce=derived("P22_ANDROID_ATTESTATION_V1",t)
        demand(q.getString("googleNonce")==nonce && q.getString("attestationNonce")==attNonce)
        // A fresh nonce still needs real Google proof; prefer the already
        // authorized account only, with no fallback to another account.
        val token=google(a,b,nonce,g,knownAccount=pendingLink||(state.optBoolean("registered")&&b.owner.matches(hashPattern)))
        if(b.owner.isEmpty())b=b.copy(owner=ownerFor(b,jwt(token).getString("sub")))
        checkFence(c,b,g,worker)
        if(purpose=="REGISTER")registerKey(iid,opaque(attNonce))
        val chain=keys().getCertificateChain(alias(iid)) ?: throw Fault("IAM_R1_KEY_UNAVAILABLE")
        val spki=chain[0].publicKey.encoded
        val secret=url(ByteArray(32).also{SecureRandom().nextBytes(it)})
        val family=q.getString("challengeId")
        val payload=obj("challengeId" to family,"idToken" to token,"spki" to url(spki),"secret" to secret,
            "signature" to sign(iid,t+listOf(hex(sha(spki)),hex(sha(bytes(token))),hex(sha(opaque(secret))))))
        if(purpose=="REGISTER"){
            demand(chain.size in 3..8,"IAM_R1_ATTESTATION_UNAVAILABLE")
            payload.put("attestation",obj("certificates" to JSONArray(chain.map{Base64.encodeToString(it.encoded,Base64.NO_WRAP)})))
        }
        // Persist family BEFORE completion, to reconcile a lost reply using
        // exact family/secret/key rather than duplicating enrollment.
        synchronized(gate){
            checkFence(c,b,g,worker)
            state.put("family",obj("owner" to b.owner,"familyId" to family,"secret" to secret))
            store.save(state)
        }
        checkFence(c,b,g,worker)
        val response=try{post("enroll/complete",payload)}catch(e:Fault){
            if(e.code=="IAM_ENROLLMENT_PENDING"){
                // Only a positively received pending response permits clearing
                // the uncommitted resume family. Unknown response keeps it.
                synchronized(gate){
                    checkFence(c,b,g,worker)
                    state.remove("family");state.put("pendingAdmission",true);state.put("pendingOwner",b.owner)
                    store.save(state);current=null
                }
                // One continuation only, using the durable iid/key/account.
                // Wait for LINK challenge admission before requesting fresh
                // Google proof; never resend an enrollment completion.
                if(purpose=="REGISTER" && !pendingContinuation)
                    return restore(c,a,b,g,worker,store,forceOnline,pendingContinuation=true)
            }
            throw e
        }
        demand(response.getString("familyId")==family)
        val reply=result(response,b,iid)
        synchronized(gate){
            checkFence(c,b,g,worker)
            state.getJSONObject("family").put("uid",reply.getString("uid"));state.put("registered",true)
            state.remove("pendingAdmission");state.remove("pendingOwner")
            store.save(state);current=reply
        }
        return reply
    }
    private fun checkSession(c: Context,b: Binding,g: Long,worker: Boolean,store: Store,token: String?=null): JSONObject {
        checkFence(c,b,g,worker)
        val state=store.load() ?: throw Fault("IAM_R1_INTERACTIVE_REQUIRED")
        demand(!state.optBoolean("logoutPending"),"IAM_R1_LOGOUT_PENDING")
        val f=active(state,b);val session=current ?: throw Fault("AUTH_REQUIRED")
        demand(f.optString("uid")==session.getString("uid") &&
            session.getString("installationId")==state.getString("iid") &&
            session.getLong("expiresAt")>System.currentTimeMillis() &&
            (token==null||session.getString("token")==token),"AUTH_REQUIRED")
        return session
    }
    private fun prove(c: Context,a: Activity?,b: Binding,g: Long,worker: Boolean,store: Store,m: Map<*, *>): Map<String,String> {
        demand(!worker&&b.product=="MASTER","IAM_R1_INTERACTIVE_REQUIRED")
        val s=checkSession(c,b,g,false,store);val q=JSONObject(m["challenge"] as Map<*, *>)
        val sid=jwt(s.getString("token")).getString("sid");val iid=s.getString("installationId")
        challenge(q,b,180)
        demand(q.getString("sid")==sid && q.getString("uid")==s.getString("uid") && q.getString("iid")==iid &&
            q.getString("actionHash").matches(hashPattern) && q.getString("actionHash")==m["actionHash"])
        val t=listOf("P22_STEPUP_V1")+fields(q,"environment","audience","challengeId","nonce","sid","uid","iid","actionHash","createdAt","expiresAt")
        val nonce=derived("P22_STEPUP_GOOGLE_V1",t)
        demand(q.getString("googleNonce")==nonce)
        if(q.optBoolean("deviceProof",false)){
            checkSession(c,b,g,false,store,s.getString("token"));demand(q.getLong("expiresAt")>now())
            return mapOf("challengeId" to q.getString("challengeId"),
                "signature" to sign(iid,listOf("P22_DEVICE_PROOF_V1")+t.drop(1)))
        }
        val token=google(a,b,nonce,g)
        checkSession(c,b,g,false,store,s.getString("token"));demand(q.getLong("expiresAt")>now())
        return mapOf("challengeId" to q.getString("challengeId"),"idToken" to token,
            "signature" to sign(iid,t+hex(sha(bytes(token)))))
    }
    // Independent GAS7 proof uses the existing R1 Keystore identity and
    // exact P22_STEPUP_V1 transcript, not the current P22 bearer/session.
    // GAS7 issues its own one-use sid/challenge bound to the exact operation.
    private fun gas7Identity(c: Context,b: Binding,g: Long,worker: Boolean,store: Store): Map<String,String> {
        demand(!worker&&b.product=="MASTER","IAM_R1_INTERACTIVE_REQUIRED")
        checkFence(c,b,g,false)
        val state=store.load() ?: throw Fault("IAM_R1_INTERACTIVE_REQUIRED")
        demand(!state.optBoolean("logoutPending")&&state.optBoolean("registered"),"IAM_R1_INTERACTIVE_REQUIRED")
        val f=active(state,b);val uid=f.optString("uid");val iid=state.getString("iid")
        demand(uid.matches(id)&&iid.matches(id)&&keys().containsAlias(alias(iid)),"IAM_R1_INTERACTIVE_REQUIRED")
        return mapOf("uid" to uid,"iid" to iid,"product" to b.product)
    }
    private fun proveGas7(c: Context,a: Activity?,b: Binding,g: Long,worker: Boolean,store: Store,m: Map<*, *>): Map<String,String> {
        val identity=gas7Identity(c,b,g,worker,store)
        val q=JSONObject(m["challenge"] as Map<*, *>)
        val iid=identity.getValue("iid")
        challenge(q,b,180)
        demand(q.getString("sid")=="gas7-"+q.getString("challengeId")&&q.getString("uid")==identity.getValue("uid")&&q.getString("iid")==iid&&
            q.getString("actionHash").matches(hashPattern)&&q.getString("actionHash")==m["actionHash"])
        val t=listOf("P22_STEPUP_V1")+fields(q,"environment","audience","challengeId","nonce","sid","uid","iid","actionHash","createdAt","expiresAt")
        val nonce=derived("P22_STEPUP_GOOGLE_V1",t)
        demand(q.getString("googleNonce")==nonce)
        val token=google(a,b,nonce,g)
        val again=gas7Identity(c,b,g,false,store)
        demand(again==identity&&q.getLong("expiresAt")>now(),"ACCOUNT_CHANGED")
        return mapOf("challengeId" to q.getString("challengeId"),"idToken" to token,
            "signature" to sign(iid,t+hex(sha(bytes(token)))))
    }
    private fun logout(c: Context,g: Long,store: Store): String {
        current=null
        val state=store.load() ?: return "LOCAL_ONLY_NO_FAMILY"
        val f=state.optJSONObject("family") ?: return "LOCAL_ONLY_NO_FAMILY"
        state.put("logoutPending",true);store.save(state)
        val b=Binding(f.getString("owner"),state.getString("product"),state.getString("endpoint"),
            state.getString("environment"),state.getString("audience"),"",0)
        return try{
            val s=resume(c,b,g,false,state,f)
            post("session/logout",JSONObject(),s.getString("token"))
            synchronized(gate){
                demand(generation.get()==g,"ACCOUNT_CHANGED")
                state.remove("family");state.remove("logoutPending");state.put("registered",true);store.save(state)
            }
            "REMOTE_CONFIRMED"
        }catch(_:Exception){"REMOTE_PENDING"}
    }
    @JvmStatic fun attachForeground(a: Activity,messenger: BinaryMessenger)=attach(a.applicationContext,a,messenger,false)
    @JvmStatic fun attachWorker(c: Context,messenger: BinaryMessenger)=attach(c.applicationContext,null,messenger,true)
    private fun attach(c: Context,a: Activity?,messenger: BinaryMessenger,worker: Boolean) {
        val workerEpoch=if(worker)TransferPlatform.lease(c)?.optString("epoch") else null
        MethodChannel(messenger,channel).setMethodCallHandler { call,result ->
            val g=if(call.method=="revoke"&&!worker) synchronized(gate){
                generation.incrementAndGet().also{credentialCancel?.cancel()}
            } else generation.get()
            executor.execute {
                try{
                    val store=Store(c)
                    val value=store.exclusive {
                        if(call.method=="revoke"){
                            demand(!worker,"IAM_R1_INTERACTIVE_REQUIRED");logout(c,g,store)
                        }else{
                            val m=call.arguments as Map<*, *>
                            val opening=call.method=="openIdentity"
                            if(opening)demand(!worker,"IAM_R1_INTERACTIVE_REQUIRED")
                            val b=binding(c,m,workerEpoch,opening)
                            when(call.method){
                                "openIdentity"->{
                                    val interactive=m["interactive"]==true
                                    if(interactive && store.load()?.optBoolean("logoutPending")==true)
                                        demand(logout(c,g,store)=="REMOTE_CONFIRMED","IAM_R1_LOGOUT_PENDING")
                                    val forceOnline=m["forceOnline"]==true
                                    demand(!forceOnline || !interactive,"IAM_R1_CONFIG_REQUIRED")
                                    val q=restore(c,if(interactive)a else null,b,g,false,store,forceOnline)
                                    demand(q.has("subject") && q.has("role"),"IAM_R1_IDENTITY_MISMATCH")
                                    listOf("subject","role","product","expiresAt").associateWith{q.get(it)}
                                }
                                "restore"->restore(c,a,b,g,worker,store).let{q->
                                    listOf("token","uid","installationId","product","expiresAt").associateWith{q.get(it)}
                                }
                                "assertCurrent"->{checkSession(c,b,g,worker,store,m["token"] as String);null}
                                "discardAccess"->{
                                    // A rejected short-lived bearer may be removed from RAM,
                                    // but the family and Keystore identity are never recreated.
                                    checkFence(c,b,g,worker)
                                    val state=store.load() ?: throw Fault("AUTH_REQUIRED")
                                    active(state,b)
                                    if(current?.optString("token")==m["token"])current=null
                                    null
                                }
                                "prove"->prove(c,a,b,g,worker,store,m)
                                "gas7Identity"->gas7Identity(c,b,g,worker,store)
                                "proveGas7"->proveGas7(c,a,b,g,worker,store,m)
                                else->throw Fault("IAM_R1_METHOD_INVALID")
                            }
                        }
                    }
                    main.post{result.success(value)}
                }catch(e:Exception){
                    val code=(e as? Fault)?.code ?: "IAM_R1_UNAVAILABLE"
                    main.post{result.error(code,code,null)}
                }
            }
        }
    }
}
