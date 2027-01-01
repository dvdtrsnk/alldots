package cz.alldots.app.presentation

import cz.alldots.app.core.AppPreferencesStorage
import cz.alldots.app.domain.AppPreferencesRepository
import cz.alldots.app.domain.AppPreferencesRules
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WrittenFor
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/** How one run of [AppPreferencesSync] ended. */
enum class AppPreferencesSyncResult {
    /** The device and the server agree on the preferences. */
    SYNCED,

    /**
     * The server could not be reached or refused, or the person the run was asked for is not signed in any more; the
     * device keeps what it holds and the next run tries again.
     */
    FAILED,
}

/**
 * Keeps the person's appearance and layout preferences on the server and in step on every device, for the whole
 * process rather than one window. The screens read and write the device's copy, so a change shows at once; a run
 * writes the fields the person changed on this device since the last agreement and takes the server's value for all
 * the others (`AppPreferencesRules`). One run at a time: a run asked for meanwhile waits and reads again. A failed
 * call keeps the copy and the change, and cancellation is rethrown. A run belongs to the account [account] names as it
 * is asked for: it sends with that session alone and keeps no answer once another person, or nobody, is signed in.
 */
class AppPreferencesSync internal constructor(
    private val repository: AppPreferencesRepository,
    private val storage: AppPreferencesStorage,
    private val account: () -> String?,
) {
    private val lock = Mutex()

    suspend fun sync(): AppPreferencesSyncResult {
        val asked = account()
        return lock.withLock { syncFor(asked) }
    }

    private suspend fun syncFor(asked: String?): AppPreferencesSyncResult {
        val read = onDevice { storage.load() }
        val changed = AppPreferencesRules.changed(read)
        val answer = withContext(WrittenFor(asked)) {
            guarded { if (changed.isEmpty()) repository.load() else repository.save(read.shown, changed) }
        }
        if (answer !is RepositoryResult.Content || account() != asked) return AppPreferencesSyncResult.FAILED
        onDevice { storage.save(AppPreferencesRules.settle(read, storage.load(), answer.value)) }
        return AppPreferencesSyncResult.SYNCED
    }

    /** Nobody is signed in: forgets the preferences of the person who was, so the next person starts from the server. */
    suspend fun signedOut() {
        lock.withLock { onDevice { storage.clear() } }
    }
}

/**
 * Creates [AppPreferencesSync], whose constructor is internal, for the SDK in the umbrella module. Hidden from
 * Objective-C and Swift so that the repository port it takes stays out of the exported native API. [account] names the
 * account signed in now as [WrittenFor] does.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class AppPreferencesSyncFactory(
    private val repository: AppPreferencesRepository,
    private val storage: AppPreferencesStorage,
    private val account: () -> String?,
) {
    fun appPreferencesSync(): AppPreferencesSync = AppPreferencesSync(repository, storage, account)
}
