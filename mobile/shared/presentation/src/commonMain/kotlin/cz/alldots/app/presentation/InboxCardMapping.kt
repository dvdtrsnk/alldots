package cz.alldots.app.presentation

import cz.alldots.app.domain.InboxApproval
import cz.alldots.app.domain.InboxCard
import cz.alldots.app.domain.InboxCardKind
import cz.alldots.app.domain.InboxCardStatus
import cz.alldots.app.domain.InboxContext
import cz.alldots.app.domain.InboxOrigin
import cz.alldots.app.domain.InboxReadiness
import cz.alldots.app.domain.InboxRisk
import cz.alldots.app.domain.readiness
import cz.alldots.app.domain.visibleGroups
import cz.alldots.app.domain.visibleGroupsInSpace

/** Every card of the stack as the screen shows it, the top one first. */
internal fun InboxModel.cardStates(): List<InboxCardState> = cards.map { cardState(it) }

internal fun InboxModel.cardState(card: InboxCard): InboxCardState {
    val speaker = card.context as? InboxContext.Speaker
    val meeting = card.context as? InboxContext.Meeting
    val target = destinationTarget(card)
    val groups = groupStates(card, if (target == null) card.visibleGroups() else card.visibleGroupsInSpace())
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

/** The project of an owned space the card goes into; `null` for one that stays personal. */
private fun InboxModel.destinationTarget(card: InboxCard): InboxSpaceTarget? {
    val chosen = destinations[card.id]?.takeIf { card.space != null } ?: return null
    return spaces.firstOrNull { it.id == chosen.spaceId }?.let { InboxSpaceTarget(it.id, it.name, chosen.project) }
}

private fun InboxModel.destinationState(
    card: InboxCard,
    target: InboxSpaceTarget?,
    groups: List<InboxGroupState>,
): InboxDestinationState? {
    val fit = card.space
    if (fit == null || spaces.isEmpty()) return null
    return InboxDestinationState(
        target = target,
        omitted = fit.omitted.filterNotNull(),
        omitsUnnamed = null in fit.omitted,
        shared = target?.let { fit.sharedBeside(groups) },
    )
}

/** The open choice of a destination as the screen shows it. */
internal fun InboxModel.destinationPicker(): InboxDestinationPicker? = picking?.let {
    InboxDestinationPicker(it.cardId, spaces, it.spaceId, it.projects, it.phase)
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
