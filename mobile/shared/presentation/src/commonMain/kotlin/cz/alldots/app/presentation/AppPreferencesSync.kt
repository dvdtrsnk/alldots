package cz.alldots.app.presentation

import cz.alldots.app.core.AppPreferencesStorage
import cz.alldots.app.domain.AppPreferencesRepository
import cz.alldots.app.domain.AppPreferencesRules
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/** How one run of [AppPreferencesSync] ended. */
enum class AppPreferencesSyncResult {
    /** The device and the server agree on the preferences. */
    SYNCED,

    /** The server could not be reached or refused; the device keeps what it holds and the next run tries again. */
    FAILED,
}

/**
 * Keeps the person's appearance and layout preferences on the server and in step on every device, for the whole
 * process rather than one window. The screens read and write the device's copy, so a change shows at once; a run
 * writes the fields the person changed on this device since the last agreement and takes the server's value for all
 * the others (`AppPreferencesRules`). One run at a time: a run asked for meanwhile waits and reads again. A failed
 * call keeps the copy and the change, and cancellation is rethrown.
 */
class AppPreferencesSync internal constructor(
    private val repository: AppPreferencesRepository,
    private val storage: AppPreferencesStorage,
) {
    private val lock = Mutex()

    suspend fun sync(): AppPreferencesSyncResult = lock.withLock {
        val read = onDevice { storage.load() }
        val changed = AppPreferencesRules.changed(read)
        val answer = guarded {
            if (changed.isEmpty()) repository.load() else repository.save(read.shown, changed)
        }
        when (answer) {
            is RepositoryResult.Content -> {
                onDevice { storage.save(AppPreferencesRules.settle(read, storage.load(), answer.value)) }
                AppPreferencesSyncResult.SYNCED
            }
            is RepositoryResult.Failure, null -> AppPreferencesSyncResult.FAILED
        }
    }

    /** Nobody is signed in: forgets the preferences of the person who was, so the next person starts from the server. */
    suspend fun signedOut() {
        lock.withLock { onDevice { storage.clear() } }
    }
}

/**
 * Creates [AppPreferencesSync], whose constructor is internal, for the SDK in the umbrella module. Hidden from
 * Objective-C and Swift so that the repository port it takes stays out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class AppPreferencesSyncFactory(
    private val repository: AppPreferencesRepository,
    private val storage: AppPreferencesStorage,
) {
    fun appPreferencesSync(): AppPreferencesSync = AppPreferencesSync(repository, storage)
}
