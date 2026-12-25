package cz.alldots.app.data

import kotlin.test.Test
import kotlin.test.assertEquals

class WrittenTextTest {
    private class Case(val name: String, val base: String?, val text: String, val written: String)

    @Test fun `only the lines the person added are theirs`() {
        val cases = listOf(
            Case("added", "a\nb", "a\nb\nc", "c"),
            Case("changed", "a\nb", "a\nB", "B"),
            Case("in order", "b", "c\nb\na", "c\na"),
            Case("repeated once more", "a\nb", "a\nb\na", "a"),
            Case("repeated as often", "a\na", "a\na", ""),
            Case("only removed", "a\nb\nc", "a\nc", ""),
            Case("no base", null, "a\nb", "a\nb"),
        )
        for (case in cases) assertEquals(case.written, writtenBeyond(case.base, case.text), case.name)
    }
}
