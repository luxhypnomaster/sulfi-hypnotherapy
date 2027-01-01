package ru.sulfi.sulfi_hypnotherapy.net

import android.content.Context

internal object BuiltTransportModules {
    fun optional(context: () -> Context): List<TransportModule> = listOf(IrohTransport(context))
}
