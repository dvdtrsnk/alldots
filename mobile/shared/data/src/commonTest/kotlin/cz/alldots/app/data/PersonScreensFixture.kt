// The file also holds the answer helper of the fake server.
@file:Suppress("MatchingDeclarationName")

package cz.alldots.app.data

import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpStatusCode

/** A server of the person and of the shared projects [projects], by their space; [zones] name a space's clock. */
internal class PersonScreensServer(
    private val answer: suspend MockRequestHandleScope.(
        space: String?,
        path: String,
        HttpRequestData
    ) -> HttpResponseData,
) {
    var projects: Map<String, String> = emptyMap()
    var zones: Map<String, String> = emptyMap()
    var places = ""
    var spacesFail = false

    val recorder = Recorder { request ->
        val path = request.url.encodedPath
        val space = Regex("^/api/spaces/([^/]+)(/api/.*)$").find(path)
        when {
            path == "/api/shared-projects/places" -> json("""{"places":[$places]}""")
            path == "/api/spaces" && spacesFail -> failed()
            path == "/api/spaces" -> json("""{"spaces":[${projects.entries.joinToString(",") { spaceJson(it) }}]}""")
            space != null -> answer(space.groupValues[1], space.groupValues[2], request)
            else -> answer(null, path, request)
        }
    }

    private val inSpaces = mutableMapOf<String, AuthenticatedApi>()

    val shared = SharedContent(recorder.api, HttpSpacesRepository(recorder.api), offersSpaces = true) { id ->
        inSpaces.getOrPut(id) { recorder.api.inSpace(id) }
    }

    fun paths(): List<String> = recorder.requests.map { it.url.encodedPath }

    private fun spaceJson(project: Map.Entry<String, String>) =
        """{"id":"${project.key}","role":"editor","timezone":"${zones[project.key] ?: "Europe/Prague"}",""" +
            """"name":"S","locale":"en","project":{"id":"p-${project.key.take(4)}","name":"${project.value}"}}"""
}

internal fun MockRequestHandleScope.failed(status: HttpStatusCode = HttpStatusCode.InternalServerError) =
    json("{}", status)
