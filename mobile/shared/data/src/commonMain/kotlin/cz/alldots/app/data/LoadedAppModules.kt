package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.RepositoryResult
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private const val APP_MODULES_PATH = "/api/app-modules"

/**
 * How long a connect waits for the list it reads of the app modules. The offline layer is told of the connect only
 * after it, so a route that stalls must not hold the connect for the client's whole request timeout; the list is three
 * entries long, and a read that does not answer in time is an ordinary failed read that applies nothing.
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
 * The app modules as the windows of a process last learned them, which is how a switch that no frame told is noticed:
 * the sync socket reads the list from the server on every connect ([refresh]), and when it differs from the loaded one
 * the switch is applied as for a frame ([AuthenticatedApi.appModulesSwitched]). Without a loaded list, as on the first
 * connect of a process, or when no read of the list ever succeeded, the list read only becomes the loaded one: what
 * the device kept before cannot be compared with anything.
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
 * switch made here is not applied twice.
 *
 * Every store of a list keeps the one stamped highest ([keep]), whichever account it belongs to. A list read is
 * stamped with the count its request went out under, or with the count after its own apply when that apply is the only
 * switch since the request went out. A list read before any other switch was applied is therefore never trusted after
 * it, whichever of the reads and the switches finish first.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class LoadedAppModules(private val api: AuthenticatedApi) {
    private val loaded: AtomicReference<LoadedList?> = api.offline?.store?.loadedAppModules ?: AtomicReference(null)

    /**
     * Reads the app modules from the server, past what the offline layer keeps of them and for no longer than
     * [readTimeoutMillis], and applies a switch when they differ from the loaded ones or the loaded ones are not
     * trusted. A read that fails keeps the loaded list and applies nothing, and the next connect reads again. A
     * process that has no list yet, because no read of it succeeded so far, only loads the one it reads, whatever the
     * reads that failed before it. The offline layer is not told what the read answered: the connect that calls this
     * tells it, after the switch is applied.
     */
    suspend fun refresh(readTimeoutMillis: Long = APP_MODULES_READ_TIMEOUT_MILLIS) {
        val account = api.session()?.let(::accountKey) ?: return
        // Taken before the request goes out: a switch applied while it is under way leaves the list older than the
        // count.
        val asked = api.appModuleSwitches()
        val read = api.readFromServer(APP_MODULES_PATH, readTimeoutMillis).decode<AppModulesDto>()
        if (read !is RepositoryResult.Content) return
        val enabled = read.value.enabledByKey()
        val known = loaded.load()?.takeIf { it.account == account }
        when {
            known == null -> keep(LoadedList(account, enabled, asked))
            known.enabled != enabled || known.switches != api.appModuleSwitches() -> {
                val applied = api.appModulesSwitched()
                // Only this switch since the request went out: the list is what the kept data reflects. Another
                // switch applied meanwhile (a frame, the window's own `PATCH`, another window) may be one the list was
                // read before, so it keeps the older stamp, which no later refresh trusts.
                keep(LoadedList(account, enabled, if (applied == asked + 1) applied else asked))
            }
        }
    }

    /**
     * Takes the list that the server answered a successful own `PATCH` of [account] with as the loaded one; [switches]
     * is the count after the switch that answer was applied as. An answer that cannot be read leaves the loaded list,
     * which the count then marks as older than the kept data.
     */
    fun learn(account: String, answer: ApiResponse.Success, switches: Long) {
        val read = answer.decode<AppModulesDto>()
        if (read is RepositoryResult.Content) keep(LoadedList(account, read.value.enabledByKey(), switches))
    }

    /**
     * Stores [list] unless the loaded list is stamped higher, which is what a later switch left. The count is the
     * process's and not an account's, so the stamps of two accounts compare too: a read that was overtaken never
     * replaces a list that a later read of another account stored.
     */
    private fun keep(list: LoadedList) {
        while (true) {
            val current = loaded.load()
            if (current != null && current.switches > list.switches) return
            if (loaded.compareAndSet(current, list)) return
        }
    }
}
