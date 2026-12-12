package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.InviteeCandidate
import cz.alldots.app.domain.InviteeCandidateKind
import cz.alldots.app.domain.InviteeSearch
import cz.alldots.app.domain.MailboxRepository
import cz.alldots.app.domain.PeopleDirectory
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Picks whom to invite to an event, the way the iOS Calendar does: People are searched by name, e-mail address and
 * phone number as the person types, each e-mail address of a person is its own row, a typed address can be invited as
 * it is, and a typed number finds the people who have it; whoever has no address can only be sent a message, which the
 * app offers outside this ViewModel. The picked invitees stay until confirmed. [invitesByMail] is an event outside an
 * account calendar: every invitee must be a person, so confirming first creates one for each address without, and
 * when the person has several mailboxes with an address one of them must be chosen. Otherwise confirming creates a
 * person only for an address the person asked to save to People.
 */
class InviteePickerViewModel internal constructor(
    private val people: PeopleDirectory,
    private val mailboxes: MailboxRepository,
    private val invitesByMail: Boolean,
) : ScreenViewModel<InviteePickerState, InviteePickerAction, InviteePickerEffect>(InviteePickerState()) {
    private var candidates: List<InviteeCandidate> = emptyList()
    private var searchJob: Job? = null

    init {
        if (invitesByMail) loadMailboxes()
    }

    override fun onAction(action: InviteePickerAction) {
        if (isClosed) return
        when (action) {
            is InviteePickerAction.Search -> search(action.text)
            InviteePickerAction.Retry -> search(state.value.query)
            is InviteePickerAction.Toggle -> toggle(action.address)
            is InviteePickerAction.SetSaveToPeople -> publish { picked ->
                picked.map {
                    val chosen = it.address.equals(action.address, ignoreCase = true) && it.canChooseSave
                    if (chosen) it.copy(savesToPeople = action.save) else it
                }
            }
            is InviteePickerAction.SelectMailbox -> {
                update { it.copy(mailboxId = action.mailboxId) }
                publish()
            }
            InviteePickerAction.Confirm -> confirm()
            InviteePickerAction.DismissNotice -> update { it.copy(notice = null) }
        }
    }

    private fun search(text: String) {
        searchJob?.cancel()
        if (text.isBlank()) {
            candidates = emptyList()
            update { it.copy(query = text, phase = InviteeSearchPhase.IDLE, failure = null) }
            publish()
            return
        }
        update { it.copy(query = text, phase = InviteeSearchPhase.SEARCHING, failure = null) }
        searchJob = viewModelScope.launch {
            // Typing goes on: only the text the person stopped at is searched.
            delay(SEARCH_DELAY_MILLIS)
            val result = guarded { people.search(text.trim()) }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    candidates = InviteeSearch.candidates(text, result.value)
                    update { it.copy(phase = InviteeSearchPhase.READY) }
                }
                is RepositoryResult.Failure -> failSearch(result.kind)
                null -> failSearch(null)
            }
            publish()
        }
    }

    private fun failSearch(kind: FailureKind?) {
        candidates = emptyList()
        update { it.copy(phase = InviteeSearchPhase.ERROR, failure = kind) }
    }

    private fun toggle(address: String) {
        val row = candidates.firstOrNull { it.address.equals(address, ignoreCase = true) }
        val rowAddress = row?.address
        publish { picked ->
            when {
                picked.any { it.address.equals(address, ignoreCase = true) } ->
                    picked.filterNot { it.address.equals(address, ignoreCase = true) }
                row != null && rowAddress != null -> picked + PickedInvitee(
                    address = rowAddress,
                    name = row.name,
                    personId = row.personId,
                    savesToPeople = row.personId == null && invitesByMail,
                    canChooseSave = row.personId == null && !invitesByMail,
                )
                else -> picked
            }
        }
    }

    private fun loadMailboxes() {
        viewModelScope.launch {
            val result = guarded { mailboxes.mailboxes() }
            ensureActive()
            when (result) {
                is RepositoryResult.Content -> {
                    val senders = result.value.mapNotNull { account ->
                        account.primaryAddress?.let { InviteMailbox(account.id, account.name, it) }
                    }
                    update {
                        when (senders.size) {
                            0 -> it.copy(noMailbox = true)
                            1 -> it.copy(mailboxId = senders.single().id)
                            else -> it.copy(mailboxes = senders)
                        }
                    }
                }
                is RepositoryResult.Failure -> update { it.copy(notice = result.kind) }
                null -> update { it.copy(notice = FailureKind.UNAVAILABLE) }
            }
            publish()
        }
    }

    private fun confirm() {
        val current = state.value
        if (!current.canConfirm) return
        update { it.copy(saving = true) }
        publish()
        viewModelScope.launch {
            val saved = mutableListOf<PickedInvitee>()
            for (invitee in current.picked) {
                if (!invitee.savesToPeople || invitee.personId != null) {
                    saved += invitee
                    continue
                }
                val result = guarded { people.create(invitee.name ?: invitee.address, invitee.address) }
                ensureActive()
                when (result) {
                    is RepositoryResult.Content ->
                        saved += invitee.copy(personId = result.value.id, canChooseSave = false)
                    is RepositoryResult.Failure, null -> {
                        // The people created so far keep their id, so confirming again does not create them twice.
                        val created = saved.associateBy { it.address }
                        update { state ->
                            state.copy(
                                picked = state.picked.map { created[it.address] ?: it },
                                saving = false,
                                notice = (result as? RepositoryResult.Failure)?.kind ?: FailureKind.UNAVAILABLE,
                            )
                        }
                        publish()
                        return@launch
                    }
                }
            }
            update { it.copy(picked = saved, saving = false) }
            publish()
            val invitees = saved.map { Invitee(it.address, it.name, it.personId) }
            emit(InviteePickerEffect.Confirmed(invitees, current.mailboxId))
        }
    }

    /** Shows the rows of the last search with what is picked, after [pick] changed the picked invitees. */
    private fun publish(pick: (List<PickedInvitee>) -> List<PickedInvitee> = { it }) {
        update { previous ->
            val picked = pick(previous.picked)
            previous.copy(
                rows = candidates.map { it.toRow(picked) },
                picked = picked,
                canConfirm = picked.isNotEmpty() && !previous.saving &&
                    (!invitesByMail || previous.mailboxId != null),
            )
        }
    }

    private companion object {
        const val SEARCH_DELAY_MILLIS = 250L
    }
}

private fun InviteeCandidate.toRow(picked: List<PickedInvitee>) = InviteeRow(
    kind = when (kind) {
        InviteeCandidateKind.PERSON_ADDRESS -> InviteeRowKind.PERSON_ADDRESS
        InviteeCandidateKind.NEW_ADDRESS -> InviteeRowKind.NEW_ADDRESS
        InviteeCandidateKind.MESSAGE -> InviteeRowKind.MESSAGE
    },
    name = name,
    address = address,
    phone = phone,
    personId = personId,
    picked = address != null && picked.any { it.address.equals(address, ignoreCase = true) },
)
