package ru.sulfi.sulfi_hypnotherapy

import android.app.Activity
import android.content.Context
import io.flutter.plugin.common.BinaryMessenger

/** R1 code and Credential Manager dependency are present only in opt-in builds. */
object R1NativeBridge {
    private fun type(): Class<*>? = try {
        Class.forName("ru.sulfi.sulfi_hypnotherapy.iam.R1Native")
    } catch (_: ClassNotFoundException) { null }
    fun available(): Boolean = type()!=null
    fun attachForeground(a: Activity, messenger: BinaryMessenger) {
        type()?.getMethod("attachForeground",Activity::class.java,BinaryMessenger::class.java)?.invoke(null,a,messenger)
    }
    fun attachWorker(c: Context,messenger: BinaryMessenger) {
        type()?.getMethod("attachWorker",Context::class.java,BinaryMessenger::class.java)?.invoke(null,c,messenger)
    }
}
