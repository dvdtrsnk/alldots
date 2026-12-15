package cz.alldots.app.domain

import cz.alldots.app.core.InMemoryServerEnvironmentStorage
import cz.alldots.app.core.ServerEnvironment
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class ServerEnvironmentsTest {
    private fun stored(key: String?) = InMemoryServerEnvironmentStorage().apply { key?.let(::save) }

    private val previewUrl = "https://mini.example.ts.net:44100"
    private val preview: () -> String = { previewUrl }

    @Test fun `each deployment has its own server`() {
        val expected = mapOf(
            "production" to "https://api.alldots.app",
            "development" to "https://api-dev.alldots.app",
            "preview" to previewUrl,
        )
        for ((key, url) in expected) {
            assertEquals(url, ServerEnvironments(stored(key), RecordingAuth(), preview).serverUrl(), key)
        }
    }

    @Test fun `a build without a preview server offers no preview and treats a stored preview as none`() {
        val environments = ServerEnvironments(stored("preview"), RecordingAuth())

        assertEquals(listOf(ServerEnvironment.PRODUCTION, ServerEnvironment.DEVELOPMENT), environments.available())
        assertEquals(ServerEnvironment.PRODUCTION, environments.current())
        assertEquals("https://api.alldots.app", environments.serverUrl())
    }

    @Test fun `a preview build offers the preview and uses it until another deployment is chosen`() {
        val expected = mapOf(
            null to ServerEnvironment.PREVIEW,
            "preview" to ServerEnvironment.PREVIEW,
            "production" to ServerEnvironment.PRODUCTION,
            "development" to ServerEnvironment.DEVELOPMENT,
            "staging" to ServerEnvironment.PRODUCTION,
        )
        for ((key, environment) in expected) {
            val environments = ServerEnvironments(stored(key), RecordingAuth(), preview)
            assertEquals(ServerEnvironment.entries, environments.available(), "$key")
            assertEquals(environment, environments.current(), "$key")
        }
    }

    @Test fun `a switch to the preview is ignored where it is not offered`() = runTest {
        val storage = stored(null)
        var signOuts = 0
        val environments = ServerEnvironments(storage, RecordingAuth(onSignOut = { signOuts += 1 }))

        environments.switchTo(ServerEnvironment.PREVIEW)

        assertEquals(0, signOuts)
        assertEquals(null, storage.load())
    }

    @Test fun `leaving the preview signs out and stores production`() = runTest {
        val storage = stored(null)
        var signOuts = 0
        val environments = ServerEnvironments(storage, RecordingAuth(onSignOut = { signOuts += 1 }), preview)

        environments.switchTo(ServerEnvironment.PRODUCTION)

        assertEquals(1, signOuts)
        assertEquals("production", storage.load())
        assertEquals(ServerEnvironment.PRODUCTION, environments.current())
    }

    @Test fun `the stored choice is the current deployment and production stands for none or an unknown one`() {
        val expected = mapOf(
            null to ServerEnvironment.PRODUCTION,
            "production" to ServerEnvironment.PRODUCTION,
            "development" to ServerEnvironment.DEVELOPMENT,
            "staging" to ServerEnvironment.PRODUCTION,
            "DEVELOPMENT" to ServerEnvironment.PRODUCTION,
        )
        for ((key, environment) in expected) {
            assertEquals(environment, ServerEnvironments(stored(key), RecordingAuth()).current(), "$key")
        }
    }

    @Test fun `switching to another deployment stores the choice before it signs out`() = runTest {
        val storage = stored(null)
        val keysAtSignOut = mutableListOf<String?>()
        val auth = RecordingAuth(onSignOut = { keysAtSignOut += storage.load() })
        val environments = ServerEnvironments(storage, auth)

        environments.switchTo(ServerEnvironment.DEVELOPMENT)

        assertEquals(listOf<String?>("development"), keysAtSignOut)
        assertEquals("development", storage.load())
        assertEquals(ServerEnvironment.DEVELOPMENT, environments.current())

        environments.switchTo(ServerEnvironment.PRODUCTION)

        assertEquals(listOf<String?>("development", "production"), keysAtSignOut)
        assertEquals(ServerEnvironment.PRODUCTION, environments.current())
    }

    @Test fun `choosing the current deployment neither signs out nor stores anything`() = runTest {
        val storage = stored(null)
        var signOuts = 0
        val environments = ServerEnvironments(storage, RecordingAuth(onSignOut = { signOuts += 1 }))

        environments.switchTo(ServerEnvironment.PRODUCTION)

        assertEquals(0, signOuts)
        assertEquals(null, storage.load())
    }
}
