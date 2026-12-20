package ru.sulfi.sulfi_hypnotherapy

import com.ryanheise.audioservice.AudioServiceActivity
import android.app.Activity
import android.app.AutomaticZenRule
import android.app.NotificationManager
import android.content.ComponentName
import android.net.Uri
import android.os.Parcel
import android.provider.Settings
import android.service.notification.Condition
import android.service.notification.ZenPolicy
import org.json.JSONObject
import java.util.UUID
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.view.WindowManager
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors

class MainActivity: AudioServiceActivity() {
    private val executor = Executors.newSingleThreadExecutor()
    private var pending: MethodChannel.Result? = null
    private var cameraResult: MethodChannel.Result? = null
    private var cameraFile: File? = null
    private var exportPath: String? = null
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        AppNetworkPolicy.initialize(applicationContext)
        val networkOwner = AppNetworkPolicy.engineOwner(flutterEngine)
        NotificationPermission.attach(this, flutterEngine.dartExecutor.binaryMessenger)
        R1NativeBridge.attachForeground(this, flutterEngine.dartExecutor.binaryMessenger)
        // A pre-upgrade MASTER headless job must not race the R1 foreground queue.
        if (R1NativeBridge.available() && packageName == "ru.sulfi.sulfi_hypnotherapy") {
            ru.sulfi.sulfi_hypnotherapy.transfer.TransferPlatform.revoke(this)
        }
        ru.sulfi.sulfi_hypnotherapy.transfer.TransferPlatform.attach(this, flutterEngine.dartExecutor.binaryMessenger)
        if (packageName.endsWith(".auth19")) {
            Class.forName("ru.sulfi.sulfi_hypnotherapy.auth19.Auth19Platform").getMethod("attach", Activity::class.java, FlutterEngine::class.java).invoke(null, this, flutterEngine)
        }
        if (packageName.endsWith(".transferprobe")) {
            // Test implementation is not compiled into MASTER/CLIENT candidates.
            Class.forName("ru.sulfi.sulfi_hypnotherapy.probe.TransferProbeControl").getMethod("attach", Activity::class.java, FlutterEngine::class.java).invoke(null, this, flutterEngine)
        }
        if (intent?.getBooleanExtra("sulfi_transfer_queue", false) == true) ru.sulfi.sulfi_hypnotherapy.transfer.TransferRuntime.requestOpen()
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "ru.sulfi/device_files").setMethodCallHandler { call, result ->
            if (AppNetworkPolicy.handle(call.method, call.arguments, result, networkOwner)) return@setMethodCallHandler
            when (call.method) {
                "capturePhoto" -> {
                    if (cameraResult != null) { result.error("BUSY", "Камера уже открыта", null); return@setMethodCallHandler }
                    val file = File.createTempFile("sulfi-photo-", ".jpg", cacheDir)
                    val uri = androidx.core.content.FileProvider.getUriForFile(this, "$packageName.history.camera", file)
                    val intent = Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE).putExtra(android.provider.MediaStore.EXTRA_OUTPUT, uri).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    intent.clipData = android.content.ClipData.newRawUri("photo", uri)
                    cameraResult = result; cameraFile = file
                    try { startActivityForResult(intent, 742) } catch (e: Exception) { cameraResult = null; cameraFile = null; file.delete(); result.error("CAMERA", "Камера недоступна", null) }
                }
                "copyLegacyAudio" -> {
                    val uri = android.net.Uri.parse(call.arguments as String)
                    if (uri.scheme != "content") { result.error("URI", "Недопустимый источник", null); return@setMethodCallHandler }
                    executor.execute {
                        val target = File.createTempFile("sulfi-legacy-", ".part", cacheDir)
                        try {
                            contentResolver.openInputStream(uri)!!.use { input -> target.outputStream().use { input.copyTo(it) } }
                            runOnUiThread { result.success(target.path) }
                        } catch (e: Exception) { target.delete(); runOnUiThread { result.error("MISSING", "Прежний источник недоступен", null) } }
                    }
                }
                "freeBytes" -> result.success(filesDir.usableSpace)
                "keepAwake" -> {
                    if (call.arguments == true) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    result.success(null)
                }
                "diagnostics" -> {
                    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
                    val info = packageManager.getPackageInfo(packageName, flags)
                    @Suppress("DEPRECATION")
                    val signatures = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures
                    val hashes = signatures?.map { signature -> MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()).joinToString("") { "%02x".format(it) } } ?: emptyList<String>()
                    val lineage = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.signingCertificateHistory?.map { signature -> MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()).joinToString("") { "%02x".format(it) } } ?: emptyList<String>() else hashes
                    @Suppress("DEPRECATION")
                    val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
                    result.success(mapOf("applicationId" to packageName, "versionName" to info.versionName, "versionCode" to code, "certificateSha256" to hashes, "certificateHistorySha256" to lineage,
                        "debuggable" to ((applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0)))
                }
                "saveZip", "openZip" -> {
                    if (pending != null) { result.error("BUSY", "Уже открыт выбор файла", null); return@setMethodCallHandler }
                    exportPath = if (call.method == "saveZip") call.argument<String>("path") else null
                    if (call.method == "saveZip" && (exportPath == null || !File(exportPath!!).canonicalPath.startsWith(cacheDir.canonicalPath + File.separator))) {
                        result.error("PATH", "Файл вне временного хранилища", null); return@setMethodCallHandler
                    }
                    pending = result
                    // ACTION_CREATE_DOCUMENT creates a new document. The system provider
                    // resolves name collisions; no existing URI is preselected.
                    val intent = Intent(if (exportPath == null) Intent.ACTION_OPEN_DOCUMENT else Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE); type = "application/zip"
                        if (exportPath != null) putExtra(Intent.EXTRA_TITLE, File(exportPath!!).name)
                    }
                    try { startActivityForResult(intent, 741) }
                    catch (e: Exception) { pending = null; result.error("PICKER", "Не удалось открыть системный выбор файла", null) }
                }
                else -> result.notImplemented()
            }
        }
        attachSessionProtection(flutterEngine)
    }

    // C3: isolated app-owned session rule. No credential/transfer/notification
    // bridge changes, global DND writes, background permission prompts or
    // Activity-pause cleanup. The process token distinguishes a cold restart
    // from an Activity reattachment while audio continues.
    private companion object {
        val sessionProtectionProcess = UUID.randomUUID().toString()
        const val sessionProtectionChannel = "ru.sulfi/session_protection"
        const val sessionProtectionName = "Сульфи — защита сессии"
        const val sessionProtectionKey = "session_rule_v1"
    }
    private val sessionProtectionPrefs
        get() = getSharedPreferences("sulfi_session_protection", MODE_PRIVATE)
    private fun sessionProtectionMarker(): JSONObject? {
        val raw = sessionProtectionPrefs.getString(sessionProtectionKey, null) ?: return null
        return JSONObject(raw)
    }
    private fun writeSessionProtection(marker: JSONObject): Boolean =
        sessionProtectionPrefs.edit().putString(sessionProtectionKey, marker.toString()).commit()
    private fun clearSessionProtection(): Boolean =
        sessionProtectionPrefs.edit().remove(sessionProtectionKey).commit()
    private fun validSessionRun(runId: String?) =
        runId != null && Regex("^[A-Za-z0-9_-]{1,128}$").matches(runId)
    private fun protectionReply(runId: String?, state: String) =
        mapOf("runId" to runId, "state" to state)
    private fun foregroundProtectionRequest() =
        !isFinishing && !isDestroyed && hasWindowFocus()

    @android.annotation.TargetApi(29)
    private fun sessionZenPolicy(): ZenPolicy = ZenPolicy.Builder()
        .allowMedia(true).allowAlarms(true).allowSystem(true)
        .allowCalls(ZenPolicy.PEOPLE_TYPE_ANYONE).allowRepeatCallers(true)
        .allowMessages(ZenPolicy.PEOPLE_TYPE_NONE).allowEvents(false)
        .allowReminders(false).build()

    // Include all platform-visible rule properties, including fields added
    // by newer Android versions. Any readback drift is ambiguous: do not
    // overwrite or delete a rule that may have been taken over by the user.
    @android.annotation.TargetApi(29)
    private fun protectionFingerprint(rule: AutomaticZenRule): String {
        val parcel = Parcel.obtain()
        try {
            rule.writeToParcel(parcel, 0)
            return MessageDigest.getInstance("SHA-256").digest(parcel.marshall())
                .joinToString("") { "%02x".format(it) }
        } finally { parcel.recycle() }
    }

    private fun protectionPending(marker: JSONObject, runId: String?): Map<String, Any?> {
        marker.put("phase", "RESTORE_PENDING")
        // A failed persistence attempt must never permit another mutation.
        writeSessionProtection(marker)
        return protectionReply(runId, "RESTORE_PENDING")
    }

    @android.annotation.TargetApi(29)
    private fun exactProtectionRule(manager: NotificationManager, marker: JSONObject): AutomaticZenRule? {
        val id = marker.optString("ruleId", "")
        val fingerprint = marker.optString("fingerprint", "")
        if (id.isEmpty() || fingerprint.isEmpty()) return null
        val rule = manager.getAutomaticZenRule(id) ?: return null
        val condition = Uri.parse(marker.getString("conditionId"))
        if (condition.scheme != "condition" || condition.authority != packageName ||
            condition.pathSegments.firstOrNull() != "sulfi-session" ||
            rule.conditionId != condition ||
            rule.configurationActivity != ComponentName(this, MainActivity::class.java) ||
            rule.owner != null || rule.name != sessionProtectionName ||
            rule.interruptionFilter != NotificationManager.INTERRUPTION_FILTER_PRIORITY ||
            !rule.isEnabled || rule.zenPolicy != sessionZenPolicy() ||
            protectionFingerprint(rule) != fingerprint) return null
        return rule
    }

    @android.annotation.TargetApi(29)
    private fun restoreSessionProtection(manager: NotificationManager, marker: JSONObject): Map<String, Any?> {
        val runId = marker.optString("runId")
        if (!validSessionRun(runId)) return protectionPending(marker, runId)
        // Persist terminal intent even if permission was revoked. A later
        // foreground status may retry cleanup, never reactivation.
        marker.put("ended", true).put("phase", "RESTORE_PENDING")
        if (!writeSessionProtection(marker) || !manager.isNotificationPolicyAccessGranted)
            return protectionReply(runId, "RESTORE_PENDING")
        val id = marker.optString("ruleId", "")
        val condition = Uri.parse(marker.getString("conditionId"))
        // Crash between addAutomaticZenRule and recording its exact id/fingerprint:
        // no safe proof of ownership/unchanged settings. Leave it to system settings.
        if (id.isEmpty()) return protectionPending(marker, runId)
        val existing = manager.getAutomaticZenRule(id)
        if (existing == null) {
            // Known id no longer exists; never substitute a different rule.
            if (manager.automaticZenRules.values.any { it.conditionId == condition })
                return protectionPending(marker, runId)
            return protectionReply(runId, if (clearSessionProtection()) "RESTORED" else "RESTORE_PENDING")
        }
        if (exactProtectionRule(manager, marker) == null)
            return protectionPending(marker, runId)
        marker.put("phase", "RESTORE_PENDING")
        if (!writeSessionProtection(marker)) return protectionReply(runId, "RESTORE_PENDING")
        manager.setAutomaticZenRuleState(id, Condition(condition, "", Condition.STATE_FALSE))
        // Recheck identity after the state request. Never remove a changed rule.
        if (exactProtectionRule(manager, marker) == null)
            return protectionPending(marker, runId)
        if (!manager.removeAutomaticZenRule(id)) return protectionPending(marker, runId)
        if (manager.getAutomaticZenRule(id) != null)
            return protectionPending(marker, runId)
        return protectionReply(runId, if (clearSessionProtection()) "RESTORED" else "RESTORE_PENDING")
    }

    @android.annotation.TargetApi(29)
    private fun beginSessionProtection(manager: NotificationManager, runId: String): Map<String, Any?> {
        val old = sessionProtectionMarker()
        if (old != null) {
            // Never reactivate after an OS/user override or repeat a begin.
            return sessionProtectionStatus(manager, runId)
        }
        if (!manager.isNotificationPolicyAccessGranted) return protectionReply(runId, "NO_PERMISSION")
        if (!foregroundProtectionRequest()) return protectionReply(runId, "NO_CHANGE")
        val condition = Uri.Builder().scheme("condition").authority(packageName)
            .appendPath("sulfi-session").appendPath(UUID.randomUUID().toString()).build()
        val marker = JSONObject().put("runId", runId).put("conditionId", condition.toString())
            .put("process", sessionProtectionProcess).put("phase", "PENDING_CREATE")
        if (!writeSessionProtection(marker)) return protectionReply(runId, "RESTORE_PENDING")
        try {
            val proposed = AutomaticZenRule(sessionProtectionName, null,
                ComponentName(this, MainActivity::class.java), condition, sessionZenPolicy(),
                NotificationManager.INTERRUPTION_FILTER_PRIORITY, true)
            val id = manager.addAutomaticZenRule(proposed)
            marker.put("ruleId", id)
            // Persist the returned id before any activation, even if readback fails.
            if (!writeSessionProtection(marker)) return protectionReply(runId, "RESTORE_PENDING")
            val created = manager.getAutomaticZenRule(id)
                ?: return protectionPending(marker, runId)
            marker.put("fingerprint", protectionFingerprint(created))
            marker.put("phase", "CREATED")
            if (!writeSessionProtection(marker)) return protectionReply(runId, "RESTORE_PENDING")
            if (!manager.isNotificationPolicyAccessGranted ||
                exactProtectionRule(manager, marker) == null ||
                !foregroundProtectionRequest()) return protectionPending(marker, runId)
            // Durable intent BEFORE the one state change. Never replay TRUE.
            marker.put("phase", "REQUESTED")
            if (!writeSessionProtection(marker)) return protectionReply(runId, "RESTORE_PENDING")
            manager.setAutomaticZenRuleState(id, Condition(condition, "", Condition.STATE_TRUE))
            // ACTIVE means the request was sent, not proof of the global filter.
            return protectionReply(runId, "ACTIVE")
        } catch (_: Exception) {
            // The marker is retained; a known unchanged rule may be cleaned up
            // on terminal lifecycle or startup, not guessed from a partial add.
            return protectionPending(marker, runId)
        }
    }

    @android.annotation.TargetApi(29)
    private fun sessionProtectionStatus(manager: NotificationManager, runId: String?): Map<String, Any?> {
        val marker = sessionProtectionMarker()
        if (marker == null) return protectionReply(runId,
            if (manager.isNotificationPolicyAccessGranted) "NO_CHANGE" else "NO_PERMISSION")
        if (!manager.isNotificationPolicyAccessGranted) return protectionPending(marker, runId)
        if (marker.optString("process") != sessionProtectionProcess ||
            marker.optBoolean("ended", false)) {
            val restored = restoreSessionProtection(manager, marker)
            return protectionReply(runId, if (restored["state"] == "RESTORED") "NO_CHANGE" else "RESTORE_PENDING")
        }
        if (marker.optString("runId") != runId)
            return protectionReply(runId, "RESTORE_PENDING")
        if (marker.optString("phase") != "REQUESTED" || exactProtectionRule(manager, marker) == null)
            return protectionPending(marker, runId)
        return protectionReply(runId, "ACTIVE")
    }

    private fun attachSessionProtection(flutterEngine: FlutterEngine) {
        // Cold process reconciliation only; do not terminate an ongoing run
        // just because Activity/FlutterEngine was attached again.
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                val marker = sessionProtectionMarker()
                val manager = getSystemService(NotificationManager::class.java)
                if (marker != null && manager != null &&
                    marker.optString("process") != sessionProtectionProcess)
                    restoreSessionProtection(manager, marker)
            } catch (_: Exception) { /* durable marker remains for retry/settings */ }
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, sessionProtectionChannel)
            .setMethodCallHandler { call, result ->
                val args = call.arguments as? Map<*, *>
                val runId = args?.get("runId") as? String
                val expected = if (call.method == "sessionProtection.begin") setOf("runId", "enabled") else setOf("runId")
                if (call.method !in setOf("sessionProtection.status", "sessionProtection.begin",
                        "sessionProtection.end", "sessionProtection.settings")) {
                    result.notImplemented(); return@setMethodCallHandler
                }
                if (args == null || args.keys != expected ||
                    (call.method != "sessionProtection.status" || runId != null) && !validSessionRun(runId) ||
                    call.method == "sessionProtection.begin" && args["enabled"] != true) {
                    result.error("SESSION_PROTECTION_REQUEST", "Invalid session protection request", null)
                    return@setMethodCallHandler
                }
                if (Build.VERSION.SDK_INT < 29) {
                    result.success(protectionReply(runId, "UNSUPPORTED")); return@setMethodCallHandler
                }
                try {
                    val manager = getSystemService(NotificationManager::class.java)
                    if (manager == null) {
                        result.success(protectionReply(runId, "UNSUPPORTED")); return@setMethodCallHandler
                    }
                    val value = when (call.method) {
                        "sessionProtection.status" -> sessionProtectionStatus(manager, runId)
                        "sessionProtection.begin" -> beginSessionProtection(manager, runId!!)
                        "sessionProtection.end" -> {
                            val marker = sessionProtectionMarker()
                            if (marker == null) protectionReply(runId, "NO_CHANGE")
                            else if (marker.optString("runId") != runId)
                                protectionReply(runId, "RESTORE_PENDING")
                            else restoreSessionProtection(manager, marker)
                        }
                        "sessionProtection.settings" -> {
                            if (foregroundProtectionRequest()) {
                                startActivity(Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))
                                protectionReply(runId, "NO_CHANGE")
                            } else protectionReply(runId, "NO_CHANGE")
                        }
                        else -> protectionReply(runId, "NO_CHANGE")
                    }
                    result.success(value)
                } catch (_: Exception) {
                    // Unknown / permission revoked / corrupt marker: no fallback
                    // global policy change and no claim that restoration succeeded.
                    result.success(protectionReply(runId, "RESTORE_PENDING"))
                }
            }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (packageName.endsWith(".auth19")) Class.forName("ru.sulfi.sulfi_hypnotherapy.auth19.Auth19Platform").getMethod("callback", Intent::class.java).invoke(null, intent)
        if (intent.getBooleanExtra("sulfi_transfer_queue", false)) ru.sulfi.sulfi_hypnotherapy.transfer.TransferRuntime.requestOpen()
    }
    @Deprecated("Activity result API used by the Flutter Activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 742) {
            val callback = cameraResult; val file = cameraFile
            cameraResult = null; cameraFile = null
            if (resultCode == Activity.RESULT_OK && file != null && file.length() > 0) callback?.success(file.path)
            else { file?.delete(); callback?.success(null) }
            return
        }
        if (requestCode != 741) return
        val callback = pending ?: return
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
            pending = null; callback.success(if (exportPath != null) false else null); return
        }
        val source = exportPath
        executor.execute {
            var imported: File? = null
            try {
                val value: Any = if (source != null) {
                    contentResolver.openOutputStream(uri, "wt")!!.use { output -> File(source).inputStream().use { it.copyTo(output) } }; true
                } else {
                    imported = File.createTempFile("sulfi-incoming-", ".zip", cacheDir)
                    contentResolver.openInputStream(uri)!!.use { input -> imported!!.outputStream().use { output ->
                        val buffer = ByteArray(65536); var total = 0L
                        while (true) { val n = input.read(buffer); if (n < 0) break; total += n
                            require(total <= 4L * 1024 * 1024 * 1024 && filesDir.usableSpace > 16L * 1024 * 1024) { "Недостаточно места или слишком большой ZIP" }
                            output.write(buffer, 0, n)
                        }
                    } }; imported!!.path
                }
                runOnUiThread { pending = null; callback.success(value) }
            } catch (e: Exception) {
                imported?.delete()
                runOnUiThread { pending = null; callback.error("TRANSFER", "Не удалось прочитать или сохранить ZIP. Проверьте место и доступ.", null) }
            }
        }
    }
}
