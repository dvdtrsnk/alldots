package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PlaceChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.SharedProjectPlace
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull

private const val SPACE_WITHOUT_PROJECT = "cccccccc-3333-4333-8333-cccccccccccc"

private fun space(id: String, project: String?) =
    """{"id":"$id","role":"editor","timezone":"UTC","name":"S","locale":"en","project":$project}"""

private val SPACES = """{"spaces":[${space(SPACE_B, """{"id":"beta","name":"Beta"}""")},
    ${space(SPACE_WITHOUT_PROJECT, "null")},${space(SPACE_A, """{"id":"alfa","name":"Alfa"}""")}]}"""

private fun place(project: String, space: String, areas: String, parent: String = "null") =
    """{"projectId":"$project","spaceId":"$space","areas":$areas,"parentProjectId":$parent}"""

private val PLACES = """{"places":[${place("alfa", SPACE_A, """["home"]""", "\"mine\"")},
    ${place("sub", SPACE_A, "[]")}]}"""

class HttpSharedProjectsRepositoryTest {
    private fun recorder(
        spaces: HttpStatusCode = HttpStatusCode.OK,
        places: HttpStatusCode = HttpStatusCode.OK,
    ) = Recorder { request ->
        when (request.url.encodedPath) {
            "/api/spaces" -> json(SPACES, spaces)
            "/api/shared-projects/places" -> json(PLACES, places)
            else -> json("{}", HttpStatusCode.NotFound)
        }
    }

    private fun repository(recorder: Recorder) =
        HttpSharedProjectsRepository(recorder.api, HttpSpacesRepository(recorder.api))

    private suspend fun read(recorder: Recorder): List<SharedProject> =
        assertIs<RepositoryResult.Content<List<SharedProject>>>(repository(recorder).sharedProjects()).value

    @Test fun `the projects of the spaces come in the order of the spaces with the places of each`() = runTest {
        val projects = read(recorder())

        assertEquals(listOf("beta", "alfa"), projects.map { it.id })
        assertEquals(emptyMap(), projects[0].places)
        assertNull(projects[0].parentId)
        assertEquals("mine", projects[1].parentId)
        assertEquals(SharedProjectPlace("sub", SPACE_A, emptyList(), null), projects[1].places["sub"])
    }

    @Test fun `places that cannot be read leave the projects without areas and parent`() = runTest {
        val projects = read(recorder(places = HttpStatusCode.InternalServerError))

        assertEquals(listOf("beta", "alfa"), projects.map { it.id })
        assertEquals(listOf(emptyMap(), emptyMap()), projects.map { it.places })
    }

    @Test fun `spaces that cannot be read fail the answer`() = runTest {
        val answer = repository(recorder(spaces = HttpStatusCode.InternalServerError)).sharedProjects()

        assertIs<RepositoryResult.Failure>(answer)
    }

    @Test fun `the areas of a project are those of its own place or of the nearest one above it`() = runTest {
        val project = read(recorder())[1]
        val parents =
            mapOf("below" to "alfa", "sub" to "alfa", "deeper" to "sub", "loose" to "other", "other" to "loose")
        val cases = mapOf(
            "alfa" to listOf("home"),
            "sub" to emptyList(),
            "deeper" to emptyList(),
            "below" to listOf("home"),
            "loose" to emptyList(),
        )

        cases.forEach { (id, areas) -> assertEquals(areas, project.areasOf(id, parents::get), id) }
    }

    @Test fun `each change of a place sends exactly its field`() = runTest {
        val cases = listOf(
            PlaceChange.Areas(listOf("home", "work")) to """{"areas":["home","work"]}""",
            PlaceChange.Areas(emptyList()) to """{"areas":[]}""",
            PlaceChange.Parent("mine") to """{"parentProjectId":"mine"}""",
            PlaceChange.Parent(null) to """{"parentProjectId":null}""",
        )
        cases.forEach { (change, body) ->
            val recorder = Recorder { json("""{"place":${place("alfa", SPACE_A, "[]")}}""") }

            val answer = repository(recorder).setPlace("alfa", change)

            assertEquals(
                RepositoryResult.Content(SharedProjectPlace("alfa", SPACE_A, emptyList(), null)),
                answer,
            )
            assertEquals(
                "PUT /api/shared-projects/alfa/place",
                recorder.requests.single().let {
                    "${it.method.value} ${it.url.encodedPath}"
                }
            )
            assertEquals(body, recorder.bodies.single().decodeToString())
        }
    }

    @Test fun `a refused change of a place is a failure`() = runTest {
        val cases = listOf(
            HttpStatusCode.BadRequest to FailureKind.REJECTED,
            HttpStatusCode.NotFound to FailureKind.NOT_FOUND,
        )
        cases.forEach { (status, kind) ->
            val answer = repository(Recorder { json("{}", status) }).setPlace("alfa", PlaceChange.Parent(null))

            assertEquals(RepositoryResult.Failure(kind), answer)
        }
    }
}
