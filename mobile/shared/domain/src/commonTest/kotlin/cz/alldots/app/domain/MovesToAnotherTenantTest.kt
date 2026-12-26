package cz.alldots.app.domain

import cz.alldots.app.core.ProjectRef
import kotlin.test.Test
import kotlin.test.assertEquals

class MovesToAnotherTenantTest {
    private val own = ProjectRef("own", "Own", null)
    private val shared = ProjectRef("shared", "Shared", null, spaceId = "s1")
    private val space = Tenant.Space("s1")

    private data class Case(
        val from: Tenant,
        val current: String?,
        val projectId: String?,
        val chosen: ProjectRef?,
        val moves: Boolean,
    )

    @Test
    fun aChoiceIsAMoveOnlyWhenItTakesTheItemToAnotherTenant() {
        val cases = listOf(
            Case(Tenant.Personal, null, "own", own, moves = false),
            Case(Tenant.Personal, "own", null, null, moves = false),
            Case(Tenant.Personal, "own", "shared", shared, moves = true),
            Case(space, "shared", "shared", shared, moves = false),
            Case(space, "shared", null, null, moves = true),
            Case(space, null, null, null, moves = false),
            Case(space, "shared", "own", own, moves = true),
            Case(space, "shared", "gone", null, moves = false),
        )
        cases.forEach { case ->
            val moves = movesToAnotherTenant(case.from, case.current, case.projectId, case.chosen)
            assertEquals(case.moves, moves, "$case")
        }
    }
}
