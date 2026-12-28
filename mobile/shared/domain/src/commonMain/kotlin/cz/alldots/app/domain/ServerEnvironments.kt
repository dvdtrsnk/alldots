package cz.alldots.app.domain

import cz.alldots.app.core.ServerEnvironment
import cz.alldots.app.core.ServerEnvironmentStorage
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

private const val PRODUCTION_URL = "https://api.alldots.app"
private const val DEVELOPMENT_URL = "https://api-dev.alldots.app"

/**
 * The deployment the app signs in to and its base URL (its API is under `/api`).
 *
 * A build without [previewServerUrl] offers production and development and uses production until another one is
 * chosen. A preview build, which knows how to get the address of its thread's backend, also offers
 * [ServerEnvironment.PREVIEW] and uses it until another one is chosen; the address is asked for only when a request
 * goes there, so that finding it may take its time. A stored choice that names no offered deployment counts as none.
 */
class ServerEnvironments(
    private val storage: ServerEnvironmentStorage,
    private val auth: AuthRepository,
    private val previewServerUrl: (() -> String)? = null,
) {
    /** The deployments the debug menu offers. */
    fun available(): List<ServerEnvironment> =
        ServerEnvironment.entries.filter { it != ServerEnvironment.PREVIEW || previewServerUrl != null }

    fun current(): ServerEnvironment {
        val key = storage.load()
        val chosen = ServerEnvironment.entries.firstOrNull { it.key == key }?.takeIf { it in available() }
        return when {
            chosen != null -> chosen
            key == null && previewServerUrl != null -> ServerEnvironment.PREVIEW
            else -> ServerEnvironment.PRODUCTION
        }
    }

    /** The base URL of [current]. */
    fun serverUrl(): String =
        when (current()) {
            ServerEnvironment.PRODUCTION -> PRODUCTION_URL
            ServerEnvironment.DEVELOPMENT -> DEVELOPMENT_URL
            ServerEnvironment.PREVIEW -> checkNotNull(previewServerUrl) { "PREVIEW is current without a server" }()
        }

    /**
     * Makes [environment] the deployment of the next sign-in. Choosing another one than [current] stores the choice
     * and signs the session out, so that nothing of one deployment's account is kept while the app talks to the
     * other. The choice is stored first: the sign-in form shows as soon as the session is gone, and a preview
     * build's automatic sign-in must already see the new deployment there instead of signing in again to the old one.
     * A switch that has begun runs to its end even when its caller is cancelled, so that the choice and the session
     * never disagree. A deployment the build does not offer is ignored.
     */
    suspend fun switchTo(environment: ServerEnvironment) {
        if (environment !in available() || environment == current()) return
        withContext(NonCancellable) {
            storage.save(environment.key)
            auth.signOut()
        }
    }
}
