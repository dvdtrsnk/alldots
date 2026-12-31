package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class SempChangeReviewTest {
    private fun change(kind: SempChangeKind, reviewable: Boolean) =
        SempChange("i1", "d1", kind, "Plan", "tasks", active = true, reviewable = reviewable)

    @Test
    fun `only a reviewable change of an item that is still there and was not taken back can be reviewed`() {
        listOf(
            Case(SempChangeKind.UPDATED, reviewable = true, reverted = false, expected = true),
            Case(SempChangeKind.DELETED, reviewable = true, reverted = false, expected = false),
            Case(SempChangeKind.UPDATED, reviewable = true, reverted = true, expected = false),
            Case(SempChangeKind.UPDATED, reviewable = false, reverted = false, expected = false),
        ).forEach { case ->
            assertEquals(case.expected, change(case.kind, case.reviewable).canReview(case.reverted), case.toString())
        }
    }

    private data class Case(
        val kind: SempChangeKind,
        val reviewable: Boolean,
        val reverted: Boolean,
        val expected: Boolean,
    )
}
