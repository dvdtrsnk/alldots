package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import kotlin.test.Test
import kotlin.test.assertEquals

class TaskMovesTest {
    private val current = ProjectRef("shared", "Cottage", spaceId = "s1")
    private val sibling = ProjectRef("roof", "Roof", spaceId = "s1")
    private val other = ProjectRef("flat", "Flat", spaceId = "s2")
    private val own = ProjectRef("home", "Home")

    private class Case(val name: String, val chosenId: String?, val chosen: ProjectRef?, val leaves: Boolean)

    @Test
    fun aTaskOfASharedProjectLeavesItsTenantForAnotherOneOnly() {
        val cases = listOf(
            Case("its own project", current.id, current, false),
            Case("another of its tenant", sibling.id, sibling, false),
            Case("another shared project", other.id, other, true),
            Case("a personal project", own.id, own, true),
            Case("no project", null, null, true),
            Case("a project nobody offers", "gone", null, false),
        )
        for (case in cases) {
            assertEquals(case.leaves, taskLeavesTenant("s1", current.id, case.chosenId, case.chosen), case.name)
        }
    }

    @Test
    fun aPersonalTaskLeavesItsTenantForASharedProjectOnly() {
        val cases = listOf(
            Case("a shared project", other.id, other, true),
            Case("a personal project", "garden", ProjectRef("garden", "Garden"), false),
            Case("no project", null, null, false),
        )
        for (case in cases) {
            assertEquals(case.leaves, taskLeavesTenant(null, own.id, case.chosenId, case.chosen), case.name)
        }
    }
}
