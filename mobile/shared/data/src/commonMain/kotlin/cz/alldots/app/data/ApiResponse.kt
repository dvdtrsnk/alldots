package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpStatusCode
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.serializer

/** What a backend call answered: a success with its raw body, or the expected failure it maps to. */
sealed interface ApiResponse {
    /**
     * [etag] is the `ETag` header of the answer, quoted as the server sent it, or `null` when it sent none. [movedTo]
     * names the tenant that answered when it was not the one asked.
     */
    data class Success(
        val status: Int,
        val body: String,
        val etag: String? = null,
        val movedTo: MovedTo? = null,
    ) : ApiResponse

    /**
     * [status] is `null` when no answer arrived. [body] is the raw body of an error answer, for the routes that read
     * its error code; `null` when there was no answer or its body could not be read.
     */
    data class Failure(
        val kind: FailureKind,
        val status: Int?,
        val body: String? = null,
        val movedTo: MovedTo? = null,
    ) : ApiResponse
}

/** The answer of [status] with [body], the `ETag` [etag] and the tenant [movedTo] its header names. */
internal fun answerOf(status: Int, body: String?, etag: String?, movedTo: MovedTo?): ApiResponse {
    val failure = failureKind(HttpStatusCode.fromValue(status))
        ?: return ApiResponse.Success(status, body.orEmpty(), etag, movedTo)
    val answer = ApiResponse.Failure(failure, status, body, movedTo).closedByAppModule()
    // A moved item is there to be read elsewhere, so it is not an unreadable answer.
    return if (answer.itemMoved() == null) answer else answer.copy(kind = FailureKind.UNAVAILABLE)
}

/** What a binary download answered: the bytes with their media type, or the expected failure it maps to. */
sealed interface ApiBytesResponse {
    class Success(val status: Int, val mimeType: String, val bytes: ByteArray) : ApiBytesResponse
    data class Failure(val kind: FailureKind, val status: Int?) : ApiBytesResponse
}

/** The one JSON configuration of the wire: unknown fields are ignored so the server may add fields freely. */
val ApiJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = false
}

/** [text] as JSON; `null` when there is none or it cannot be read. */
internal fun parseJson(text: String?): JsonElement? = text?.let {
    try {
        ApiJson.parseToJsonElement(it)
    } catch (_: SerializationException) {
        null
    }
}

/** Decodes a success body as [T]; an unreadable body is [FailureKind.INVALID_DATA], never an exception. */
inline fun <reified T> ApiResponse.decode(): RepositoryResult<T> = when (this) {
    is ApiResponse.Failure -> RepositoryResult.Failure(kind)
    is ApiResponse.Success -> try {
        RepositoryResult.Content(ApiJson.decodeFromString(serializer<T>(), body))
    } catch (_: SerializationException) {
        RepositoryResult.Failure(FailureKind.INVALID_DATA)
    } catch (_: IllegalArgumentException) {
        RepositoryResult.Failure(FailureKind.INVALID_DATA)
    }
}

/**
 * Whether the server answered that it did not do what was asked, so the request changed nothing. No answer, a timeout
 * and a `5xx` do not tell: the server may have done it.
 */
internal fun ApiResponse.isRefused(): Boolean =
    this is ApiResponse.Failure && status in CLIENT_ERRORS && status != REQUEST_TIMEOUT

private val CLIENT_ERRORS = 400..499
private const val REQUEST_TIMEOUT = 408

/** A success whose body does not matter. */
fun ApiResponse.ignoreBody(): RepositoryResult<Unit> = when (this) {
    is ApiResponse.Failure -> RepositoryResult.Failure(kind)
    is ApiResponse.Success -> RepositoryResult.Content(Unit)
}
