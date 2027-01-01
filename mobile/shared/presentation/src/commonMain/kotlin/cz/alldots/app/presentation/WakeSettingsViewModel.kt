package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.WakeSettings
import cz.alldots.app.domain.EditWakeSettings
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WakeCodes
import cz.alldots.app.domain.WrittenForKey
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.launch
import kotlin.coroutines.coroutineContext

/** What the wake settings do to the sleep alarms of this device. */
enum class WakeMode {
    /** An alarm stops with the system's button. */
    OFF,

    /** A code is asked for, but none is stored, so an alarm still stops with the system's button. */
    NEEDS_CODE,

    /** An alarm rings until one of the codes is scanned. */
    ACTIVE,
}

/** Why the wake settings are not what the person asked for. */
enum class WakeSettingsFailure {
    /** The code is empty once its surrounding whitespace is removed. */
    EMPTY_CODE,

    /** The person has not allowed the app to ring alarms. */
    NOT_AUTHORIZED,

    /** The device holds as many alarms as it lets the app hold. */
    LIMIT_REACHED,

    /** The sleep plan could not be read, so the alarms stay as they were. */
    READ_FAILED,

    /** The settings could not be written to the server, so they are as they were. */
    SAVE_FAILED,

    /** The device could not list, remove or ring an alarm for a reason the app cannot explain. */
    DEVICE_FAILED,
}

/**
 * [loaded] is whether [WakeSettingsAction.Load] read the settings from the server since this screen opened, [saving]
 * whether a change is being written or the alarms are brought in step with it.
 */
data class WakeSettingsState(
    val requiresCode: Boolean = false,
    val codes: List<String> = emptyList(),
    val mode: WakeMode = WakeMode.OFF,
    val failure: WakeSettingsFailure? = null,
    val loaded: Boolean = false,
    val saving: Boolean = false,
)

sealed interface WakeSettingsAction {
    /**
     * Reads the settings from the server, for a device that no sync of the alarms keeps in step. Until it answered,
     * this device's copy can be anything, and a change would write it over the server's, so none is taken.
     */
    data object Load : WakeSettingsAction

    data class SetRequiresCode(val required: Boolean) : WakeSettingsAction
    data class AddCode(val code: String) : WakeSettingsAction
    data class RemoveCode(val code: String) : WakeSettingsAction
    data object DismissFailure : WakeSettingsAction
}

/**
 * The wake settings of the person: whether only a scanned code stops a sleep alarm, and the codes. They are kept on the
 * server with the sleep settings, so every device of the person rings by them; this device holds a copy
 * ([WakeMissions.settings]) for what must run without the app. Every change is shown at once, written to the server,
 * and then the sleep alarms are brought in step with what the server holds; what the server or the device refused is
 * the state's [failure], and a change that was not written is taken back. Changes made while a write runs are written
 * after it, together. Closing the screen while the settings are being written or the alarms changed ends that run, and
 * the next sync of the sleep alarms picks it up.
 *
 * This device's copy is that of the person signed in, whom [signedIn] names. The screen belongs to who is signed in as
 * it opens, before it sends anything: left open after they signed out, it changes nothing of the copy, neither for a
 * change nor to take one back.
 */
class WakeSettingsViewModel internal constructor(
    private val wake: WakeMissions,
    private val sleepAlarms: SleepAlarmSync,
    private val editWake: EditWakeSettings,
    private val changes: Flow<Unit> = emptyFlow(),
    private val signedIn: () -> String?,
) : ScreenViewModel<WakeSettingsState, WakeSettingsAction, Nothing>(stateOf(wake.settings.value, null)) {
    /** What the person wants the server to hold, while a change is waiting for its write or being written. */
    private var wanted: WakeSettings? = null

    /** What the server held before the first change that is waiting or being written, which a refused write restores. */
    private var held: WakeSettings? = null
    private var writing: Job? = null
    private var loading: Job? = null
    private var follows = false

    /** Whether a read was asked for while a change was written, or stopped by one; it runs after the write. */
    private var loadWaits = false

    init {
        signedIn()?.let { viewModelScope.coroutineContext[WrittenForKey]?.admits(it) }
        wake.settings
            .onEach { settings -> update { stateOf(settings, it.failure, it.loaded, it.saving) } }
            .launchIn(viewModelScope)
    }

    override fun onAction(action: WakeSettingsAction) {
        if (isClosed) return
        when (action) {
            WakeSettingsAction.Load -> {
                followChanges()
                load()
            }
            is WakeSettingsAction.SetRequiresCode -> change { it.copy(requiresCode = action.required) }
            is WakeSettingsAction.AddCode -> add(action.code)
            is WakeSettingsAction.RemoveCode -> {
                val code = action.code.trim()
                change { settings -> settings.copy(codes = settings.codes.filter { it != code }) }
            }
            WakeSettingsAction.DismissFailure -> update { it.copy(failure = null) }
        }
    }

    /**
     * The first answer of a read can be the one the device kept, and what the server holds is told by an event of
     * [changes] behind it, so a screen that reads the settings goes on following them.
     */
    private fun followChanges() {
        if (follows) return
        follows = true
        reloadOnChanges(changes) { load() }
    }

    private fun load() {
        if (writing?.isActive == true) {
            loadWaits = true
            return
        }
        loading?.cancel()
        loading = viewModelScope.launch {
            val read = sleepAlarms.readWakeSettings()
            ensureActive()
            update {
                when {
                    !read && it.loaded -> it
                    !read -> it.copy(failure = WakeSettingsFailure.READ_FAILED)
                    // A refused change still has to be told.
                    it.failure == WakeSettingsFailure.READ_FAILED -> it.copy(failure = null, loaded = true)
                    else -> it.copy(loaded = true)
                }
            }
        }
    }

    private fun add(code: String) {
        val added = WakeCodes.normalize(listOf(code))
        if (added.isEmpty()) {
            update { it.copy(failure = WakeSettingsFailure.EMPTY_CODE) }
        } else {
            change { it.copy(codes = WakeCodes.normalize(it.codes + added)) }
        }
    }

    /**
     * Changes the settings; on a screen that asked for the server's, only once it has them, because what it would write
     * before is this device's copy.
     */
    private fun change(transform: (WakeSettings) -> WakeSettings) {
        val isReading = loading?.isActive == true
        if (follows && !state.value.loaded) {
            if (!isReading) update { it.copy(failure = WakeSettingsFailure.READ_FAILED) }
            return
        }
        if (!ownsDevice()) {
            update { it.copy(failure = WakeSettingsFailure.SAVE_FAILED) }
            return
        }
        // A read that began before the change would bring back what was before it, so it runs after the write.
        if (isReading) loadWaits = true
        loading?.cancel()
        if (wanted == null) held = wake.settings.value
        val next = transform(wanted ?: wake.settings.value)
        wanted = next
        wake.changeSettings { next }
        update { stateOf(next, null, it.loaded, saving = true) }
        if (writing?.isActive != true) {
            writing = viewModelScope.launch {
                writeAndSync()
                writing = null
                update { it.copy(saving = false) }
                if (loadWaits) {
                    loadWaits = false
                    load()
                }
            }
        }
    }

    /**
     * Writes what is wanted until nothing newer is waiting, then brings the alarms in step with the server. A change
     * made while the alarms are brought in step is kept on this device again, since that run keeps the server's copy,
     * and is written and followed by the alarms in turn. A refused write takes the change back on this device and
     * leaves the alarms as they are, since they never followed it.
     */
    private suspend fun writeAndSync() {
        while (true) {
            if (!writeWanted()) {
                val restored = held
                wanted = null
                if (restored != null && ownsDevice()) wake.changeSettings { restored }
                update { it.copy(failure = WakeSettingsFailure.SAVE_FAILED) }
                return
            }
            val failure = sleepAlarms.sync().failure()
            coroutineContext.ensureActive()
            val pending = wanted
            if (pending == null) {
                failure?.let { found -> update { it.copy(failure = found) } }
                return
            }
            if (ownsDevice()) wake.changeSettings { pending }
            update { stateOf(pending, null, it.loaded, saving = true) }
        }
    }

    /** Whether the account this screen belongs to is the one signed in, whose settings this device holds. */
    private fun ownsDevice(): Boolean {
        val now = signedIn()
        return viewModelScope.accountOr(now) == now
    }

    /** Writes what is wanted until nothing newer is waiting; false when a write failed. */
    private suspend fun writeWanted(): Boolean {
        while (true) {
            val target = wanted ?: return true
            val saved = write(target)
            coroutineContext.ensureActive()
            if (!saved) return false
            if (wanted == target) wanted = null
        }
    }

    private suspend fun write(target: WakeSettings): Boolean = try {
        editWake(target) is RepositoryResult.Content
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        false
    }

    private fun SleepAlarmSyncResult.failure(): WakeSettingsFailure? = when (this) {
        SleepAlarmSyncResult.SYNCED, SleepAlarmSyncResult.UNSUPPORTED -> null
        SleepAlarmSyncResult.READ_FAILED -> WakeSettingsFailure.READ_FAILED
        SleepAlarmSyncResult.NOT_AUTHORIZED -> WakeSettingsFailure.NOT_AUTHORIZED
        SleepAlarmSyncResult.LIMIT_REACHED -> WakeSettingsFailure.LIMIT_REACHED
        SleepAlarmSyncResult.DEVICE_FAILED -> WakeSettingsFailure.DEVICE_FAILED
    }
}

private fun stateOf(
    settings: WakeSettings,
    failure: WakeSettingsFailure?,
    loaded: Boolean = false,
    saving: Boolean = false,
): WakeSettingsState = WakeSettingsState(
    requiresCode = settings.requiresCode,
    codes = settings.codes,
    mode = when {
        !settings.requiresCode -> WakeMode.OFF
        WakeCodes.active(settings).isEmpty() -> WakeMode.NEEDS_CODE
        else -> WakeMode.ACTIVE
    },
    failure = failure,
    loaded = loaded,
    saving = saving,
)
