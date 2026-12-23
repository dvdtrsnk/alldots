package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class SempProjectAgentModelsTest {
    @Test fun `guidance moves onto a newer version unless both changed the same part`() {
        val from = SempGuidance("Help", "- read", "", "Czech")
        val typed = from.copy(purpose = "Mine")
        val cases = listOf(
            from to typed,
            from.copy(allowed = "- write", general = "Short") to
                SempGuidance(purpose = "Mine", allowed = "- write", notAllowed = "", general = "Short"),
            typed.copy(notAllowed = "- delete") to typed.copy(notAllowed = "- delete"),
            from.copy(purpose = "Theirs") to null,
        )
        for ((onto, expected) in cases) assertEquals(expected, typed.rebased(from, onto), "$onto")
    }

    @Test fun `only a task that is on and that no event starts runs on request`() {
        val cases = listOf(
            Triple(true, false, true),
            Triple(true, true, false),
            Triple(false, false, false),
            Triple(false, true, false),
        )
        for ((enabled, onEvent, runs) in cases) {
            assertEquals(runs, sempTaskCanRun(enabled, onEvent), "$enabled $onEvent")
        }
    }
}
