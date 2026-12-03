package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AttendanceAnswer
import cz.alldots.app.domain.EventAttendance
import cz.alldots.app.domain.EventAttendanceRepository
import cz.alldots.app.domain.RepositoryResult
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
 * later; answers are sent one after another, and one the server refuses is withdrawn and reported to [failed].
 * [changed] runs whenever what [shown] returns may have changed.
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
    private var job: Job? = null
    private val answers = Mutex()

    /** The attendance as the sheet shows it; `null` until read and for a meeting without attendees. */
    val shown: ItemAttendance? get() = attendance?.takeIf { it.attendees.isNotEmpty() }?.toItemAttendance(sent)

    /** The answer sent that no read has returned yet. */
    val sentReply: AttendanceReply? get() = sent?.toReply()

    fun load() {
        job?.cancel()
        job = scope.launch {
            val result = guarded { repository.attendance(eventId()) }
            ensureActive()
            if (result is RepositoryResult.Content) {
                attendance = result.value
                if (result.value.ownAnswer == sent) sent = null
                changed()
            }
        }
    }

    /** Answers with [reply]; [onlyOccurrence] is kept only for a recurring event. Nothing happens before a read. */
    fun answer(reply: AttendanceReply, onlyOccurrence: Boolean) {
        val current = attendance ?: return
        if (!current.canRespond) return
        val answer = reply.toAnswer()
        sent = answer
        changed()
        scope.launch {
            answers.withLock {
                val result = guarded { repository.respond(eventId(), answer, onlyOccurrence && current.recurring) }
                ensureActive()
                when (result) {
                    is RepositoryResult.Content -> Unit
                    is RepositoryResult.Failure -> refused(answer, result.kind)
                    null -> refused(answer, FailureKind.UNAVAILABLE)
                }
            }
        }
    }

    private fun refused(answer: AttendanceAnswer, kind: FailureKind) {
        if (sent == answer) sent = null
        failed(kind)
        changed()
    }
}
