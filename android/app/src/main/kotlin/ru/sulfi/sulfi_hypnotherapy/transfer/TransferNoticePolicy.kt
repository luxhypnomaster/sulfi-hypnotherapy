package ru.sulfi.sulfi_hypnotherapy.transfer

/** Notification presentation only. The durable queue remains authoritative. */
internal enum class TransferProgressMode { NONE, DETERMINATE, INDETERMINATE }

internal data class TransferNoticeProgress(
    val mode: TransferProgressMode,
    val position: Int = 0,
    val bytes: Long = 0,
    val total: Long = 0,
)

internal fun transferNoticeProgress(
    ongoing: Boolean,
    phase: String?,
    stage: String?,
    bytes: Long,
    total: Long,
): TransferNoticeProgress {
    if (!ongoing || phase != "running" || stage != "transferring") {
        return TransferNoticeProgress(TransferProgressMode.NONE)
    }
    if (total <= 0L) {
        return TransferNoticeProgress(TransferProgressMode.INDETERMINATE)
    }
    val acknowledged = bytes.coerceIn(0L, total)
    return TransferNoticeProgress(
        TransferProgressMode.DETERMINATE,
        ((acknowledged.toDouble() / total) * 1000).toInt().coerceIn(0, 1000),
        acknowledged,
        total,
    )
}

internal fun transferCallbackCurrent(running: Boolean, activeRun: Int, callbackRun: Int): Boolean =
    running && activeRun == callbackRun

internal data class TransferOutcomeNotice(val title: String, val label: String)

/** A completed batch must not claim all work succeeded when cancellations
 * or newly queued work remain. A late stop is never a success receipt. */
internal fun transferOutcomeNotice(
    state: String?,
    stopReason: String?,
    retryPending: Boolean,
): TransferOutcomeNotice? {
    if (stopReason == "OWNER_CHANGED") return null
    val effective = state?.takeUnless { it == "IDLE" } ?: stopReason
    if (retryPending && effective in listOf("COMPLETED", "CANCELED", "FINISHED_MIXED")) {
        return TransferOutcomeNotice("Передачи сохранены", "Есть задачи, ожидающие продолжения — откройте очередь")
    }
    return when (effective) {
        "COMPLETED" -> TransferOutcomeNotice("Передачи завершены", "Результат передач проверен — откройте очередь")
        "CANCELED" -> TransferOutcomeNotice("Передачи отменены", "Отменённые задачи доступны в очереди")
        "FINISHED_MIXED" -> TransferOutcomeNotice("Обработка передач завершена", "Есть завершённые и отменённые задачи — откройте очередь")
        "FAILED_PERMANENT", "FAILED_RETRYABLE" -> TransferOutcomeNotice("Ошибка передачи", "Проверьте причину и доступные действия в очереди")
        "PAUSED_BY_USER" -> TransferOutcomeNotice("Передачи приостановлены", "Для продолжения откройте очередь")
        "WAITING_AUTH" -> TransferOutcomeNotice("Передача сохранена", "Откройте Сульфи и подтвердите Google-вход")
        "WAITING_NETWORK" -> TransferOutcomeNotice("Передача сохранена", "Ожидает сеть; задача и подтверждённые байты сохранены")
        "WAITING_POLICY" -> TransferOutcomeNotice("Передача сохранена", "Android отложил работу — откройте очередь")
        "RETRY_SCHEDULED" -> TransferOutcomeNotice("Передача сохранена", "Повтор запланирован — откройте очередь")
        else -> if (retryPending) TransferOutcomeNotice("Передачи сохранены", "Ожидают продолжения — откройте очередь") else null
    }
}
