package cz.alldots.app.presentation

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.Schedule
import kotlin.test.Test
import kotlin.test.assertEquals

/** The day and the times of an event that runs past midnight, in a sheet that shows no end day. */
class ItemDetailsNightTest {
    private data class Case(val action: ItemDetailsAction, val stored: Schedule, val sent: Schedule)

    private fun sent(action: ItemDetailsAction, stored: Schedule): ItemChange? =
        ItemDetailsChanges.of(action, aTask("e1").copy(kind = ItemKind.EVENT, schedule = stored), ownValues = false)

    @Test fun `an event of one night keeps its length and an event of days its last day`() {
        val night = Schedule("2026-12-10", "23:30", "00:30", endDate = "2026-12-11")
        val evening = Schedule("2026-12-10", "20:00", "23:45")
        val trip = Schedule("2026-12-10", "10:00", "16:00", endDate = "2026-12-12")
        val cases = listOf(
            Case(
                ItemDetailsAction.SetDate("2026-12-09"),
                night,
                Schedule("2026-12-09", "23:30", "00:30", endDate = "2026-12-10"),
            ),
            Case(
                ItemDetailsAction.SetDate("2026-12-14"),
                night,
                Schedule("2026-12-14", "23:30", "00:30", endDate = "2026-12-15"),
            ),
            Case(ItemDetailsAction.SetTimeFrom("20:00"), night, Schedule("2026-12-10", "20:00", "21:00")),
            Case(ItemDetailsAction.SetTimeTo("00:45"), night, night.copy(timeTo = "00:45")),
            Case(ItemDetailsAction.SetTimeTo("23:45"), night, Schedule("2026-12-10", "23:30", "23:45")),
            Case(ItemDetailsAction.SetTimeTo("19:00"), evening, evening.copy(timeTo = "20:05")),
            Case(ItemDetailsAction.SetDate("2026-12-11"), trip, trip.copy(date = "2026-12-11")),
            Case(ItemDetailsAction.SetTimeTo("09:00"), trip, trip.copy(timeTo = "10:05")),
        )
        for ((action, stored, expected) in cases) {
            assertEquals<ItemChange?>(ItemChange.Reschedule(expected), sent(action, stored), "$action of $stored")
        }
    }
}
