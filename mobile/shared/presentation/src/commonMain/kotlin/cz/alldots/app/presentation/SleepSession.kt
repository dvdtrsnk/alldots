package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.EditSleepNight
import cz.alldots.app.domain.EditSleepPlans
import cz.alldots.app.domain.EditSleepSettings
import cz.alldots.app.domain.LoadSleep
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SleepDrafts
import cz.alldots.app.domain.SleepOverview
import cz.alldots.app.domain.SleepRules
import cz.alldots.app.domain.SleepSettings
import cz.alldots.app.domain.applyTo
import cz.alldots.app.domain.differencesFrom
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.coroutines.coroutineContext

/** The use cases a [SleepSession] changes sleep data with. */
internal class SleepUseCases(
    val load: LoadSleep,
    val settings: EditSleepSettings,
    val plans: EditSleepPlans,
    val night: EditSleepNight,
)

/**
 * What the sleep sheet knows and does, apart from the ViewModel that hosts it: the loaded overview, the open view,
 * loading, writing and publishing the [SleepState]. The edits that read this state are in `SleepSessionEdits.kt`
 * (settings and navigation) and `SleepSessionDraftEdits.kt` (the drafts of plans and nights).
 * Everything runs on the main thread, in [scope].
 */
internal class SleepSession(
    private val scope: CoroutineScope,
    val nightDay: CalendarDay?,
    private val startOnNight: Boolean,
    val useCases: SleepUseCases,
    private val publishState: (SleepState) -> Unit,
) {
    private var loading: Job? = null
    private var writing: Job? = null
    private var rereading: Job? = null
    private var rereadWaits = false

    /** Whether a change was made elsewhere during the load, which may have read what was before it. */
    private var changedWhileLoading = false
    var overview: SleepOverview? = null
    private var phase = SleepPhase.LOADING
    private var loadFailure: FailureKind? = null
    val rootScreen = if (startOnNight && nightDay != null) SleepScreen.NIGHT else SleepScreen.MAIN
    var screen = rootScreen
    var saving = false

    /** The settings as the server has them; [overview] shows them with the person's unwritten changes on top. */
    var savedSettings: SleepSettings? = null

    /** The plan being edited or added, until it is confirmed or discarded; a refresh never replaces it. */
    var editor: SleepDraftEdit? = null

    /** The night on the night view, until the view is left or the night is written; a refresh never replaces it. */
    var nightDraft: SleepDraftEdit? = null

    /**
     * The night whose commit waits for a write to end, so that leaving the night view meanwhile does not lose it, and how
     * many commits wait.
     */
    var waitingNight: SleepDraftEdit? = null
    var waitingNightCommits = 0

    /**
     * The skipped triggers of the night asked for last, while their write waits or runs; a refresh shows them on top of
     * the server's night until that write is over.
     */
    var pendingSkippedTriggers: PendingSkippedTriggers? = null

    /** The skipped triggers of the night as the server last confirmed them, which a failed trigger write restores. */
    var savedSkippedTriggers: List<String>? = null

    /** What was asked for while another write ran (a draft write, a commit of the settings); it runs in turn. */
    val waiting = ArrayDeque<() -> Unit>()
    private var saveFailed = false
    private var saveFailure: FailureKind? = null

    fun load() {
        loading?.cancel()
        writing?.cancel()
        rereading?.cancel()
        rereadWaits = false
        changedWhileLoading = false
        waiting.clear()
        waitingNight = null
        waitingNightCommits = 0
        pendingSkippedTriggers = null
        phase = SleepPhase.LOADING
        loadFailure = null
        saving = false
        publish()
        loading = scope.launch {
            val result = attempt { useCases.load(nightDay) }
            ensureActive()
            when (result) {
                is Attempt.Done -> show(result.value)
                is Attempt.Failed -> {
                    phase = SleepPhase.ERROR
                    loadFailure = result.kind
                }
            }
            publish()
            loading = null
            if (changedWhileLoading) reread()
        }
    }

    /**
     * Reads the overview again after a change made elsewhere, in place. While a load or a write runs it waits its turn, a
     * write that begins meanwhile stops it and reads after itself, and a read that fails leaves what is shown. A night's
     * draft the person did not touch follows the night.
     */
    fun reread() {
        changedWhileLoading = loading?.isActive == true
        if (changedWhileLoading || overview == null) return
        if (saving) {
            if (!rereadWaits) {
                rereadWaits = true
                afterWrite {
                    rereadWaits = false
                    reread()
                }
            }
            return
        }
        rereading?.cancel()
        rereading = scope.launch {
            val result = attempt { useCases.load(nightDay) }
            ensureActive()
            if (saving || result !is Attempt.Done) return@launch
            nightDraft = nightDraft?.takeIf { it.current != it.original }
            show(result.value)
            publish()
        }
    }

    /** Shows [target]; the night view starts a draft of its night, and leaving it drops what was not written. */
    fun goTo(target: SleepScreen) {
        screen = target
        if (target != SleepScreen.NIGHT) nightDraft = null
        ensureNightDraft()
        publish()
    }

    /** Shows a failure of [kind] (`null` for an unexpected one) that no write caused. */
    fun fail(kind: FailureKind?) {
        saveFailed = true
        saveFailure = kind
        publish()
    }

    fun dismissSaveFailure() {
        saveFailed = false
        saveFailure = null
        publish()
    }

    /**
     * Writes one change and reads the overview again. A refused or failed write keeps the shown overview and sets
     * [SleepState.saveFailure]; [onFailed] undoes what was shown ahead of the write, and [onDone] runs only after a
     * successful write, before the overview is read again. A failed read after a successful write is a load failure
     * ([SleepPhase.ERROR]), not a save failure. While another write runs, a write that [waits] takes its turn after it
     * and any other is ignored.
     */
    fun <T> write(
        waits: Boolean = false,
        onFailed: () -> Unit = {},
        onDone: (T) -> Unit = {},
        block: suspend () -> RepositoryResult<T>,
    ) {
        if (overview == null) return
        if (saving) {
            if (waits) waiting.addLast { write(true, onFailed, onDone, block) }
            publish()
            return
        }
        // A read that began before the write could answer after it with what was before.
        val isLoading = loading?.isActive == true
        val missed = isLoading || rereading?.isActive == true
        loading?.cancel()
        rereading?.cancel()
        // What was loaded before stays on screen, and is read again after the write.
        if (isLoading) phase = SleepPhase.READY
        saving = true
        saveFailed = false
        saveFailure = null
        publish()
        writing = scope.launch {
            val result = attempt(block)
            ensureActive()
            when (result) {
                is Attempt.Done -> {
                    onDone(result.value)
                    refresh()
                }
                is Attempt.Failed -> {
                    onFailed()
                    saveFailed = true
                    saveFailure = result.kind
                    saving = false
                    publish()
                    // A write that succeeds has read the overview again; after a failed one the read it stopped is due.
                    if (missed) afterWrite { reread() }
                }
            }
            while (!saving) (waiting.removeFirstOrNull() ?: break)()
        }
    }

    fun publish() {
        val current = overview
        val base = SleepState(
            phase = phase,
            failure = loadFailure,
            screen = screen,
            isRoot = screen == rootScreen,
            saving = saving,
            saveFailed = saveFailed,
            saveFailure = saveFailure,
        )
        publishState(if (current == null) base else base.withData(current, editor, nightDraft))
    }

    private suspend fun refresh() {
        val result = attempt { useCases.load(nightDay) }
        coroutineContext.ensureActive()
        when (result) {
            is Attempt.Done -> show(result.value)
            is Attempt.Failed -> {
                phase = SleepPhase.ERROR
                loadFailure = result.kind
            }
        }
        saving = false
        ensureNightDraft()
        publish()
    }

    /**
     * Shows [loaded], with the settings the person changed and has not written, and the skipped triggers still being
     * written, on top of the server's.
     */
    private fun show(loaded: SleepOverview) {
        val shown = overview?.settings
        val saved = savedSettings
        val unwritten = if (shown != null && saved != null) shown.differencesFrom(saved) else null
        savedSettings = loaded.settings
        savedSkippedTriggers = loaded.night?.skippedTriggerIds
        val withSettings = if (unwritten == null) loaded else loaded.copy(settings = unwritten.applyTo(loaded.settings))
        val skipped = pendingSkippedTriggers?.ids
        val night = withSettings.night
        overview = if (skipped == null || night == null) {
            withSettings
        } else {
            withSettings.copy(night = night.copy(skippedTriggerIds = skipped))
        }
        phase = SleepPhase.READY
        loadFailure = null
        ensureNightDraft()
    }

    /**
     * The night view always has a draft: the one that waits to be written, else the night as the server resolves it, or
     * the plan's, or the base night.
     */
    private fun ensureNightDraft() {
        val current = overview ?: return
        if (screen == SleepScreen.NIGHT && nightDraft == null) {
            nightDraft = waitingNight ?: SleepDrafts.ofNight(current.night, current.plans).let {
                SleepDraftEdit(planId = null, isNight = true, original = it, current = it)
            }
        }
    }
}

private sealed interface Attempt<out T> {
    data class Done<T>(val value: T) : Attempt<T>
    data class Failed(val kind: FailureKind?) : Attempt<Nothing>
}

private suspend fun <T> attempt(block: suspend () -> RepositoryResult<T>): Attempt<T> = try {
    when (val result = block()) {
        is RepositoryResult.Content -> Attempt.Done(result.value)
        is RepositoryResult.Failure -> Attempt.Failed(result.kind)
    }
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    Attempt.Failed(null)
}

private fun SleepState.withData(data: SleepOverview, editing: SleepDraftEdit?, nightEdit: SleepDraftEdit?): SleepState {
    val settings = data.settings
    val plans = data.plans
    val goal = settings.goalMinutes
    return copy(
        enabled = settings.enabled,
        muteSemp = settings.muteSemp,
        alarmSound = settings.alarmSound.toPresentation(),
        alarmSnooze = settings.alarmSnooze,
        goalMinutes = goal,
        prepReminder = settings.prepReminder,
        prepReminderMinutes = settings.prepReminderMinutes,
        turnsOffSleepFocus = settings.turnsOffSleepFocus,
        shortcutTriggers = settings.shortcutTriggers.map { it.toItem() },
        goalOptions = SleepRules.GOALS,
        reminderLeadOptions = SleepRules.REMINDER_LEADS,
        plans = plans.map { it.toItem() },
        night = data.night?.toItem(settings),
        editor = editing?.toState(plans, goal),
        nightDraft = nightEdit?.toState(plans, goal),
    )
}

/** The skipped triggers of one toggle, compared by identity so that two toggles with the same list stay apart. */
internal class PendingSkippedTriggers(val ids: List<String>)
