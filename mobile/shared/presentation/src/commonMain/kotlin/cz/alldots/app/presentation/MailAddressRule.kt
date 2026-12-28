package cz.alldots.app.presentation

/** What a message can be addressed to; an editor that reads recipients out of a text asks it too. */
object MailAddressRule {
    private val pattern = Regex("^[^\\s@,]+@[^\\s@,]+$")

    fun accepts(text: String): Boolean = pattern.matches(text)
}
