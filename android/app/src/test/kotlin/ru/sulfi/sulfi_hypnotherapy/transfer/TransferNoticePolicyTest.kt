package ru.sulfi.sulfi_hypnotherapy.transfer

import org.junit.Assert.*
import org.junit.Test

class TransferNoticePolicyTest {
    @Test fun terminalAndWaitingNoticesNeverHaveAnAnimatedBar() {
        for (total in listOf(0L, 100L)) {
            assertEquals(TransferProgressMode.NONE,
                transferNoticeProgress(false, "running", "transferring", 100, total).mode)
            for (phase in listOf("complete", "cancelled", "paused", "failed_permanent",
                    "waiting_network", "retry_scheduled", "waiting_auth", "waiting_policy")) {
                assertEquals(TransferProgressMode.NONE,
                    transferNoticeProgress(true, phase, "transferring", 50, total).mode)
            }
        }
        assertEquals(TransferProgressMode.NONE, transferNoticeProgress(true, null, null, 0, 0).mode)
    }

    @Test fun onlyActualTransferShowsProgressWithClampedRealBytes() {
        val active = transferNoticeProgress(true, "running", "transferring", 65, 100)
        assertEquals(TransferProgressMode.DETERMINATE, active.mode)
        assertEquals(650, active.position)
        assertEquals(65L, active.bytes)
        assertEquals(100L, active.total)
        assertEquals(0, transferNoticeProgress(true, "running", "transferring", -3, 100).position)
        assertEquals(1000, transferNoticeProgress(true, "running", "transferring", 120, 100).position)
        assertEquals(TransferProgressMode.INDETERMINATE,
            transferNoticeProgress(true, "running", "transferring", 50, 0).mode)
    }

    @Test fun bytesAcknowledgedIsNotCompletionAndVerificationIsNotTransfer() {
        for (stage in listOf("bytes_acked", "server_verifying", "verified", "installing",
                "publishing", "catalog_checking", "diary_verifying")) {
            assertEquals(TransferProgressMode.NONE,
                transferNoticeProgress(true, "running", stage, 100, 100).mode)
        }
    }

    @Test fun staleWorkerCannotUpdateFinishedOrNewWorkerNotice() {
        assertTrue(transferCallbackCurrent(true, 7, 7))
        assertFalse(transferCallbackCurrent(false, 7, 7))
        assertFalse(transferCallbackCurrent(true, 8, 7))
    }

    @Test fun distinctOutcomesAndNoFalseSuccessWithUnfinishedWork() {
        assertEquals("Передачи завершены", transferOutcomeNotice("COMPLETED", null, false)?.title)
        assertEquals("Передачи отменены", transferOutcomeNotice("CANCELED", null, false)?.title)
        assertEquals("Обработка передач завершена", transferOutcomeNotice("FINISHED_MIXED", null, false)?.title)
        assertEquals("Ошибка передачи", transferOutcomeNotice("FAILED_PERMANENT", null, false)?.title)
        assertEquals("Передачи приостановлены", transferOutcomeNotice("PAUSED_BY_USER", null, false)?.title)
        assertEquals("Передачи сохранены", transferOutcomeNotice("COMPLETED", null, true)?.title)
        assertEquals("Передача сохранена", transferOutcomeNotice("RETRY_SCHEDULED", null, true)?.title)
        assertEquals("Передача сохранена", transferOutcomeNotice(null, "WAITING_POLICY", true)?.title)
        assertNull(transferOutcomeNotice("COMPLETED", "OWNER_CHANGED", false))
        assertNull(transferOutcomeNotice("IDLE", null, false))
    }
}
