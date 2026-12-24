package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** Several addresses or numbers of a person in one text. */
class ContactLinesTest {
    @Test fun `addresses are split by lines and commas and numbers by lines alone`() {
        val text = " a@b.cz\n\nc@d.cz , e@f.cz,"
        assertEquals(listOf("a@b.cz", "c@d.cz", "e@f.cz"), ContactLines.read("emails", text))
        assertEquals(listOf("601 111, ext. 2", "602"), ContactLines.read("phones", "601 111, ext. 2\r\n602\n"))
        assertEquals(emptyList(), ContactLines.read("emails", " \n"))
        assertNull(ContactLines.read("note", text))
    }
}
