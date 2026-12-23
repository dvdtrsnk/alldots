package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class SempProjectAgentModelsTest {
    @Test fun `each changed part moves onto a newer version unless that one changed it differently`() {
        val from = SempGuidance("Help", "- read", "", "Czech")
        val typed = from.copy(purpose = "Mine", allowed = "- mine")
        val cases = listOf(
            from to SempGuidanceRebase(typed, lost = false),
            from.copy(general = "Short") to SempGuidanceRebase(typed.copy(general = "Short"), lost = false),
            typed to SempGuidanceRebase(typed, lost = false),
            from.copy(allowed = "- write") to SempGuidanceRebase(typed.copy(allowed = "- write"), lost = true),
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
