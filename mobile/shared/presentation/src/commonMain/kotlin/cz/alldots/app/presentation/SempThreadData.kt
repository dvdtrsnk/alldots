package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.SEMP_MAX_CONTEXT
import cz.alldots.app.domain.SempContextRef
import cz.alldots.app.domain.SempMentionText
import cz.alldots.app.domain.SempMessage
import cz.alldots.app.domain.SempMessageStatus
import cz.alldots.app.domain.SempRefInput
import cz.alldots.app.domain.SempRefKind
import cz.alldots.app.domain.SempRevertNotice
import cz.alldots.app.domain.SempRole
import cz.alldots.app.domain.SempRunStep
import cz.alldots.app.domain.SempRunStepState
import cz.alldots.app.domain.SempStatusSummary
import cz.alldots.app.domain.SempStepStatus
import cz.alldots.app.domain.SempThread
import cz.alldots.app.domain.SempThreadKind
import cz.alldots.app.domain.SempTimeline
import kotlinx.datetime.Instant
import kotlin.time.Duration.Companion.seconds

/** How long a message may wait for its turn before the chat says that nobody has taken it up. */
private val TURN_PATIENCE = 60.seconds

/** A message of the person on its way to the server, or one that did not get there. */
internal data class SempLocalMessage(
    val id: String,
    val text: String,
    val attachments: List<SempAttachment>,
    val refs: List<SempRefInput>,
    val delivery: SempDelivery,
    val failure: FailureKind?,
    val files: List<SempChip> = emptyList(),
)

/** The steps of one run as the person opened them. */
internal data class SempOpenedRun(val phase: SempStepsPhase, val steps: List<SempRunStep>)

/**
 * Everything a chat screen is made of, as the ViewModel holds it: the server's answers, the messages that are still
 * on their way, and what the person opened. [render] turns it into the state the screen shows; keeping the two apart
 * makes every change a plain copy of this value.
 *
 * [spaces] says of the spaces of the hand-offs whether the person has them; one that is not there is not known.
 */
internal data class SempThreadData(
    val phase: SempThreadPhase = SempThreadPhase.LOADING,
    val failure: FailureKind? = null,
    val type: SempThreadType = SempThreadType.CHAT,
    val thread: SempThread? = null,
    val title: String? = null,
    val subject: SempSubject? = null,
    val tickRunning: Boolean = false,
    val triggerFailed: Boolean = false,
    val newest: List<SempMessage> = emptyList(),
    val older: List<SempMessage> = emptyList(),
    val olderCursor: String? = null,
    val newestCursor: String? = null,
    val loadingOlder: Boolean = false,
    val locals: List<SempLocalMessage> = emptyList(),
    val approvals: Map<String, SempApprovalItem> = emptyMap(),
    val opened: Map<String, SempOpenedRun> = emptyMap(),
    val summary: SempStatusSummary? = null,
    val attachments: List<SempAttachment> = emptyList(),
    val closedNotices: Set<String> = emptySet(),
    val actionFailed: Boolean = false,
    val actionFailure: FailureKind? = null,
    val spaces: Map<String, Boolean> = emptyMap(),
    val asking: Boolean = false,
    /** When the server last told about the thread, on the clock of the device. */
    val askedAt: Instant? = null,
    /** When each reply that waits for its turn was first read, on the same clock as [askedAt]; the server's may differ. */
    val queuedSince: Map<String, Instant> = emptyMap(),
    val files: List<SempLocalFile> = emptyList(),
    val mention: SempMentionState? = null,
    /** The replies whose changes are being taken back. */
    val reverting: Set<String> = emptySet(),
    /** What the reverts answered while this chat is open, by reply. */
    val reverted: Map<String, SempRevertNotice> = emptyMap(),
) {
    /** How many objects the next message already takes. */
    val attached: Int get() = attachments.size + files.count { it.phase != SempFilePhase.FAILED }

    /** Whether something besides text would go out with the next message. */
    val hasSendables: Boolean
        get() = type == SempThreadType.CHAT && (attachments.isNotEmpty() || files.any { it.upload != null })

    /** Whether the next message cannot go yet, whatever it says: a file the person attached would be left behind. */
    val sendBlocked: Boolean
        get() = locals.any { it.delivery == SempDelivery.SENDING } || type == SempThreadType.CHAT &&
            (files.any { it.phase != SempFilePhase.READY } || attached > SEMP_MAX_CONTEXT)

    /** The messages a person sees: the newest page over the older pages already read. */
    val messages: List<SempMessage>
        get() = SempTimeline.visible((older + newest).distinctBy { it.id })

    val awaitsReply: Boolean get() = SempTimeline.awaitsReply(messages) || tickRunning

    val threadId: String? get() = thread?.id

    /** Whether the reply [message] has waited for its turn longer than the chat finds usual. */
    fun isNotTaken(message: SempMessage): Boolean {
        val since = queuedSince[message.id]
        return askedAt != null && since != null && askedAt - since >= TURN_PATIENCE
    }
}

internal fun SempThreadData.render(): SempThreadState {
    val visible = messages
    val lastAssistant = visible.lastOrNull { it.role == SempRole.ASSISTANT }?.id
    val tick = thread?.tick
    return SempThreadState(
        phase = phase,
        failure = failure,
        type = type,
        threadId = threadId,
        title = title ?: thread?.title,
        subject = subject,
        tick = tick?.let {
            SempTickInfo(it.name, it.projectName, it.enabled, it.canTrigger, tickRunning, triggerFailed)
        },
        entries = visible.map { it.toEntry(this, it.id == lastAssistant) } + locals.map { it.toEntry() },
        hasOlder = olderCursor != null,
        loadingOlder = loadingOlder,
        attachments = if (type == SempThreadType.CHAT) attachments else emptyList(),
        canAttach = type == SempThreadType.CHAT,
        sending = locals.any { it.delivery == SempDelivery.SENDING },
        notice = summary?.toNotice(closedNotices),
        actionFailed = actionFailed,
        actionFailure = actionFailure,
        asking = asking,
        files = if (type == SempThreadType.CHAT) {
            files.map { SempFile(it.key, it.name, it.mimeType, it.phase, it.problem) }
        } else {
            emptyList()
        },
        mention = mention,
        hasSendables = hasSendables,
        sendBlocked = sendBlocked,
    )
}

private fun SempStatusSummary.toNotice(closed: Set<String>): SempNotice? {
    val id = bannerProblemId ?: return null
    return if (id in closed) null else SempNotice(id, bannerTitle.orEmpty(), bannerText.orEmpty())
}

private fun SempLocalMessage.toEntry(): SempEntry {
    val read = SempMentionText.read(text)
    return SempEntry(
        id = id,
        role = SempEntryRole.USER,
        text = read.text,
        mentions = read.mentions.map { SempEntryMention(it.start, it.length, it.itemId, null) },
        systemKey = null,
        chips = attachments.map { SempChip(it.kind, it.title, true) } + files,
        delivery = delivery,
        deliveryFailure = failure,
        replyPhase = SempReplyPhase.DONE,
        run = null,
        changes = emptyList(),
        approvals = emptyList(),
        failure = null,
        incomplete = false,
        canRegenerate = false,
    )
}

private fun SempMessage.toEntry(data: SempThreadData, isLastAssistant: Boolean): SempEntry {
    val entry = baseEntry(data, isLastAssistant)
    if (role != SempRole.USER) return entry.copy(chips = context.map { it.toChip() })
    val read = SempMentionText.read(text.orEmpty())
    val mentioned = read.mentions.map { it.itemId }.toSet()
    return entry.copy(
        text = text?.let { read.text },
        mentions = read.mentions.map { mention ->
            val key = context.firstOrNull { it.id == mention.itemId }?.databaseKey
            SempEntryMention(mention.start, mention.length, mention.itemId, key)
        },
        // A mentioned object is shown where it was mentioned, not a second time beside the text.
        chips = context.filterNot { it.kind == SempRefKind.ITEM && it.id in mentioned }.map { it.toChip() },
    )
}

private fun SempMessage.baseEntry(data: SempThreadData, isLastAssistant: Boolean): SempEntry = SempEntry(
    id = id,
    role = when (role) {
        SempRole.USER -> SempEntryRole.USER
        SempRole.ASSISTANT -> SempEntryRole.ASSISTANT
        SempRole.SYSTEM -> SempEntryRole.SYSTEM
    },
    text = text,
    systemKey = systemKey,
    chips = emptyList(),
    delivery = null,
    deliveryFailure = null,
    replyPhase = when (status) {
        SempMessageStatus.QUEUED -> SempReplyPhase.THINKING
        SempMessageStatus.RUNNING -> SempReplyPhase.WORKING
        SempMessageStatus.DONE -> SempReplyPhase.DONE
        SempMessageStatus.ERROR -> SempReplyPhase.FAILED
    },
    run = toRunChip(data),
    changes = changes.map {
        it.toCard(reverted = it.revertedAt != null || it.itemId in data.reverted[id]?.undone.orEmpty())
    },
    undo = toUndo(data),
    approvals = steps.mapNotNull { step -> step.approvalRequestId?.let { data.approvals[it] } },
    failure = error?.let { SempReplyFailure(it.code, it.message) },
    incomplete = incomplete,
    canRegenerate = role == SempRole.ASSISTANT && status == SempMessageStatus.DONE && isLastAssistant,
    handoff = handoff?.toCard(data.spaces),
    createdAt = createdAt,
    notTaken = data.isNotTaken(this),
)

private fun SempMessage.toRunChip(data: SempThreadData): SempRunChip? {
    val runId = agentRunId
    if (runId == null || role != SempRole.ASSISTANT || steps.isEmpty()) return null
    val opened = data.opened[id]
    val waiting = steps.any { it.approval?.status == PENDING_APPROVAL }
    val failed = status == SempMessageStatus.ERROR || incomplete || steps.any { it.status == SempStepStatus.ERROR }
    return SempRunChip(
        runId = runId,
        messageId = id,
        stepCount = steps.size,
        durationMs = steps.sumOf { it.durationMs },
        state = when {
            waiting -> SempRunChipState.WAITING_APPROVAL
            failed -> SempRunChipState.FAILED
            else -> SempRunChipState.OK
        },
        expanded = opened != null,
        stepsPhase = opened?.phase ?: SempStepsPhase.NONE,
        steps = opened?.steps.orEmpty().map { it.toLine() },
    )
}

private const val PENDING_APPROVAL = "pending"

private fun SempRunStep.toLine() = SempStepLine(
    id = id,
    state = when (state) {
        SempRunStepState.RUNNING -> SempLineState.RUNNING
        SempRunStepState.OK -> SempLineState.OK
        SempRunStepState.ERROR -> SempLineState.ERROR
        SempRunStepState.WAITING_APPROVAL -> SempLineState.WAITING_APPROVAL
    },
    title = title,
    summary = summary ?: targetName,
    durationMs = durationMs,
)

private fun SempContextRef.toChip() = SempChip(
    kind = when (kind) {
        SempRefKind.MAIL_THREAD, SempRefKind.MAIL_ATTACHMENT -> SempTargetKind.MAIL
        SempRefKind.AGENT_RUN -> SempTargetKind.RUN
        SempRefKind.BLOCK -> SempTargetKind.NOTE
        SempRefKind.TRANSCRIPT_SEGMENT -> SempTargetKind.RECORDING
        SempRefKind.ITEM -> targetKindOf(databaseKey)
        SempRefKind.APPROVAL_REQUEST, SempRefKind.OTHER -> SempTargetKind.OTHER
    },
    label = label,
    exists = exists,
    itemId = id.takeIf { kind == SempRefKind.ITEM },
    databaseKey = databaseKey,
)

/** The kind of object the items of a database are, from the canonical key of that database. */
fun targetKindOf(databaseKey: String?): SempTargetKind = TARGET_KINDS[databaseKey] ?: SempTargetKind.OTHER

private val TARGET_KINDS: Map<String?, SempTargetKind> = mapOf(
    "tasks" to SempTargetKind.TASK,
    "events" to SempTargetKind.EVENT,
    "projects" to SempTargetKind.PROJECT,
    "people" to SempTargetKind.PERSON,
    "companies" to SempTargetKind.COMPANY,
    "files" to SempTargetKind.FILE,
    "journal" to SempTargetKind.JOURNAL,
    "healthRecords" to SempTargetKind.HEALTH,
    "inbox" to SempTargetKind.INBOX,
    "transcripts" to SempTargetKind.RECORDING,
    "recipes" to SempTargetKind.RECIPE,
    "books" to SempTargetKind.BOOK,
    "movies" to SempTargetKind.MOVIE,
    "pages" to SempTargetKind.PAGE,
)

internal fun SempThreadKind.toType(): SempThreadType = when (this) {
    SempThreadKind.CHAT -> SempThreadType.CHAT
    SempThreadKind.ITEM -> SempThreadType.ITEM
    SempThreadKind.TICK -> SempThreadType.TICK
}
