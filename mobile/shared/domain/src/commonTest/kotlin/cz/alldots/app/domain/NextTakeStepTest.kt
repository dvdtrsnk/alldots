package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

/** The states of a take and what becomes of it in each, while its screen is open and as it goes. */
class NextTakeStepTest {
    private class Row(
        val moment: TakeMoment,
        val lost: Boolean,
        val readOnly: Boolean,
        val eventGone: Boolean,
        val here: TakeStep,
        val away: TakeStep,
    )

    private val both = listOf(false, true)

    private val rows = buildList {
        for (readOnly in both) {
            for (gone in both) {
                add(Row(TakeMoment.RUNNING, false, readOnly, gone, TakeStep.GO_ON, TakeStep.GO_ON))
                add(Row(TakeMoment.RUNNING, true, readOnly, gone, TakeStep.STOP, TakeStep.GO_ON))
                add(Row(TakeMoment.UPLOADING, false, readOnly, gone, TakeStep.GO_ON, TakeStep.GO_ON))
                add(Row(TakeMoment.UPLOADING, true, readOnly, gone, TakeStep.HAND_OVER, TakeStep.GO_ON))
                val kept = TakeStep.KEEP_FOR_ITS_PERSON
                add(Row(TakeMoment.WAITING, true, readOnly, gone, TakeStep.HAND_OVER, kept))
                val step = when {
                    readOnly -> TakeStep.HAND_OVER
                    gone -> TakeStep.HAND_OVER_EVENT_GONE
                    else -> TakeStep.GO_ON
                }
                add(Row(TakeMoment.WAITING, false, readOnly, gone, step, kept))
            }
        }
    }

    @Test fun `who is signed in is asked before the space and its event`() {
        assertEquals(TakeMoment.entries.size * 8, rows.size)
        for (row in rows) {
            val label = "${row.moment} lost=${row.lost} readOnly=${row.readOnly} eventGone=${row.eventGone}"
            for ((here, expected) in listOf(true to row.here, false to row.away)) {
                val step = nextTakeStep(row.moment, here, row.lost, row.readOnly, row.eventGone)
                assertEquals(expected, step, "$label here=$here")
            }
        }
    }

    @Test fun `a take of a space that ended is the person's own but while nobody can say what became of it`() {
        assertEquals(EndedSpaceTake.STAYS, takeOfEndedSpace(lost = null))
        assertEquals(EndedSpaceTake.OWN, takeOfEndedSpace(lost = true))
        assertEquals(EndedSpaceTake.OWN_WITH_ITS_EVENT, takeOfEndedSpace(lost = false))
    }

    @Test fun `a take left by its screen stays where it was made but for the reasons to make it the own one`() {
        // In this order: in a space, running, owed, session goes on, the space takes it no more.
        val rows = listOf(
            listOf(false, true, false, true, false) to false,
            listOf(true, true, false, true, false) to true,
            listOf(true, false, false, true, false) to false,
            listOf(false, false, true, false, false) to true,
            listOf(true, false, true, true, false) to true,
            listOf(true, false, false, true, true) to true,
            listOf(true, false, false, false, true) to false,
        )
        for ((case, isOwn) in rows) {
            assertEquals(isOwn, leftTakeIsOwn(case[0], case[1], case[2], case[3], case[4]), "$case")
        }
    }
}
