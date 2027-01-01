package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.SpaceMember
import cz.alldots.app.domain.SpaceMemberState
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.launch

/**
 * Picks members of a space for a member property such as the assignees of a task. It starts from the members [initial]
 * holds, lists the active members of the space, and ends with [MemberPickerEffect.Confirmed] holding exactly the
 * members that are marked. A former member who is marked can be unmarked and then is not listed again. On every change
 * the window learns of ([changes]) the list is read again in place: the marks stay, and a failed read changes nothing.
 */
class MemberPickerViewModel internal constructor(
    private val directory: SpaceDirectory,
    initial: List<String>,
    changes: Flow<Unit> = emptyFlow(),
) : ScreenViewModel<MemberPickerState, MemberPickerAction, MemberPickerEffect>(MemberPickerState()) {
    private val chosen = LinkedHashSet(initial)
    private var members: List<SpaceMember> = emptyList()
    private var loadJob: Job? = null
    private var rereadJob: Job? = null

    init {
        load()
        reloadOnChanges(changes, reading = { rereadJob }, ::reread)
    }

    override fun onAction(action: MemberPickerAction) {
        if (isClosed) return
        when (action) {
            MemberPickerAction.Retry -> load()
            is MemberPickerAction.Toggle -> toggle(action.userId)
            MemberPickerAction.Confirm -> if (state.value.phase == MemberPickerPhase.CONTENT) {
                emit(MemberPickerEffect.Confirmed(chosen.toList()))
            }
        }
    }

    private fun load() {
        loadJob?.cancel()
        rereadJob?.cancel()
        update { MemberPickerState() }
        loadJob = viewModelScope.launch {
            val read = directory.members()
            ensureActive()
            if (read == null) {
                update { it.copy(phase = MemberPickerPhase.ERROR, failure = FailureKind.UNAVAILABLE) }
            } else {
                show(read)
            }
        }
    }

    private fun reread() {
        rereadJob?.cancel()
        rereadJob = viewModelScope.launch {
            // The read under way may have begun before the change.
            loadJob?.join()
            val read = directory.members()
            ensureActive()
            if (read != null) show(read)
        }
    }

    private fun show(read: List<SpaceMember>) {
        members = read
        update { it.copy(phase = MemberPickerPhase.CONTENT, failure = null, rows = rows()) }
    }

    private fun toggle(userId: String) {
        val member = members.firstOrNull { it.userId == userId } ?: return
        when {
            userId in chosen -> chosen.remove(userId)
            member.state == SpaceMemberState.ACTIVE -> chosen.add(userId)
            else -> return
        }
        update { it.copy(rows = rows()) }
    }

    private fun rows(): List<MemberPickerRow> = members
        .filter { it.state == SpaceMemberState.ACTIVE || it.userId in chosen }
        .sortedBy { it.toView().name.lowercase() }
        .map { MemberPickerRow(it.toView(), it.userId in chosen) }
}
