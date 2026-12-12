package cz.alldots.app.domain

import cz.alldots.app.core.ServerEnvironment
import cz.alldots.app.core.ServerEnvironmentStorage

/** The base URL of the deployment; its API is under `/api`. */
val ServerEnvironment.serverUrl: String
    get() = when (this) {
        ServerEnvironment.PRODUCTION -> "https://api.alldots.app"
        ServerEnvironment.DEVELOPMENT -> "https://api-dev.alldots.app"
    }

/**
 * The deployment the app signs in to: production until another one is chosen, and production again when the stored
 * choice names none of them.
 */
class ServerEnvironments(private val storage: ServerEnvironmentStorage, private val auth: AuthRepository) {
    fun current(): ServerEnvironment {
        val key = storage.load()
        return ServerEnvironment.entries.firstOrNull { it.key == key } ?: ServerEnvironment.PRODUCTION
    }

    /**
     * Makes [environment] the deployment of the next sign-in. Choosing another one than [current] first signs the
     * session out, so that nothing of one deployment's account is kept while the app talks to the other; the choice
     * is stored only after that, so a switch the process does not finish keeps both the old deployment and no session.
     */
    suspend fun switchTo(environment: ServerEnvironment) {
        if (environment == current()) return
        auth.signOut()
        storage.save(environment.key)
    }
}
