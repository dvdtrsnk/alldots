package cz.alldots.app.data

import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.NewTask
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals

class TaskCreateAssigneesTest {
    private val bodies = mutableListOf<String>()

    private fun work(): WorkData {
        val engine = MockEngine { request ->
            bodies += request.body.toByteArray().decodeToString()
            val (body, status) = when (request.url.encodedPath) {
                "/api/databases" -> """{"databases":[{"id":"db-tasks","key":"tasks"}]}""" to HttpStatusCode.OK
                else -> """{"id":"t1","databaseId":"db-tasks"}""" to HttpStatusCode.Created
            }
            respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        return WorkData(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))
    }

    @Test
    fun createSendsAssigneesOnlyWhenThePersonChoseThem() = runTest {
        val cases = listOf(null to null, emptyList<String>() to emptyList(), listOf("u1", "u2") to listOf("u1", "u2"))
        cases.forEach { (chosen, sent) ->
            val data = work()
            bodies.clear()

            data.tasks.create(NewTask("Nova", null, null, assignees = chosen))

            val body = Json.parseToJsonElement(bodies.first { it.contains("\"properties\"") }).jsonObject
            val assignees = body.getValue("properties").jsonObject["assignees"]
            assertEquals(sent, assignees?.jsonArray?.map { it.jsonPrimitive.content }, "$chosen")
        }
    }
}
