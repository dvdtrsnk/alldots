package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.RepositoryResult
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private const val APP_MODULES_PATH = "/api/app-modules"

/** The switch of every app module this app knows, as the server held it when the list was read. */
private data class Loaded(val enabled: Map<AppModuleKey, Boolean>, val switches: Long)

private fun AppModulesDto.enabledByKey(): Map<AppModuleKey, Boolean> =
    toModules().associate { it.key to it.enabled }

/**
 * The app modules as a window of [api] last learned them, which is how a switch that no frame told is noticed: the
 * sync socket reads the list from the server on every connect ([refresh]), and when it differs from the loaded one the
 * switch is applied as for a frame ([AuthenticatedApi.appModulesSwitched]). Without a loaded list, as on the first
 * connect of a window, the list read only becomes the loaded one: what the device kept before cannot be compared
 * with anything.
 *
 * The loaded list says what the kept data reflects only until a switch is applied that it did not come from
 * ([AuthenticatedApi.appModuleSwitches] counts them, for every window that shares the offline layer), so each list is
 * stamped with the count it holds under. A list whose stamp is older, because a frame or another window applied a
 * switch since, is not trusted to be what the kept data reflects, and the next refresh applies a switch again, even
 * when the lists are equal. A window's own successful `PATCH` hands the list it was answered with to [learn], so a
 * switch made here is not applied twice.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class LoadedAppModules(private val api: AuthenticatedApi) {
    private val loaded = AtomicReference<Loaded?>(null)

    /**
     * Reads the app modules from the server, past what the offline layer keeps of them, and applies a switch when
     * they differ from the loaded ones. A read that fails keeps the loaded list and applies nothing, and the next
     * connect reads again. The offline layer is not told what the read answered: the connect that calls this tells
     * it, after the switch is applied.
     */
    suspend fun refresh() {
        // Taken before the request goes out: a switch applied while it is under way leaves the list older than the
        // count.
        val switches = api.appModuleSwitches()
        val read = api.readFromServer(APP_MODULES_PATH).decode<AppModulesDto>()
        if (read !is RepositoryResult.Content) return
        val enabled = read.value.enabledByKey()
        val known = loaded.load()
        when {
            known == null -> loaded.store(Loaded(enabled, switches))
            known.enabled != enabled || known.switches != switches ->
                loaded.store(Loaded(enabled, api.appModulesSwitched()))
        }
    }

    /**
     * Takes the list that the server answered a successful own `PATCH` with as the loaded one; [switches] is the count
     * after the switch that answer was applied as. An answer that cannot be read leaves the loaded list, which the
     * count then marks as older than the kept data.
     */
    fun learn(answer: ApiResponse.Success, switches: Long) {
        val read = answer.decode<AppModulesDto>()
        if (read is RepositoryResult.Content) loaded.store(Loaded(read.value.enabledByKey(), switches))
    }
}
