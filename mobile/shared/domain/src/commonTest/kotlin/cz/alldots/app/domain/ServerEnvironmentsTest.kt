package cz.alldots.app.domain

import cz.alldots.app.core.InMemoryServerEnvironmentStorage
import cz.alldots.app.core.ServerEnvironment
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class ServerEnvironmentsTest {
    private fun stored(key: String?) = InMemoryServerEnvironmentStorage().apply { key?.let(::save) }

    @Test fun `each deployment has its own server`() {
        assertEquals("https://api.alldots.app", ServerEnvironment.PRODUCTION.serverUrl)
        assertEquals("https://api-dev.alldots.app", ServerEnvironment.DEVELOPMENT.serverUrl)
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

    @Test fun `switching to another deployment signs out before it stores the choice`() = runTest {
        val storage = stored(null)
        val keysAtSignOut = mutableListOf<String?>()
        val auth = RecordingAuth(onSignOut = { keysAtSignOut += storage.load() })
        val environments = ServerEnvironments(storage, auth)

        environments.switchTo(ServerEnvironment.DEVELOPMENT)

        assertEquals(listOf<String?>(null), keysAtSignOut)
        assertEquals("development", storage.load())
        assertEquals(ServerEnvironment.DEVELOPMENT, environments.current())

        environments.switchTo(ServerEnvironment.PRODUCTION)

        assertEquals(listOf(null, "development"), keysAtSignOut)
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
