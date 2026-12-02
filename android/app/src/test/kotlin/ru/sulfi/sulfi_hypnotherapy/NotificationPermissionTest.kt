package ru.sulfi.sulfi_hypnotherapy

import org.junit.Assert.*
import org.junit.Test

class NotificationPermissionTest {
    @Test fun noRuntimeOfferBeforeApi33() {
        assertFalse(notificationOfferNeeded(24, false, false))
        assertFalse(notificationOfferNeeded(32, false, false))
    }
    @Test fun offerOnlyOnceWhenPermissionIsMissing() {
        assertTrue(notificationOfferNeeded(33, false, false))
        assertTrue(notificationOfferNeeded(36, false, false))
        assertFalse(notificationOfferNeeded(36, false, true))
    }
    @Test fun existingPermissionNeverPromptsAgain() {
        assertFalse(notificationOfferNeeded(33, true, false))
        assertFalse(notificationOfferNeeded(36, true, true))
    }
}
