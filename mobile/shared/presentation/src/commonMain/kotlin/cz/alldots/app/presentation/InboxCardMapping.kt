package cz.alldots.app.presentation

import cz.alldots.app.domain.InboxApproval
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxCardKind
import cz.alldots.app.domain.InboxCardStatus
import cz.alldots.app.domain.InboxContext
import cz.alldots.app.domain.InboxControl
import cz.alldots.app.domain.InboxField
import cz.alldots.app.domain.InboxFieldKeys
import cz.alldots.app.domain.InboxGroup
import cz.alldots.app.domain.InboxOrigin
import cz.alldots.app.domain.InboxReadiness
import cz.alldots.app.domain.InboxRisk
import cz.alldots.app.domain.readiness
import cz.alldots.app.domain.visibleFields
import cz.alldots.app.domain.visibleGroups

/**
 * The field of the project of a card whose editor has none: it lists the shared projects alone, so that the card can
 * still go into one. Its empty label is the screen's to name.
 */
private val ADDED_PROJECT_FIELD =
    InboxField(InboxFieldKeys.PROJECT, InboxControl.SELECT, optionsSource = InboxFieldKeys.PROJECT)

/** Whether the editor of the card shows a project field of its own. */
internal fun InboxCard.hasProjectField(): Boolean = visibleFields().any { it.key == InboxFieldKeys.PROJECT }

/**
 * The groups of fields the card shows: those of its editor, and last the [ADDED_PROJECT_FIELD] for a card that may go
 * into a space, has no project field and is not a recording, when the person owns a shared project.
 */
internal fun InboxModel.groupsOf(card: InboxCard): List<InboxGroup> {
    val groups = card.visibleGroups()
    val adds = card.space != null && owned.isNotEmpty() && card.kind != InboxCardKind.RECORDING &&
        !card.hasProjectField()
    return if (adds) groups + InboxGroup("sharedProject", listOf(ADDED_PROJECT_FIELD)) else groups
}

/** Every field the card shows, in order. */
internal fun InboxModel.fieldsOf(card: InboxCard): List<InboxField> = groupsOf(card).flatMap { it.fields }

/** Every card of the stack as the screen shows it, the top one first. */
internal fun InboxModel.cardStates(): List<InboxCardState> = cards.map { cardState(it) }

internal fun InboxModel.cardState(card: InboxCard): InboxCardState {
    val speaker = card.context as? InboxContext.Speaker
    val meeting = card.context as? InboxContext.Meeting
    val target = destinationTarget(card)
    val groups = groupStates(card, groupsOf(card))
    return InboxCardState(
        id = card.id,
        type = card.kind.toType(),
        baseType = card.baseKind.toType(),
        phase = card.status.toPhase(),
        approvable = card.readiness(answersOf(card.id)).toApprovable(),
        origin = card.origin?.toState(),
        targets = card.targets.map { it.label },
        invalidText = card.invalid?.text,
        invalidField = card.invalid?.field,
        approval = card.approval?.toState(),
        groups = groups,
        quotes = speaker?.quotes.orEmpty(),
        reason = speaker?.reason ?: meeting?.reason,
        edited = card.editedKeys.isNotEmpty(),
        saving = (writing[card.id] ?: 0) > 0,
        destination = destinationState(card, target, groups),
        refusal = refusals[card.id],
        confirming = card.id == confirming?.cardId,
    )
}

/** The owned shared project the card goes into; `null` for one that stays personal. */
private fun InboxModel.destinationTarget(card: InboxCard): InboxSpaceTarget? {
    val chosen = destinations[card.id]?.takeIf { card.space != null } ?: return null
    val shared = owned.firstOrNull { it.space.id == chosen.spaceId } ?: return null
    return InboxSpaceTarget(chosen.spaceId, shared.name, chosen.project)
}

private fun InboxModel.destinationState(
    card: InboxCard,
    target: InboxSpaceTarget?,
    groups: List<InboxGroupState>,
): InboxDestinationState? {
    val fit = card.space
    if (fit == null || target == null) return null
    return InboxDestinationState(
        target = target,
        omitted = fit.omitted.filterNotNull(),
        omitsUnnamed = null in fit.omitted,
        shared = fit.sharedBeside(groups),
    )
}

private fun InboxOrigin.toState(): InboxOriginState = when (this) {
    is InboxOrigin.Capture -> InboxOriginState(
        kind = InboxOriginKind.CAPTURE,
        itemId = itemId,
        text = text,
        date = date,
        time = time,
        typeLabel = typeLabel,
        typeEmoji = typeEmoji,
        name = null,
        sourceKind = null,
        threadTitle = null,
        heartbeatName = null,
        mcpClientName = null,
        attachments = attachments.map { it.toState() },
    )
    is InboxOrigin.Transcript -> InboxOriginState(
        kind = InboxOriginKind.TRANSCRIPT,
        itemId = null,
        text = null,
        date = date,
        time = null,
        typeLabel = null,
        typeEmoji = null,
        name = name,
        sourceKind = null,
        threadTitle = null,
        heartbeatName = null,
        mcpClientName = null,
        attachments = emptyList(),
    )
    is InboxOrigin.Run -> InboxOriginState(
        kind = InboxOriginKind.RUN,
        itemId = null,
        text = null,
        date = null,
        time = null,
        typeLabel = null,
        typeEmoji = null,
        name = null,
        sourceKind = sourceKind,
        threadTitle = threadTitle,
        heartbeatName = heartbeatName,
        mcpClientName = mcpClientName,
        attachments = emptyList(),
    )
}

private fun InboxApproval.toState() = InboxApprovalState(
    risk = when (risk) {
        InboxRisk.IRREVERSIBLE -> InboxRiskLevel.IRREVERSIBLE
        InboxRisk.OUTBOUND -> InboxRiskLevel.OUTBOUND
        InboxRisk.BREAKS_LINK -> InboxRiskLevel.BREAKS_LINK
        InboxRisk.WRITE -> InboxRiskLevel.WRITE
    },
    operation = operation,
    reason = reason,
)

private fun InboxCardStatus.toPhase() = when (this) {
    InboxCardStatus.PROPOSED -> InboxCardPhase.PROPOSED
    InboxCardStatus.COMPUTING -> InboxCardPhase.COMPUTING
    InboxCardStatus.COMPUTE_FAILED -> InboxCardPhase.COMPUTE_FAILED
    InboxCardStatus.NEEDS_CLARIFICATION -> InboxCardPhase.NEEDS_CLARIFICATION
    InboxCardStatus.INVALID -> InboxCardPhase.INVALID
    InboxCardStatus.PENDING -> InboxCardPhase.PENDING
}

private fun InboxReadiness.toApprovable() = when (this) {
    InboxReadiness.READY -> InboxApprovable.READY
    InboxReadiness.MISSING_FIELDS -> InboxApprovable.MISSING_FIELDS
    InboxReadiness.COMPUTING -> InboxApprovable.COMPUTING
    InboxReadiness.COMPUTE_FAILED -> InboxApprovable.COMPUTE_FAILED
    InboxReadiness.INVALID -> InboxApprovable.INVALID
    InboxReadiness.UNSUPPORTED -> InboxApprovable.UNSUPPORTED
}

/** The kinds have the same names in the domain and on the screen; a test holds every one of them to it. */
private val TYPES = InboxCardKind.entries.associateWith { InboxCardType.valueOf(it.name) }

private fun InboxCardKind.toType(): InboxCardType = TYPES.getValue(this)
