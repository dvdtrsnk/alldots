package cz.alldots.app.presentation

/** What of the person's own is asked about before it is brought into a shared project. */
enum class BringKind { PERSON, COMPANY, HEALTH_RECORD }

enum class BringPhase { ASKING, BRINGING, FAILED }

/**
 * The question before the person's own item [name] is brought into a shared project, where every member sees it whole:
 * with its notes when [hasNotes], with [companies] companies of a person and [files] files of a health record. After
 * [BringPhase.FAILED] it can be confirmed again.
 */
data class BringQuestion(
    val name: String,
    val kind: BringKind,
    val hasNotes: Boolean,
    val companies: Int,
    val files: Int,
    val phase: BringPhase,
)

/**
 * The question before a health record is taken out of the project [projectName] for everybody; [others] when it is
 * another member's record.
 */
data class RecordTakeOut(val projectName: String, val others: Boolean)

private const val PEOPLE = "people"
private const val COMPANIES = "companies"
internal const val HEALTH_RECORDS = "healthRecords"

/** The databases whose items are brought into a shared project as copies, by their key. */
internal fun bringKindOf(databaseKey: String?): BringKind? = when (databaseKey) {
    PEOPLE -> BringKind.PERSON
    COMPANIES -> BringKind.COMPANY
    HEALTH_RECORDS -> BringKind.HEALTH_RECORD
    else -> null
}
