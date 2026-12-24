package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import kotlin.concurrent.atomics.AtomicBoolean
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private const val APP_MODULES_PATH = "/api/app-modules"

/**
 * How long a connect waits for the list it reads of the app modules. The offline layer is told of the connect only
 * after it, so a route that stalls must not hold the connect for the client's whole request timeout; the list is short,
 * and a read that does not answer in time is an ordinary failed read that applies nothing.
 */
internal const val APP_MODULES_READ_TIMEOUT_MILLIS = 5_000L

/**
 * The switch of every app module this app knows, as the server held it when the list of [account] was read, and the
 * count of the switches applied ([AuthenticatedApi.appModuleSwitches]) that the list was learned under.
 */
internal data class LoadedList(val account: String, val enabled: Map<AppModuleKey, Boolean>, val switches: Long)

private fun AppModulesDto.enabledByKey(): Map<AppModuleKey, Boolean> =
    toModules().associate { it.key to it.enabled }

/**
 * The list the windows of a process last loaded, which a part may also observe ([flow]). [compareAndSet] stores only
 * when the list is still equal to the one the caller read.
 */
internal class LoadedListRef {
    private val state = MutableStateFlow<LoadedList?>(null)

    val flow: Flow<LoadedList?> get() = state

    fun load(): LoadedList? = state.value

    fun store(list: LoadedList?) {
        state.value = list
    }

    fun compareAndSet(expected: LoadedList?, list: LoadedList?): Boolean = state.compareAndSet(expected, list)
}

/**
 * The app modules as the windows of a process last learned them, which is how a switch that no frame told is noticed:
 * the sync socket reads the list from the server on every connect ([refresh]), and when it differs from the loaded one
 * the switch is applied as for a frame ([AuthenticatedApi.appModulesSwitched]). Without a loaded list, as on the first
 * connect of a process, or when no read of the list ever succeeded, the list read is compared with the one the device
 * kept from the launches before ([KeptAppModules]): when an app module that list has on is off in the list read, the
 * switch is applied, and the list read becomes the loaded one either way. Without a list kept, as on the first launch
 * of an account, nothing is applied. With an offline layer, every list that becomes the loaded one is kept there.
 *
 * With an offline layer the loaded list is one for every window of the process, kept next to the count of the switches
 * ([OfflineStore.loadedAppModules]): the count is the process's, so a list that each window kept for itself would be
 * made stale by the switch another window applied, and the windows would apply a switch for each other at every
 * connect for as long as the process runs. Without a layer the window has its own list and counts for itself.
 *
 * The loaded list says what the kept data reflects only until a switch is applied that it did not come from, so each
 * list is stamped with the count it holds under. A list whose stamp is older, because a frame or another window applied
 * a switch since, is not trusted to be what the kept data reflects, and the next refresh applies a switch again, even
 * when the lists are equal. A window's own successful `PATCH` hands the list it was answered with to [learn], so a
 * switch made here is not applied twice by the next refresh. The frame the server sends to every socket of the tenant
 * for it, the window's own included, applies it once more and reads the list after it ([switchedByFrame]).
 *
 * Every store of a list keeps the one stamped highest ([keep]), whichever account it belongs to. A list read is
 * stamped with the count its request went out under, or with the count after its own apply when that apply is the only
 * switch since the request went out. A list read before any other switch was applied is therefore never trusted after
 * it, whichever of the reads and the switches finish first.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class LoadedAppModules(private val api: AuthenticatedApi) {
    private val loaded: LoadedListRef = api.offline?.store?.loadedAppModules ?: LoadedListRef()

    /** Whether the last read of the list of this window failed ([refresh]), and no read has succeeded since. */
    private val lastReadFailed = AtomicBoolean(false)

    /** The switches of the list of the account signed in, or `null` while no list of that account is loaded. */
    private val switches: Flow<Map<AppModuleKey, Boolean>?> = loaded.flow.map { list ->
        val account = api.session()?.let(::accountKey)
        list?.takeIf { it.account == account }?.enabled
    }

    /**
     * The app modules the list of the account signed in has off, each time that changes: empty while no list of the
     * account is loaded, so nothing counts as switched off before the window has learned it. It follows every list
     * that becomes the loaded one, whichever window of the process read it. The answer of the window's own `PATCH`
     * and the list read after a frame become the loaded one before the windows are told to read again
     * ([SyncSocket]), so a screen knows its app module is off before it reads what the server then answers for it.
     */
    val switchedOff: Flow<Set<AppModuleKey>> = switches
        .map { it?.filterValues { on -> !on }?.keys.orEmpty() }
        .distinctUntilChanged()

    /**
     * The app modules the list of the account signed in has on, each time that changes: empty while no list of the
     * account is loaded, so every app module counts as off until the window has learned the list, as it does for an
     * account that switched none on. It follows the same lists as [switchedOff]. An app module the list does not name,
     * which a server that does not know it leaves out, is not in it. A read of the list that fails leaves the list
     * loaded as it was, so this stays what it was until a read succeeds; the sync socket reads again until one does
     * ([needsRead]).
     */
    val enabled: Flow<Set<AppModuleKey>> = switches
        .map { it?.filterValues { on -> on }?.keys.orEmpty() }
        .distinctUntilChanged()

    /**
     * Whether the offline layer answers from what the device kept of the databases an app module owns: the list of the
     * account signed in is loaded in this process, or the window has no offline layer, which keeps nothing to hold
     * back. Until then the offline layer answers without what names these databases ([UnloadedAppModules]). A part
     * that keeps such an answer in memory, the schema of [HttpCollectionReads], stamps its copy with this before its
     * request goes out and reads again once the copy was read while it was `false` and it is `true`: a first list
     * that changes no switch moves no count ([AuthenticatedApi.appModuleSwitches]) to tell the copy by.
     */
    fun isLoaded(): Boolean {
        val account = api.session()?.let(::accountKey)
        return api.offline == null || (account != null && loaded.load()?.account == account)
    }

    /** [isLoaded], each time that changes. */
    val known: Flow<Boolean> = loaded.flow.map { isLoaded() }.distinctUntilChanged()

    /**
     * Whether the window has to read the list again: no list of the account is loaded ([isLoaded]), or the last read
     * of it failed, after a connect or after a frame, so the loaded list may not be what the server holds. The sync
     * socket reads again for as long as this holds ([SyncSocket]).
     */
    fun needsRead(): Boolean = !isLoaded() || lastReadFailed.load()

    /**
     * Reads the app modules from the server, past what the offline layer keeps of them and for no longer than
     * [readTimeoutMillis], and applies a switch when they differ from the loaded ones or the loaded ones are not
     * trusted. A read that fails keeps the loaded list, the list kept on the device and the answers, applies nothing,
     * and is read again: at the next connect, and by the sync socket while it is up and no list is loaded or the last
     * read failed ([needsRead]). A process that has no list yet, because no read of it succeeded so far, loads the one
     * it reads, whatever the reads that failed before it, and applies a switch when an app module that the list kept on
     * the device has on is off in it.
     * Until the list is loaded the offline layer holds back the kept answers of the databases an app module owns
     * ([UnloadedAppModules]), so the loaded list is stored after the switch is applied. The offline layer is not told
     * what the read answered: the caller tells it, after the switch is applied.
     */
    suspend fun refresh(readTimeoutMillis: Long = APP_MODULES_READ_TIMEOUT_MILLIS) {
        val account = api.session()?.let(::accountKey) ?: return
        // Taken before the request goes out: a switch applied while it is under way leaves the list older than the
        // count.
        val asked = api.appModuleSwitches()
        val read = api.readFromServer(APP_MODULES_PATH, readTimeoutMillis).decode<AppModulesDto>()
        lastReadFailed.store(read !is RepositoryResult.Content)
        if (read !is RepositoryResult.Content) return
        val enabled = read.value.enabledByKey()
        val known = loaded.load()?.takeIf { it.account == account }
        when {
            known == null -> {
                val applied = if (switchedOff(account, enabled)) api.appModulesSwitched() else asked
                keep(LoadedList(account, enabled, stamp(asked, applied)))
            }
            known.enabled != enabled || known.switches != api.appModuleSwitches() ->
                keep(LoadedList(account, enabled, stamp(asked, api.appModulesSwitched())))
        }
    }

    /**
     * Applies the switch a frame told of and then reads the list the server holds after it ([refresh]). A frame brings
     * no list, so the switch is applied first, whatever the read does, and every list kept on the device is rewritten
     * as every app module being on ([OfflineStore.clearAnswers]). When the read succeeds, the list is applied once more
     * and kept: the answers read between the frame and the read are under a list nobody read, so they go, and the
     * device is left with a list read after the frame instead of the untrue one that would make the next launch drop
     * every answer of an app module the server holds off, as it does after the echo of the window's own `PATCH`, which
     * the server sends to every socket of the tenant. A read that fails leaves the list untrusted, and the next
     * launch compares with it, so it may drop once, and the sync socket reads again until a read succeeds
     * ([needsRead]).
     */
    suspend fun switchedByFrame(readTimeoutMillis: Long = APP_MODULES_READ_TIMEOUT_MILLIS) {
        api.appModulesSwitched()
        refresh(readTimeoutMillis)
    }

    /**
     * The stamp of a list read under the count [asked] when the count is [applied] after its own apply. Only this
     * switch since the request went out: the list is what the kept data reflects. Another switch applied meanwhile (a
     * frame, the window's own `PATCH`, another window) may be one the list was read before, so it keeps the older
     * stamp, which no later refresh trusts.
     */
    private fun stamp(asked: Long, applied: Long): Long = if (applied == asked + 1) applied else asked

    /** Whether an app module that the list kept on the device has on is off in [enabled], the list just read. */
    private suspend fun switchedOff(account: String, enabled: Map<AppModuleKey, Boolean>): Boolean {
        val kept = api.offline?.store?.appModules?.list(account) ?: return false
        return enabled.any { (key, on) -> !on && kept[key] == true }
    }

    /**
     * Takes the list that the server answered a successful own `PATCH` of [account] with as the loaded one; [switches]
     * is the count after the switch that answer was applied as. An answer that cannot be read leaves the loaded list,
     * which the count then marks as older than the kept data.
     */
    suspend fun learn(account: String, answer: ApiResponse.Success, switches: Long) {
        val read = answer.decode<AppModulesDto>()
        if (read is RepositoryResult.Content) keep(LoadedList(account, read.value.enabledByKey(), switches))
    }

    /**
     * Stores [list] unless the loaded list is stamped higher, which is what a later switch left, and keeps it on the
     * device ([KeptAppModules.keepLoaded]) when it was stored. The count is the process's and not an account's, so the
     * stamps of two accounts compare too: a read that was overtaken never replaces a list that a later read of another
     * account stored. Once the list is stored the answers read after it are read under it, so it is kept even when the
     * window that read it ends meanwhile: the file would otherwise say what an earlier list did, and the next launch
     * would compare with that.
     */
    private suspend fun keep(list: LoadedList) {
        while (true) {
            val current = loaded.load()
            if (current != null && current.switches > list.switches) return
            if (loaded.compareAndSet(current, list)) break
        }
        withContext(NonCancellable) { api.offline?.store?.appModules?.keepLoaded(list.account) }
    }
}
