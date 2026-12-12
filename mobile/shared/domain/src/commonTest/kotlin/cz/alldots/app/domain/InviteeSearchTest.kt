package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

private val EVA = PersonContact("p-eva", "Eva", listOf("eva@work.test", "eva@home.test"), listOf("+420 601 123 456"))
private val KAREL = PersonContact("p-karel", "Karel", emptyList(), listOf("602000111", "777 000 111"))
private val NOBODY = PersonContact("p-none", "Nobody", emptyList(), emptyList())

class InviteeSearchTest {
    private fun row(kind: InviteeCandidateKind, name: String?, address: String?, phone: String?, personId: String?) =
        InviteeCandidate(kind, name, address, phone, personId)

    @Test fun `typed text is an e-mail address or a phone number only in its full form`() {
        listOf("a@b.cz" to true, " eva@work.test " to true, "eva@work" to false, "a b@c.cz" to false, "eva" to false)
            .forEach { (text, expected) -> assertEquals(expected, InviteeSearch.isEmailAddress(text), text) }
        listOf(
            "601123456" to true,
            "+420 601 123 456" to true,
            "(601) 123-456" to true,
            "60112345" to false,
            "601 123 45a" to false,
        ).forEach { (text, expected) -> assertEquals(expected, InviteeSearch.isPhoneNumber(text), text) }
    }

    @Test fun `every address of a person is a row and a person without one is a message row`() {
        assertEquals(
            listOf(
                row(InviteeCandidateKind.PERSON_ADDRESS, "Eva", "eva@work.test", null, "p-eva"),
                row(InviteeCandidateKind.PERSON_ADDRESS, "Eva", "eva@home.test", null, "p-eva"),
                row(InviteeCandidateKind.MESSAGE, "Karel", null, "602000111", "p-karel"),
                row(InviteeCandidateKind.MESSAGE, "Nobody", null, null, "p-none"),
            ),
            InviteeSearch.candidates("e", listOf(EVA, KAREL, NOBODY)),
        )
    }

    @Test fun `a typed address comes first unless a person found has it`() {
        assertEquals(
            listOf(row(InviteeCandidateKind.NEW_ADDRESS, null, "new@x.test", null, null)),
            InviteeSearch.candidates(" new@x.test ", emptyList()),
        )
        assertEquals(2, InviteeSearch.candidates("EVA@HOME.test", listOf(EVA)).size)
    }

    @Test fun `a typed number keeps the people who have it and is a message row when nobody does`() {
        assertEquals(
            listOf(
                row(InviteeCandidateKind.PERSON_ADDRESS, "Eva", "eva@work.test", null, "p-eva"),
                row(InviteeCandidateKind.PERSON_ADDRESS, "Eva", "eva@home.test", null, "p-eva"),
            ),
            InviteeSearch.candidates("00420601123456", listOf(EVA, KAREL)),
        )
        assertEquals(
            listOf(row(InviteeCandidateKind.MESSAGE, "Karel", null, "777 000 111", "p-karel")),
            InviteeSearch.candidates("777 000 111", listOf(EVA, KAREL)),
        )
        assertEquals(
            listOf(row(InviteeCandidateKind.MESSAGE, null, null, "123456789", null)),
            InviteeSearch.candidates("123456789", listOf(EVA)),
        )
    }
}
