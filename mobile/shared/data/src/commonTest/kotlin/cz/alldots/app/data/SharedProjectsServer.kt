package cz.alldots.app.data

import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpStatusCode

internal fun sharedSpaceId(number: Int): String = "cccccccc-3333-4333-8333-${number.toString().padStart(12, '0')}"

/** A space of the person, holding the shared project [project] or made by hand with `null`. */
internal fun spaceJson(id: String, project: String?, name: String = "S"): String {
    val held = project?.let { """{"id":"$it","name":"$it"}""" } ?: "null"
    return """{"id":"$id","role":"editor","timezone":"UTC","name":"$name","locale":"en","project":$held}"""
}

/** A fake server of the personal tenant and of the [spaces], each answering under its own path. */
internal fun sharedProjectsRecorder(
    spaces: () -> List<String>,
    answer: suspend MockRequestHandleScope.(space: String?, path: String, request: HttpRequestData) -> HttpResponseData,
) = Recorder { request ->
    val path = request.url.encodedPath
    val space = Regex("^/api/spaces/([^/]+)(/api/.*)").find(path)
    when {
        path == "/api/spaces" -> json("""{"spaces":[${spaces().joinToString(",")}]}""")
        path == "/api/shared-projects/places" -> json("""{"places":[]}""")
        space != null -> answer(space.groupValues[1], space.groupValues[2], request)
        else -> answer(null, path, request)
    }
}

internal fun Recorder.sharedContent(offersSpaces: Boolean = true) =
    SharedContent(api, HttpSpacesRepository(api), offersSpaces) { api.inSpace(it) }

internal fun MockRequestHandleScope.failure() = json("{}", HttpStatusCode.InternalServerError)
