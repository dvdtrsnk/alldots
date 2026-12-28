package cz.alldots.app.domain

/** A person of the People database with the e-mail addresses and phone numbers the item holds, in its order. */
data class PersonContact(
    val id: String,
    val name: String,
    val addresses: List<String>,
    val phones: List<String>,
)

/** The properties of a person that hold several addresses or numbers in one text, and how such a text is read. */
object ContactLines {
    const val EMAILS_KEY = "emails"
    const val PHONES_KEY = "phones"

    /**
     * The addresses or numbers [text], the value of [propertyKey], holds: `emails` one per line or comma-separated,
     * `phones` one per line. `null` for any other property.
     */
    fun read(propertyKey: String, text: String): List<String>? = when (propertyKey) {
        EMAILS_KEY -> text.split('\n', ',')
        PHONES_KEY -> text.lines()
        else -> null
    }?.map(String::trim)?.filter(String::isNotEmpty)
}

/** The People database as the invitee picker searches and adds to it. */
interface PeopleDirectory {
    /** The people whose name, e-mail address or phone number matches [text], by name. */
    suspend fun search(text: String): RepositoryResult<List<PersonContact>>

    /** Creates a person named [name] who has the e-mail address [address]. */
    suspend fun create(name: String, address: String): RepositoryResult<PersonContact>
}

/**
 * What a row of the invitee search offers: an address of a person ([PERSON_ADDRESS]), an address typed that no person
 * found has ([NEW_ADDRESS]), or a person or a typed number without an address, who can only be sent a message
 * ([MESSAGE]).
 */
enum class InviteeCandidateKind { PERSON_ADDRESS, NEW_ADDRESS, MESSAGE }

/**
 * One row of the invitee search. [address] is set for an address row; [phone] is the number a message goes to, when
 * one is known; [personId] is the People item the row is about.
 */
data class InviteeCandidate(
    val kind: InviteeCandidateKind,
    val name: String?,
    val address: String?,
    val phone: String?,
    val personId: String?,
)

/** How the invitee picker reads what the person types and turns the people found into rows. */
object InviteeSearch {
    private val emailAddress = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")
    private val phoneNumber = Regex("^\\+?[\\d ()/-]+$")
    private const val PHONE_DIGITS = 9

    fun isEmailAddress(text: String): Boolean = emailAddress.matches(text.trim())

    /** At least nine digits, written with an optional leading plus, spaces, brackets, slashes or dashes. */
    fun isPhoneNumber(text: String): Boolean {
        val trimmed = text.trim()
        return phoneNumber.matches(trimmed) && trimmed.count(Char::isDigit) >= PHONE_DIGITS
    }

    /**
     * The rows for [query] from [people], the answer of the People search for it. Each e-mail address of a person is
     * its own row; a person without one is a message row. A typed address no person has comes first as a new address.
     * A typed phone number keeps the people who have it (the last nine digits agree, so a country code may differ);
     * when nobody has it, the number itself is a message row.
     */
    fun candidates(query: String, people: List<PersonContact>): List<InviteeCandidate> {
        val typed = query.trim()
        val phone = typed.takeIf(::isPhoneNumber)
        val found = if (phone == null) people else people.filter { it.phones.any { sameNumber(it, phone) } }
        val rows = found.flatMap { person ->
            if (person.addresses.isEmpty()) {
                listOf(
                    InviteeCandidate(
                        InviteeCandidateKind.MESSAGE,
                        person.name,
                        null,
                        phone ?: person.phones.firstOrNull(),
                        person.id,
                    ),
                )
            } else {
                person.addresses.map { address ->
                    InviteeCandidate(InviteeCandidateKind.PERSON_ADDRESS, person.name, address, null, person.id)
                }
            }
        }
        val newAddress = typed.takeIf { isEmailAddress(it) && rows.none { row -> row.address.equals(it, true) } }
        return buildList {
            if (newAddress != null) {
                add(InviteeCandidate(InviteeCandidateKind.NEW_ADDRESS, null, newAddress, null, null))
            }
            addAll(rows)
            if (phone != null && found.isEmpty()) {
                add(InviteeCandidate(InviteeCandidateKind.MESSAGE, null, null, phone, null))
            }
        }
    }

    private fun sameNumber(stored: String, typed: String): Boolean {
        val a = stored.filter(Char::isDigit)
        val b = typed.filter(Char::isDigit)
        val long = a.length >= PHONE_DIGITS && b.length >= PHONE_DIGITS
        return long && a.takeLast(PHONE_DIGITS) == b.takeLast(PHONE_DIGITS)
    }
}
