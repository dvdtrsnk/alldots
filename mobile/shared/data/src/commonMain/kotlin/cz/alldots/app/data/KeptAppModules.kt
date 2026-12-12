package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private const val APP_MODULES = "app-modules.json"
private const val OWNED_DATABASES = "app-module-databases.json"

/** The canonical keys of the app modules, which is what the catalog gives a database as its `ownerModuleId`. */
internal val APP_MODULE_KEYS: Set<String> = AppModuleKey.entries.map { it.wireKey }.toSet()

/**
 * The databases the app modules own, by id and by canonical key, as the catalogs the device read named them
 * ([KeptAppModules.ownedDatabases]).
 */
internal data class OwnedDatabases(val ids: Set<String> = emptySet(), val keys: Set<String> = emptySet())

/**
 * The app modules as the windows of this device last learned them, one file per account: `<account>/app-modules.json`,
 * written with [writeCacheFile]. It is the list the answers kept beside it were read under, so the first list a launch
 * loads is compared with it ([LoadedAppModules]). A file of another version or account, or one that cannot be decoded,
 * reads as nothing and is deleted.
 *
 * What is kept is the list the windows of the process loaded ([OfflineStore.loadedAppModules]), and only while that
 * list still says what the kept answers reflect. A switch applied by a frame, which brings no list, leaves the answers
 * read after it under a list nobody read, so [distrust] makes every file say that every app module may be on, until a
 * list is read after the switch ([LoadedAppModules.switchedByFrame], which the sync socket runs for every frame) and
 * kept.
 *
 * Next to it `<account>/app-module-databases.json` keeps the databases the app modules own, so that the offline layer
 * knows them after the answers that named them are gone or the server's catalog stopped naming them
 * ([UnloadedAppModules]). It only grows while the account is signed in: a database does not change its owner, and a
 * clear of the answers leaves it.
 */
internal class KeptAppModules(private val store: OfflineStore) {
    /** The list kept for [account], or `null` when none is kept. */
    suspend fun list(account: String): Map<AppModuleKey, Boolean>? = store.using(account, keeping = false) {
        val path = path(account)
        val text = readCacheFile(path) ?: return@using null
        val file = decoded(text)
        if (file == null || file.version != OFFLINE_FILE_VERSION || file.account != account) {
            deleteCachePath(path)
            return@using null
        }
        AppModuleKey.entries.mapNotNull { key -> file.modules[key.wireKey]?.let { key to it } }.toMap()
    }

    /**
     * Keeps the list the windows of the process loaded for [account], as it is when the store's lock is taken, so of
     * two lists kept at once the file ends up holding the later one. A list whose stamp is not the count of the
     * switches applied ([LoadedList.switches], [OfflineStore.answersCleared]) was overtaken by a switch, and is kept
     * as every app module being on.
     */
    @OptIn(ExperimentalAtomicApi::class)
    suspend fun keepLoaded(account: String) {
        store.using(account, keeping = true) {
            val loaded = store.loadedAppModules.load()?.takeIf { it.account == account } ?: return@using
            write(account, if (loaded.switches == store.answersCleared) loaded.enabled else EVERY_APP_MODULE_ON)
        }
    }

    /**
     * Makes every file kept say that every app module may be on, so that the next launch drops the answers of every
     * app module the server then holds off. Called with the store's lock held, by [OfflineStore.clearAnswers]; an
     * account without a file keeps none.
     */
    fun distrust() {
        listCacheDirectory(store.root).forEach { account ->
            if (readCacheFile(path(account)) != null) write(account, EVERY_APP_MODULE_ON)
        }
    }

    /** The databases the app modules own that the catalogs this device kept for [account] have named so far. */
    suspend fun ownedDatabases(account: String): OwnedDatabases =
        store.using(account, keeping = false) { readOwned(account) } ?: OwnedDatabases()

    /**
     * Adds the databases that [body], the catalog page the offline layer kept for [account], names as owned by an app
     * module. Called with the store's lock held, by [KeptAnswers.keep]; a body that is no catalog page names none.
     */
    fun learnOwned(account: String, body: String) {
        val page = decodedOrNull { ApiJson.decodeFromString(DatabasePageDto.serializer(), body) }
        val named = page?.databases.orEmpty().filter { it.ownerModuleId in APP_MODULE_KEYS }
        if (named.isEmpty()) return
        val known = readOwned(account)
        val learned = OwnedDatabases(known.ids + named.map { it.id }, known.keys + named.mapNotNull { it.key })
        if (learned == known) return
        val file = OwnedDatabasesFile(OFFLINE_FILE_VERSION, account, learned.ids.sorted(), learned.keys.sorted())
        writeCacheFile(ownedPath(account), store.json.encodeToString(OwnedDatabasesFile.serializer(), file))
    }

    private fun readOwned(account: String): OwnedDatabases {
        val path = ownedPath(account)
        val text = readCacheFile(path) ?: return OwnedDatabases()
        val file = decodedOrNull { store.json.decodeFromString(OwnedDatabasesFile.serializer(), text) }
            ?.takeIf { it.version == OFFLINE_FILE_VERSION && it.account == account }
        if (file == null) deleteCachePath(path)
        return file?.let { OwnedDatabases(it.ids.toSet(), it.keys.toSet()) } ?: OwnedDatabases()
    }

    /** The file [text] holds, or `null` when it is not one: a damaged file. */
    private fun decoded(text: String): KeptAppModulesFile? = try {
        store.json.decodeFromString(KeptAppModulesFile.serializer(), text)
    } catch (_: SerializationException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }

    private fun write(account: String, modules: Map<AppModuleKey, Boolean>) {
        val file = KeptAppModulesFile(OFFLINE_FILE_VERSION, account, modules.mapKeys { it.key.wireKey })
        writeCacheFile(path(account), store.json.encodeToString(KeptAppModulesFile.serializer(), file))
    }

    private fun path(account: String) = "${store.root}/$account/$APP_MODULES"

    private fun ownedPath(account: String) = "${store.root}/$account/$OWNED_DATABASES"

    private companion object {
        val EVERY_APP_MODULE_ON: Map<AppModuleKey, Boolean> = AppModuleKey.entries.associateWith { true }
    }
}

private inline fun <T> decodedOrNull(decode: () -> T): T? = try {
    decode()
} catch (_: SerializationException) {
    null
} catch (_: IllegalArgumentException) {
    null
}

@Serializable
private data class KeptAppModulesFile(val version: Int, val account: String, val modules: Map<String, Boolean>)

@Serializable
private data class OwnedDatabasesFile(
    val version: Int,
    val account: String,
    val ids: List<String>,
    val keys: List<String>,
)
