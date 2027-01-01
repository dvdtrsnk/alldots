package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals

private const val SIDE_BY_SIDE = 200

class RecorderTest {
    private val recorder: Recorder = Recorder { request ->
        val asked = recorder.requests.count { it.method == request.method }
        json("""{"asked":$asked}""")
    }

    @Test fun `requests sent side by side are all noted each with its own body`() = runTest {
        val answers = List(SIDE_BY_SIDE) { number ->
            async(Dispatchers.Default) {
                recorder.api.send(HttpMethod.Post, "/api/numbers/$number", body = """{"number":"$number"}""")
            }
        }.awaitAll()

        assertEquals(emptyList(), answers.filter { it !is ApiResponse.Success })
        val asked = recorder.requests.map { it.url.encodedPath.substringAfterLast('/') }
        assertEquals(List(SIDE_BY_SIDE) { "$it" }.toSet(), asked.toSet())
        assertEquals(SIDE_BY_SIDE, asked.size)
        assertEquals(SIDE_BY_SIDE, recorder.bodies.size)
        assertEquals(asked, asked.indices.map { recorder.bodyJson(it).getValue("number").jsonPrimitive.content })
    }
}
