package cz.alldots.app.presentation

import kotlin.test.Test
import kotlin.test.assertEquals

/** The kind of object behind the canonical key of a database. */
class SempTargetKindTest {
    @Test fun `each database gives the kind of its items and any other key none of its own`() {
        val kinds = mapOf(
            "tasks" to SempTargetKind.TASK,
            "transcripts" to SempTargetKind.RECORDING,
            "recipes" to SempTargetKind.RECIPE,
            "books" to SempTargetKind.BOOK,
            "movies" to SempTargetKind.MOVIE,
            "pages" to SempTargetKind.PAGE,
            "plants" to SempTargetKind.OTHER,
            null to SempTargetKind.OTHER,
        )
        assertEquals(kinds, kinds.mapValues { (key, _) -> targetKindOf(key) })
    }
}
