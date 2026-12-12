package cz.alldots.app.core

/** The backend deployment the app signs in to; [key] is how [ServerEnvironmentStorage] keeps the choice. */
enum class ServerEnvironment(val key: String) { PRODUCTION("production"), DEVELOPMENT("development") }

/**
 * Where the chosen [ServerEnvironment] survives a restart, as its [ServerEnvironment.key]. [load] is `null` while
 * nothing was chosen.
 */
interface ServerEnvironmentStorage {
    fun load(): String?
    fun save(key: String)
}

/** A [ServerEnvironmentStorage] that forgets the choice with the process; the default where no store is wired. */
class InMemoryServerEnvironmentStorage : ServerEnvironmentStorage {
    private var current: String? = null

    override fun load(): String? = current

    override fun save(key: String) {
        current = key
    }
}
