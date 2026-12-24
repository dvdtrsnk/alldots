package cz.alldots.app.presentation

import kotlin.test.Test
import kotlin.test.assertEquals

class MailAddressRuleTest {
    @Test fun `an address has one at sign with something on both sides and no space or comma`() {
        val cases = mapOf(
            "a@x.cz" to true, "a.b+c@x" to true, "" to false, "a" to false, "a@" to false, "@x.cz" to false,
            "a b@x.cz" to false, "a@b@c" to false, "a,b@x.cz" to false,
        )
        for ((text, accepted) in cases) assertEquals(accepted, MailAddressRule.accepts(text), text)
    }
}
