package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxSpaceRefusal
import cz.alldots.app.core.ProjectRef

enum class InboxPhase { LOADING, CONTENT, ERROR }

/** The kind of a card, which decides how it is presented. */
enum class InboxCardType {
    TASK, EVENT, PAGE, JOURNAL, PROJECT, COMPANY, PERSON, HEALTH, FILE, RECORDING, MCP,
    INVALID, CLARIFY, TRANSCRIPT_EVENT, SPEAKER, APPROVAL, UNSUPPORTED,
}

/** Where a card stands; [PENDING] is the only phase of an approval of Semp. */
enum class InboxCardPhase { PROPOSED, COMPUTING, COMPUTE_FAILED, NEEDS_CLARIFICATION, INVALID, PENDING }

/** Whether a card may be approved now, and if not, why. */
enum class InboxApprovable { READY, MISSING_FIELDS, COMPUTING, COMPUTE_FAILED, INVALID, UNSUPPORTED }

enum class InboxFieldType { TEXT, AREA, DATE, DATETIME, SELECT, MULTI, TOGGLE, SEG, COLOR, SECRET, INFO, CHOICE, TILE }

enum class InboxKeyboard { TEXT, EMAIL, URL, TEL }

enum class InboxRiskLevel { IRREVERSIBLE, OUTBOUND, BREAKS_LINK, WRITE }

enum class InboxOriginKind { CAPTURE, TRANSCRIPT, RUN }

/** What went wrong that the person should hear about; [InboxState.problemFailure] says why when it is known. */
enum class InboxProblem { EDIT, DECISION, UNDO, RECOMPUTE }

enum class InboxPickerPhase { LOADING, READY, ERROR }

/**
 * One choice of a picker, a segmented control, a colour row or a list of choices. [id] is `null` for the "none"
 * choice. [label] is empty for a static option whose text the screen knows by its [id].
 */
data class InboxChoiceItem(
    val id: String?,
    val label: String,
    val color: String?,
    val initials: String?,
    val hint: String?,
    val date: String?,
    val timeFrom: String?,
    val timeTo: String?,
    val selected: Boolean,
    val disabled: Boolean,
    val suggested: Boolean,
    val none: Boolean,
    val isNew: Boolean,
)

/**
 * One control of a card and what it holds. Which members matter follows [type]: [text] for a text, a Markdown text or
 * the label of a read-only note; [flag] for a switch, and for a secret whether one is typed; [date] and [time] for a
 * date and the time of a date-and-time (which has none while [showTime] is `false`); [selected] and [options] for
 * every control that chooses. [label] is empty for a field the app declares itself, whose text the screen knows by
 * its [key].
 */
data class InboxFieldState(
    val key: String,
    val type: InboxFieldType,
    val keyboard: InboxKeyboard,
    val label: String,
    val placeholder: String?,
    val required: Boolean,
    val missing: Boolean,
    val edited: Boolean,
    val text: String,
    val flag: Boolean,
    val date: String?,
    val time: String?,
    val showTime: Boolean,
    val selected: List<InboxChoiceItem>,
    val options: List<InboxChoiceItem>,
    val needsPicker: Boolean,
    val info: String?,
)

data class InboxGroupState(val key: String, val fields: List<InboxFieldState>)

/**
 * What a card was made from. Which members matter follows [kind]; [itemId] is the Inbox item and
 * [attachments] are the files of a capture.
 */
data class InboxOriginState(
    val kind: InboxOriginKind,
    val itemId: String?,
    val text: String?,
    val date: String?,
    val time: String?,
    val typeLabel: String?,
    val typeEmoji: String?,
    val name: String?,
    val sourceKind: String?,
    val threadTitle: String?,
    val heartbeatName: String?,
    val mcpClientName: String?,
    val attachments: List<AttachmentState>,
)

data class InboxApprovalState(val risk: InboxRiskLevel, val operation: String, val reason: String?)

/** The space and its project a card goes into. */
data class InboxSpaceTarget(val spaceId: String, val spaceName: String, val project: ProjectRef)

/** A value the members of a space will read. [content] is [FieldContent.Empty] for one the app cannot write as text. */
data class InboxSharedValue(val key: String, val label: String, val content: FieldContent)

/** An item a card creates beside its own, by its [name] and its [database], `null` where one is not known. */
data class InboxSharedItem(val name: String?, val database: String?, val values: List<InboxSharedValue>)

/**
 * What the members of a space will read of a card and its editor does not show: [values] of the card's own item, the
 * other [items] it creates, and with [hasUnnamed] values of either whose property has no name.
 */
data class InboxSharedContent(
    val values: List<InboxSharedValue>,
    val items: List<InboxSharedItem>,
    val hasUnnamed: Boolean,
)

/**
 * Where a card that may go into a space goes: into [target], or into the personal tenant when it is `null`. [omitted]
 * names the values of the card that would stay behind; [omitsUnnamed] is `true` when some of them have no name.
 * [shared] is `null` without a [target] and when the card shows everything the members will read.
 */
data class InboxDestinationState(
    val target: InboxSpaceTarget?,
    val omitted: List<String>,
    val omitsUnnamed: Boolean,
    val shared: InboxSharedContent?,
)

/**
 * One card of the stack. [destination] is `null` for a card that cannot go into a space and for a person who owns none.
 * [refusal] says why the last confirmation of the card into a space was refused, until the person chooses a destination
 * or confirms again. [confirming] is `true` while a decision on it, an approval or a discard, waits for the server's
 * own answer; the card cannot be changed then.
 */
data class InboxCardState(
    val id: String,
    val type: InboxCardType,
    val baseType: InboxCardType,
    val phase: InboxCardPhase,
    val approvable: InboxApprovable,
    val origin: InboxOriginState?,
    val targets: List<String>,
    val invalidText: String?,
    val invalidField: String?,
    val approval: InboxApprovalState?,
    val groups: List<InboxGroupState>,
    val quotes: List<String>,
    val reason: String?,
    val edited: Boolean,
    val saving: Boolean,
    val destination: InboxDestinationState?,
    val refusal: InboxSpaceRefusal?,
    val confirming: Boolean,
)

/**
 * The item a decision created or changed, which the toast offers to show. [spaceId] is set for an item in a space, and
 * [spaceName] with it while the person still owns that space.
 */
data class InboxResultState(
    val label: String,
    val databaseKey: String?,
    val itemId: String?,
    val spaceId: String?,
    val spaceName: String?,
)

/** The picker of the field [key] of the card [cardId], open over the card. */
data class InboxPickerState(
    val cardId: String,
    val key: String,
    val multi: Boolean,
    val phase: InboxPickerPhase,
    val options: List<InboxChoiceItem>,
)

/**
 * The choice of the destination of the card [cardId]: the [spaces] the person owns, the one being picked ([spaceId],
 * `null` before one is) and its open [projects].
 */
data class InboxDestinationPicker(
    val cardId: String,
    val spaces: List<ShareSpace>,
    val spaceId: String?,
    val projects: List<ProjectRef>,
    val projectsPhase: ChoicesPhase,
)

/**
 * The Inbox: the cards that wait for a decision, the top one first. [handled] and [dropped] count what the person
 * decided in this visit, for the summary shown once the stack is empty. [attachment] is the attachment of a card's
 * source the person opened, while it is made ready, shown or failed. [kept] names the items that the last Undo of a
 * confirmation into a space left in the space. [changedItem] names, next to the problem [InboxProblem.UNDO], the item
 * of a space whose change by a member refused the Undo.
 */
data class InboxState(
    val phase: InboxPhase = InboxPhase.LOADING,
    val failure: FailureKind? = null,
    val cards: List<InboxCardState> = emptyList(),
    val handled: Int = 0,
    val dropped: Int = 0,
    val canUndo: Boolean = false,
    val refreshing: Boolean = false,
    val busy: Boolean = false,
    val result: InboxResultState? = null,
    val problem: InboxProblem? = null,
    val problemFailure: FailureKind? = null,
    val picker: InboxPickerState? = null,
    val attachment: AttachmentPreviewState? = null,
    val destinations: InboxDestinationPicker? = null,
    val kept: List<String> = emptyList(),
    val changedItem: String? = null,
)
