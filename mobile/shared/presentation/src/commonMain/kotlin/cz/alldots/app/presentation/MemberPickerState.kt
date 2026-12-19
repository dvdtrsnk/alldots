package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind

enum class MemberPickerPhase { LOADING, CONTENT, ERROR }

/** A member the picker lists; [chosen] marks the ones that are assigned. */
data class MemberPickerRow(val member: MemberView, val chosen: Boolean)

/**
 * The members of a space to pick from: the active ones, and a former member only while that member is chosen, so the
 * assignment can be taken away.
 */
data class MemberPickerState(
    val phase: MemberPickerPhase = MemberPickerPhase.LOADING,
    val failure: FailureKind? = null,
    val rows: List<MemberPickerRow> = emptyList(),
)

sealed interface MemberPickerAction {
    data object Retry : MemberPickerAction

    /** Marks or unmarks a member; a former member who is not chosen cannot be marked. */
    data class Toggle(val userId: String) : MemberPickerAction

    /** Hands the chosen members to the screen that opened the picker. */
    data object Confirm : MemberPickerAction
}

sealed interface MemberPickerEffect {
    /** The members the person ended with, their user ids. */
    data class Confirmed(val userIds: List<String>) : MemberPickerEffect
}
