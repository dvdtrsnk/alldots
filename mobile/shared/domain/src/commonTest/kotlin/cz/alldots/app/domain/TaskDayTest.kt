package cz.alldots.app.domain

import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TimelineVisibility
import kotlin.test.Test
import kotlin.test.assertEquals

private const val ME = "me"
private const val OTHER = "other"

class TaskDayTest {
    private fun item(kind: ItemKind, visibility: TimelineVisibility?, assignees: List<String>) = WorkItem(
        kind,
        "i",
        "1",
        "Item",
        Schedule("2026-12-25", null, null),
        timelineVisibility = visibility,
        assignees = assignees,
    )

    @Test fun `an item is in the day of the person by their own value and else by whom it is assigned to`() {
        val none = emptyList<String>()
        val mine = listOf(ME)
        val both = listOf(ME, OTHER)
        val theirs = listOf(OTHER)
        val assignees = listOf(none, mine, both, theirs)
        val cases = listOf(
            Triple(ItemKind.TASK, null, listOf(true, true, true, false)),
            Triple(ItemKind.TASK, TimelineVisibility.SHOWN, listOf(true, true, true, true)),
            Triple(ItemKind.TASK, TimelineVisibility.HIDDEN, listOf(false, false, false, false)),
            Triple(ItemKind.EVENT, null, listOf(true, true, true, true)),
            Triple(ItemKind.EVENT, TimelineVisibility.SHOWN, listOf(true, true, true, true)),
            Triple(ItemKind.EVENT, TimelineVisibility.HIDDEN, listOf(false, false, false, false)),
        )

        cases.forEach { (kind, visibility, expected) ->
            val actual = assignees.map { item(kind, visibility, it).isInDayOf(ME) }
            assertEquals(expected, actual, "$kind $visibility")
        }
    }

    @Test fun `a person nobody knows leaves no item out by its assignees`() {
        assertEquals(true, item(ItemKind.TASK, null, listOf(OTHER)).isInDayOf(null))
    }

    @Test fun `a new task of a shared project is its maker's unless they chose`() {
        val space = Tenant.Space("s")
        val cases = listOf(
            Triple(null, space, ME) to listOf(ME),
            Triple(null, space, null) to emptyList(),
            Triple(null, Tenant.Personal, ME) to emptyList(),
            Triple(emptyList<String>(), space, ME) to emptyList(),
            Triple(listOf(ME, OTHER), space, ME) to listOf(ME, OTHER),
            Triple(listOf(OTHER), space, ME) to listOf(OTHER),
        )

        cases.forEach { (input, expected) ->
            val (chosen, tenant, me) = input
            assertEquals(expected, assigneesOfNew(chosen, tenant, me), "$input")
        }
    }
}
