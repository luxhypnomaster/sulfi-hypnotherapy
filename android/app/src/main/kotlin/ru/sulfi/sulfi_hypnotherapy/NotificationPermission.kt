package ru.sulfi.sulfi_hypnotherapy

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel

internal fun notificationOfferNeeded(api: Int, enabled: Boolean, offered: Boolean): Boolean =
    api >= 33 && !enabled && !offered

/** UI-only permission request. No worker, network, token or account state. */
internal object NotificationPermission {
    const val CHANNEL = "ru.sulfi/notification_permission"
    const val REQUEST = 1881
    private const val PREFS = "sulfi_notification_permission"
    private const val OFFERED = "offered_v1"

    private fun enabled(activity: Activity): Boolean {
        val manager = activity.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return manager.areNotificationsEnabled() &&
            (Build.VERSION.SDK_INT < 33 ||
                activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
                    PackageManager.PERMISSION_GRANTED)
    }

    private fun openSettings(activity: Activity) {
        val intent = if (Build.VERSION.SDK_INT >= 26) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + activity.packageName))
        }
        try {
            activity.startActivity(intent)
        } catch (_: Exception) {
            activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + activity.packageName)))
        }
    }

    private fun offer(activity: Activity): Boolean {
        if (activity.isFinishing || activity.isDestroyed) return false
        val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!notificationOfferNeeded(Build.VERSION.SDK_INT, enabled(activity), prefs.getBoolean(OFFERED, false))) return false
        val dialog = AlertDialog.Builder(activity)
            .setTitle("Уведомления Сульфи")
            .setMessage("Разрешите системные уведомления о состоянии передач файлов. При подключении соответствующих функций они также смогут сообщать о новых публикациях, обращениях и напоминаниях. Отказ не мешает локальной работе приложения. Настройку можно изменить в разделе «Ваше пространство».")
            .setNegativeButton("Не сейчас", null)
            .setPositiveButton("Разрешить") { _, _ ->
                if (!activity.isFinishing && !activity.isDestroyed && !enabled(activity)) {
                    activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST)
                }
            }.create()
        // Persist before the user chooses, so dismiss/decline/restart do not
        // cause an automatic prompt loop. This is a device UI preference.
        if (!prefs.edit().putBoolean(OFFERED, true).commit()) return false
        try {
            dialog.show()
        } catch (error: Exception) {
            prefs.edit().remove(OFFERED).commit()
            throw error
        }
        return true
    }

    fun attach(activity: Activity, messenger: BinaryMessenger) {
        MethodChannel(messenger, CHANNEL).setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "status" -> result.success(enabled(activity))
                    "offer" -> result.success(offer(activity))
                    "settings" -> {
                        openSettings(activity)
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            } catch (_: Exception) {
                result.error("NOTIFICATION_SETTINGS_UNAVAILABLE", "Не удалось открыть настройки уведомлений", null)
            }
        }
    }
}
