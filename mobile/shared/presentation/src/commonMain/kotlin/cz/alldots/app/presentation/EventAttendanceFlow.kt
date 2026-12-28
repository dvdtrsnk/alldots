package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AttendanceAnswer
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.EventInvitee
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.changed
import cz.alldots.app.domain.invitesByMail
import cz.alldots.app.domain.ownAnswer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The attendance of the event a Podrobnosti sheet shows. [eventId] is the id to read and answer under, asked at each
 * call (an occurrence stored by a write changes it). A read replaces one still on its way and a failed read keeps what
 * was read before. An answer shows at once and stays shown until a read returns it, because the provider applies it
 * later. Invitees added or removed show at once, until the first read that starts after the server took the change
 * replaces them with what it holds. Answers and changes are sent one after another, and one the server refuses is
 * withdrawn and reported to [failed]. [changed] runs whenever [shown] or [saving] may have changed.
 */
internal class EventAttendanceFlow(
    private val repository: EventAttendanceRepository,
    private val scope: CoroutineScope,
    private val eventId: () -> String,
    private val changed: () -> Unit,
    private val failed: (FailureKind) -> Unit,
) {
    private var attendance: EventAttendance? = null
    private var sent: AttendanceAnswer? = null
    private val pending = mutableListOf<InviteeChange>()
    private var job: Job? = null
    private val answers = Mutex()
    private var pendingWrites = 0

    /** Whether an answer or a change of the invitees is being sent. */
    val saving: Boolean get() = pendingWrites > 0

    /** The attendance as the sheet shows it; `null` until read and for an event without attendees it cannot invite to. */
    val shown: ItemAttendance?
        get() = attendance
            ?.let { read -> pending.fold(read) { shown, change -> shown.changed(change.add, change.remove) } }
            ?.shownAttendance(sent)

    /** The answer sent that no read has returned yet. */
    val sentReply: AttendanceReply? get() = sent?.toReply()

    /** Takes the sheet's action for the attendance; any other action is not its concern. */
    fun handle(action: ItemDetailsAction) {
        when (action) {
            is ItemDetailsAction.AnswerAttendance -> answer(action.reply, action.onlyOccurrence)
            is ItemDetailsAction.Invite -> change(
                add = action.invitees.map { it.toEventInvitee() },
                remove = emptyList(),
                onlyOccurrence = action.onlyOccurrence,
                mailboxId = action.mailboxId,
            )
            is ItemDetailsAction.RemoveAttendee ->
                change(emptyList(), listOf(action.address), action.onlyOccurrence, mailboxId = null)
            else -> Unit
        }
    }

    fun load() {
        job?.cancel()
        val settled = pending.filter { it.accepted }
        job = scope.launch {
            val result = guarded { repository.attendance(eventId()) }
            ensureActive()
            if (result is RepositoryResult.Content) {
                attendance = result.value
                if (result.value.ownAnswer == sent) sent = null
                pending.removeAll(settled)
                changed()
            }
        }
    }

    /**
     * Invites [add] and removes the attendees with the addresses [remove], each only where the attendance allows it.
     * [onlyOccurrence] is kept only for a recurring event that does not invite by mail; [mailboxId] is the mailbox an
     * event that invites by mail sends from. Nothing happens before a read.
     */
    fun change(add: List<EventInvitee>, remove: List<String>, onlyOccurrence: Boolean, mailboxId: String?) {
        val current = attendance?.takeIf { it.allows(add, remove) } ?: return
        val change = InviteeChange(add, remove)
        pending += change
        val occurrence = onlyOccurrence && current.recurring && !current.invitesByMail
        send({ repository.changeInvitees(eventId(), add, remove, occurrence, mailboxId) }) { refusal ->
            if (refusal == null) change.accepted = true else pending.remove(change)
        }
    }

    /** Answers with [reply]; [onlyOccurrence] is kept only for a recurring event. Nothing happens before a read. */
    fun answer(reply: AttendanceReply, onlyOccurrence: Boolean) {
        val current = attendance ?: return
        if (!current.canRespond) return
        val answer = reply.toAnswer()
        sent = answer
        send({ repository.respond(eventId(), answer, onlyOccurrence && current.recurring) }) { refusal ->
            if (refusal != null && sent == answer) sent = null
        }
    }

    /**
     * Sends [call] once those before it are answered; [ended] then runs with the reason it was refused for, or `null`
     * when the server took it.
     */
    private fun send(call: suspend () -> RepositoryResult<*>, ended: (FailureKind?) -> Unit) {
        pendingWrites += 1
        changed()
        scope.launch {
            answers.withLock {
                val result = guarded(call)
                ensureActive()
                pendingWrites -= 1
                val refusal = when (result) {
                    is RepositoryResult.Content -> null
                    is RepositoryResult.Failure -> result.kind
                    null -> FailureKind.UNAVAILABLE
                }
                ended(refusal)
                refusal?.let(failed)
                changed()
            }
        }
    }

    /** Whether [add] and [remove] change something that the attendance lets the person change. */
    private fun EventAttendance.allows(add: List<EventInvitee>, remove: List<String>): Boolean {
        val invites = add.isEmpty() || canInvite
        val removes = remove.isEmpty() || canRemove
        return (add.isNotEmpty() || remove.isNotEmpty()) && invites && removes
    }

    /** One change of the invitees as it was sent; [accepted] once the server took it. Compared by identity. */
    private class InviteeChange(val add: List<EventInvitee>, val remove: List<String>) {
        var accepted = false
    }
}

/** The attendance as a screen shows it; `null` for an event without attendees that the person cannot invite to. */
internal fun EventAttendance.shownAttendance(sent: AttendanceAnswer? = null): ItemAttendance? =
    takeIf { it.attendees.isNotEmpty() || it.canInvite }?.toItemAttendance(sent)
