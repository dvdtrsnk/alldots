package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.KeptTake
import cz.alldots.app.domain.RecordingDelivery
import cz.alldots.app.domain.RecordingUpload
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SignedInPerson
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceTakes
import cz.alldots.app.domain.TakeKeeper
import cz.alldots.app.domain.TakeMoment
import cz.alldots.app.domain.TakeStep
import cz.alldots.app.domain.WrittenFor
import cz.alldots.app.domain.leftTakeIsOwn
import cz.alldots.app.domain.nextTakeStep
import cz.alldots.app.domain.takeLeavesSpace
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** How often the clock and the level of a take are read. */
internal const val RECORDER_TICK_MILLIS = 100L

/** How many level readings the waveform keeps. */
internal const val RECORDER_LEVEL_COUNT = 40

/**
 * Makes a recording: asks for the microphone, runs the take (start, pause, resume, stop), and sends the file to the
 * server, as [RecordingUpload] does for the calendar event [eventId] when one is named, with [pageOf] naming its page.
 *
 * It acts only on the recording it began itself: while another recorder's runs, a start is refused
 * ([RecorderProblem.ANOTHER_RECORDING]) and changes nothing about that one ([Microphone]).
 *
 * A recording belongs to the person signed in when it began ([signedIn], [TakePerson]), and with nobody signed in none
 * begins and no file is taken. Only a session of that person
 * carries it: who is signed in is asked before each upload and again when one did not succeed, and the requests name
 * the account of that session, whichever one the screen belongs to. When it is somebody else, or nobody, the device
 * keeps the recording as that person's own and the recorder says so ([RecorderState.keptForItsPerson]). One it cannot
 * keep stays as a failed upload, which a retry tries to keep again; closing the screen tries once more. What becomes of
 * a recording while the screen is open is [nextTakeStep].
 *
 * A recording the device ends by itself, running or paused, ends as [RecorderAction.Stop] ends one, and the recorder says
 * that it was interrupted ([RecorderState.interrupted]).
 *
 * Only the person throws a recording away ([RecorderAction.Discard]). The device keeps each file before it is uploaded
 * ([takes] of a space, else [ownKeeper]), and a screen that goes, or [RecorderAction.Leave], closes the microphone,
 * ends an upload under way and leaves the kept copy to the device, which sends it ([leftTakeIsOwn] says as what). A
 * file the device cannot keep, or whose person it has no name for, is uploaded all the same and goes with its screen.
 *
 * In a space ([access], and [accessNow] for the session of now) a member who can only read starts, imports and retries
 * nothing, but for keeping a recording whose person is not signed in; a take they have goes on, and they can throw it
 * away. With [takes] the take is handed over to the person's own recordings, once: when the person loses the space,
 * which also ends a running or paused take and is not said here, when they can only read it at the stop or after an
 * upload that did not succeed, which is said ([RecorderState.ownPlace]), when its event is gone, which is not said, and
 * when the screen is closed with the microphone open. A file of a gone event that could not be kept or handed over,
 * while the person may still write in the space, stays with the screen; closing the screen tries once more. The role is
 * read from the server after a failed upload, and whenever the server is reached again while a failed file waits or a
 * take of a member who can only read runs.
 */
// The one owner of a take: each way it moves on or leaves the screen is a function, and each port of it is a parameter.
@Suppress("TooManyFunctions", "LongParameterList")
class RecorderViewModel internal constructor(
    private val eventId: String?,
    private val microphone: Microphone,
    private val recordings: RecordingsRepository,
    private val pageOf: suspend (eventId: String) -> RepositoryResult<String>,
    private val signedIn: () -> SignedInPerson?,
    access: SpaceAccess? = null,
    private val takes: SpaceTakes? = null,
    ownKeeper: TakeKeeper? = null,
    private val accessNow: () -> SpaceAccess? = { access },
) : ScreenViewModel<RecorderState, RecorderAction, RecorderEffect>(RecorderState()) {
    /** Whether whoever is signed in can only read: a right belongs to a session, and this screen can outlive one. */
    private val readOnly: Boolean get() = accessNow()?.readOnly?.value == true
    private val take = RecorderTake(viewModelScope, { isClosed }, ::abandoned, ::interrupted) { seconds, level ->
        update { it.copy(elapsedSeconds = seconds, levels = (it.levels + level).takeLast(RECORDER_LEVEL_COUNT)) }
    }
    private val keeper: TakeKeeper? = takes ?: ownKeeper
    private var uploadJob: Job? = null
    private var kept: CapturedAudio? = null

    /** The copy the device keeps of [kept], `null` when there is none. */
    private var held: KeptTake? = null

    /** Whether [kept] is to be the person's own because its event is gone, though it could not be handed over yet. */
    private var owed = false

    /** Whose the recording in hand is; before the first one, whoever is signed in as the screen opens. */
    private var person = TakePerson(signedIn, viewModelScope)

    /** Whether the person of [kept] was found not to be signed in, though the device could not keep it yet. */
    private var away = false

    /** Reading what the device notes with a take of the space. */
    private var preparing: Job? = null

    /** The question for the microphone that waits for its answer. */
    private var question: Any? = null

    /** Whether the device ended the recording in hand, or the one last in hand, and the person did nothing since. */
    private var wasInterrupted = false
    override val lifelong: (RecorderState) -> RecorderState get() = { it.copy(interrupted = wasInterrupted) }
    private val sending = RecordingUpload(recordings, eventId, pageOf, handsOver = takes != null)

    init {
        followReadOnly(access) { only ->
            if (only) viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) { decide() }
        }
        takes?.let { device ->
            preparing = viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) { device.prepare() }
            viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) { device.lost.collect { spaceEnded() } }
            viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
                device.changed.conflate().collect { if (roleDecides()) readRole() }
            }
        }
        viewModelScope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                leave()
            }
        }
    }

    override fun onAction(action: RecorderAction) {
        // Retrying a recording whose person is not signed in keeps it on the device, which takes no right to write.
        val keeps = action == RecorderAction.Retry && kept != null && (away || !person.sessionGoesOn())
        if (action.ignoredBy(this, readOnly && !keeps)) return
        forgetInterruption(action)
        when (action) {
            RecorderAction.Start -> start()
            RecorderAction.Pause -> setPaused(true)
            RecorderAction.Resume -> setPaused(false)
            RecorderAction.Stop -> stop()
            RecorderAction.Discard -> discard()
            RecorderAction.Leave -> leaveNow()
            RecorderAction.Retry -> retry()
            is RecorderAction.Import -> import(action.path)
        }
    }

    private fun start() {
        val phase = state.value.phase
        val free = phase == RecorderPhase.IDLE || (phase == RecorderPhase.FAILED && kept == null)
        if (question != null || !free) return
        val asked = Any()
        question = asked
        microphone.requestPermission { allowed -> if (question === asked) began(allowed) }
    }

    private fun began(allowed: Boolean) {
        question = null
        if (isClosed) return
        when {
            !allowed -> fail(RecorderProblem.PERMISSION_DENIED)
            microphone.isTaken -> fail(RecorderProblem.ANOTHER_RECORDING)
            else -> record()
        }
    }

    /** Opens the microphone for whoever is signed in, who is asked for first so that no recording is nobody's. */
    private fun record() {
        val owner = TakePerson(signedIn, viewModelScope, before = person)
        val recording = if (owner.isSomebody) microphone.open() else null
        if (recording == null) return fail(RecorderProblem.START_FAILED)
        person = owner
        take.begin(recording)
        kept = null
        owed = false
        away = false
        update { RecorderState(RecorderPhase.RECORDING) }
    }

    private fun setPaused(paused: Boolean) {
        val from = if (paused) RecorderPhase.RECORDING else RecorderPhase.PAUSED
        if (state.value.phase != from) return
        if (paused) take.pause() else take.resume()
        update { it.copy(phase = if (paused) RecorderPhase.PAUSED else RecorderPhase.RECORDING) }
    }

    private fun stop(byDevice: Boolean = false) {
        val phase = state.value.phase
        if (phase != RecorderPhase.RECORDING && phase != RecorderPhase.PAUSED) return
        update { it.copy(phase = RecorderPhase.SAVING) }
        val audio = take.end()
        wasInterrupted = byDevice && audio != null
        if (audio == null) fail(RecorderProblem.CAPTURE_FAILED) else upload(audio)
    }

    /** The device ended the running or paused recording by itself. */
    private fun interrupted() = stop(byDevice = true)

    /** The person did something since. It is the app that leaves a recording. */
    private fun forgetInterruption(action: RecorderAction) {
        if (!wasInterrupted || action == RecorderAction.Leave) return
        wasInterrupted = false
        update { it }
    }

    private fun discard() {
        when (state.value.phase) {
            RecorderPhase.RECORDING, RecorderPhase.PAUSED -> take.drop()
            RecorderPhase.FAILED -> throwAway()
            RecorderPhase.UPLOADING -> {
                uploadJob?.cancel()
                throwAway()
            }
            RecorderPhase.IDLE -> Unit
            RecorderPhase.SAVING -> return
        }
        question = null
        kept = null
        update { RecorderState() }
    }

    private fun throwAway() {
        kept?.let(microphone::delete)
        held?.drop()
        held = null
        owed = false
        away = false
    }

    private fun retry() {
        if (!state.value.canRetry) return
        val audio = kept
        if (audio == null) start() else upload(audio)
    }

    /** The file takes the place of a recording that still waits for the microphone. */
    private fun import(path: String) {
        if (state.value.phase != RecorderPhase.IDLE) return
        question = null
        val owner = TakePerson(signedIn, viewModelScope, before = person)
        val audio = if (owner.isSomebody) microphone.importFile(path) else null
        if (audio == null) {
            fail(RecorderProblem.IMPORT_FAILED)
        } else {
            person = owner
            upload(audio)
        }
    }

    private fun upload(audio: CapturedAudio) {
        kept = audio
        uploadJob?.cancel()
        val owner = person
        // A file that is there before the device can keep it waits for that. So does one whose session changed, for the
        // names that tell whether its person is signed in.
        val ready = owner.sessionGoesOn() && (keeper == null || (preparing?.isCompleted != false && owner.isNamed))
        if (ready && handedOverBeforeUpload(audio)) return
        update { RecorderState(RecorderPhase.UPLOADING, audio.durationSeconds) }
        uploadJob = viewModelScope.launch {
            if (keeper != null) {
                preparing?.join()
                owner.named()
            }
            val here = owner.here()
            when {
                here == null -> notSent(audio, owner, null, FailureKind.UNAUTHORIZED)
                ready || !handedOverBeforeUpload(audio) ->
                    withContext(WrittenFor(here.account)) { send(audio, owner, here) }
            }
        }
    }

    /** Sends [audio] with the session of [here], a sign-in of its [owner], which the coroutine works for. */
    private suspend fun send(audio: CapturedAudio, owner: TakePerson, here: SignedInPerson) {
        away = false
        val mine = held
        val result = answer { sending.send(audio) }
        val taken = result is Answer.Done && result.value == RecordingDelivery.Taken
        // Before the check for cancellation: a file the space has must not be sent to the person's own place too.
        // A take that is thrown away, handed over or followed by another one is not this upload's to drop.
        if (taken && kept === audio) {
            microphone.delete(audio)
            mine?.drop()
            held = null
            kept = null
            owed = false
        }
        currentCoroutineContext().ensureActive()
        when (result) {
            is Answer.Done -> when (val delivery = result.value) {
                RecordingDelivery.Taken -> {
                    update { RecorderState() }
                    emit(RecorderEffect.Uploaded)
                }
                is RecordingDelivery.EventGone -> notSent(audio, owner, here, delivery.failure, eventGone = true)
            }
            is Answer.Rejected -> notSent(audio, owner, here, result.kind)
        }
    }

    /** The upload of [audio], for which the sign-in [asked] was found, ended with [failure] or did not begin. */
    private suspend fun notSent(
        audio: CapturedAudio,
        owner: TakePerson,
        asked: SignedInPerson?,
        failure: FailureKind?,
        eventGone: Boolean = false,
    ) {
        val here = owner.here()
        currentCoroutineContext().ensureActive()
        // A request held back because the session changed says nothing of the event.
        val gone = eventGone && here?.account == asked?.account
        val done = when (nextTakeStep(TakeMoment.WAITING, here != null, lost(), readOnly, gone)) {
            TakeStep.KEEP_FOR_ITS_PERSON -> return keepForItsPerson(audio, failure)
            TakeStep.HAND_OVER -> handOverKept()
            TakeStep.HAND_OVER_EVENT_GONE -> handOverOwed()
            TakeStep.GO_ON, TakeStep.STOP -> false
        }
        if (!done) {
            fail(RecorderProblem.UPLOAD_FAILED, failure)
            // A file waits here: a member made a viewer meanwhile is learned of, so that it is handed over.
            if (takes != null && kept != null) viewModelScope.launch { readRole() }
        }
    }

    /**
     * Something that decides about the recording in hand may have changed: the space was lost, or the role was read.
     * Who is signed in is asked first.
     */
    private suspend fun decide() {
        val owner = person
        if (moment() == null) return
        val here = owner.here()
        val moment = moment()
        // Another recording may have begun while the names were read.
        if (moment == null || person !== owner) return
        when (nextTakeStep(moment, here != null, lost(), readOnly)) {
            TakeStep.STOP -> stop()
            TakeStep.HAND_OVER -> handOverKept()
            TakeStep.KEEP_FOR_ITS_PERSON -> kept?.takeIf { !away }?.let { keepForItsPerson(it, state.value.failure) }
            TakeStep.GO_ON, TakeStep.HAND_OVER_EVENT_GONE -> Unit
        }
    }

    /** Where the recording in hand is, `null` when there is none. */
    private fun moment(): TakeMoment? = when (state.value.phase) {
        RecorderPhase.RECORDING, RecorderPhase.PAUSED -> TakeMoment.RUNNING
        RecorderPhase.UPLOADING -> TakeMoment.UPLOADING
        RecorderPhase.FAILED -> TakeMoment.WAITING.takeIf { kept != null }
        RecorderPhase.IDLE, RecorderPhase.SAVING -> null
    }

    /** Whether the role says where the take in hand goes: a failed one, or one of a member who could only read. */
    private fun roleDecides(): Boolean = when (state.value.phase) {
        RecorderPhase.FAILED -> kept != null
        RecorderPhase.RECORDING, RecorderPhase.PAUSED -> readOnly
        RecorderPhase.IDLE, RecorderPhase.SAVING, RecorderPhase.UPLOADING -> false
    }

    /**
     * Reads the role of the recording's person from the server, which for anybody else says nothing of the recording,
     * and decides with what is known then, also when the role is the one known before.
     */
    private suspend fun readRole() {
        val here = person.here()
        if (here != null) withContext(WrittenFor(here.account)) { accessNow()?.refreshFromServer() }
        decide()
    }

    /**
     * Keeps [audio], whose person is signed in, on the device, and hands it over at once when the space it was made in
     * takes it no more.
     */
    private fun handedOverBeforeUpload(audio: CapturedAudio): Boolean {
        keep(audio)
        val step = nextTakeStep(TakeMoment.WAITING, personIsHere = true, lost(), readOnly)
        return step == TakeStep.HAND_OVER && handOverKept()
    }

    private fun lost(): Boolean = takes?.isLost() == true

    private fun leavesSpace(): Boolean = takeLeavesSpace(lost(), readOnly)

    private fun keep(audio: CapturedAudio) {
        val name = person.name
        if (held == null && name != null) held = keeper?.keep(audio, eventId, name)
    }

    /**
     * Makes the file in hand the person's own recording, as the space takes it no more, and leaves the recorder idle;
     * `false` when the device could not keep it, so that it stays with the screen. One that cannot be written as
     * theirs is left to the outbox.
     */
    private fun handOverKept(): Boolean {
        val audio = kept
        audio?.let(::keep)
        val mine = held
        if (audio == null || mine == null) return false
        val told = !lost()
        if (!mine.handOver()) mine.handOverLater()
        handedOver(audio, RecorderState(ownPlace = told))
        return true
    }

    /**
     * Hands over the file in hand whose event is gone while the person may still write in the space, and leaves the
     * recorder idle; `false` when it could not be, so that it stays with the screen: a round of the outbox would send
     * a take of a space they may write in to the space.
     */
    private fun handOverOwed(): Boolean {
        owed = true
        return kept?.let { handedOverWritten(it, RecorderState()) } == true
    }

    /** The person of [audio] is not signed in: the device keeps it for them, or it stays here as a failed upload. */
    private fun keepForItsPerson(audio: CapturedAudio, failure: FailureKind?) {
        away = true
        if (!handedOverWritten(audio, RecorderState(keptForItsPerson = true))) {
            fail(RecorderProblem.UPLOAD_FAILED, failure)
        }
    }

    /** Whether the device holds [audio] as its person's own, which ends the recorder in [end]. */
    private fun handedOverWritten(audio: CapturedAudio, end: RecorderState): Boolean {
        keep(audio)
        val written = held?.handOver() == true
        if (written) handedOver(audio, end)
        return written
    }

    private fun handedOver(audio: CapturedAudio, end: RecorderState) {
        uploadJob?.cancel()
        microphone.delete(audio)
        held = null
        kept = null
        owed = false
        away = false
        question = null
        update { end }
    }

    /** The server's list may no longer name the space: a lost one ends the take and hands over what there is. */
    private suspend fun spaceEnded() {
        if (!lost()) return
        question = null
        decide()
    }

    /** The screen is gone with the microphone open. */
    private fun abandoned() {
        val audio = take.end() ?: return
        leftToDevice(audio, running = true)
        microphone.delete(audio)
    }

    /** The screen is gone with a file that did not reach the server. */
    private fun leave() {
        val audio = kept ?: return
        leftToDevice(audio, running = false)
        microphone.delete(audio)
    }

    /**
     * Does with the recording in hand what the end of the screen does, though something may still hold this recorder. A
     * file the device could not keep stays in hand as a failed upload.
     */
    private fun leaveNow() {
        question = null
        val moment = moment() ?: return
        val running = moment == TakeMoment.RUNNING
        uploadJob?.cancel()
        val audio = if (running) take.end() else kept
        when {
            audio == null -> fail(RecorderProblem.CAPTURE_FAILED)
            leftToDevice(audio, running) ->
                handedOver(audio, RecorderState(keptForItsPerson = !person.sessionGoesOn()))
            else -> {
                kept = audio
                fail(RecorderProblem.UPLOAD_FAILED, state.value.failure)
            }
        }
    }

    /** Leaves [audio] to the device, as [leftTakeIsOwn] says; `false` when the device could not keep it. */
    private fun leftToDevice(audio: CapturedAudio, running: Boolean): Boolean {
        keep(audio)
        val mine = held ?: return false
        held = null
        val isOwn = leftTakeIsOwn(takes != null, running, away || owed, person.sessionGoesOn(), leavesSpace())
        when {
            !isOwn -> mine.leave()
            !mine.handOver() -> mine.handOverLater()
        }
        return true
    }

    private fun fail(problem: RecorderProblem, failure: FailureKind? = null) {
        update { RecorderState(RecorderPhase.FAILED, it.elapsedSeconds, emptyList(), problem, failure) }
    }
}

/** Whether a recorder [screen] drops this action: it is closed, or the member can only read and the action writes. */
private fun RecorderAction.ignoredBy(screen: ScreenViewModel<*, *, *>, readOnly: Boolean): Boolean =
    screen.isClosed || (readOnly && writes())

private fun RecorderAction.writes(): Boolean = when (this) {
    RecorderAction.Start, RecorderAction.Retry, is RecorderAction.Import -> true
    RecorderAction.Pause, RecorderAction.Resume, RecorderAction.Stop -> false
    RecorderAction.Discard, RecorderAction.Leave -> false
}
