package cz.alldots.app.data

import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.QueryAllItems
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SortSpec
import kotlinx.coroutines.test.runTest
import java.util.Locale
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/** The order of names between tenants is the device's: here a Czech one, which lists Č after C. */
class MergedCzechNameOrderTest {
    private val locale = Locale.getDefault()

    @BeforeTest fun czech() = Locale.setDefault(Locale.forLanguageTag("cs-CZ"))

    @AfterTest fun restore() = Locale.setDefault(locale)

    @Test fun `Czech names of two tenants are in the Czech order in both directions`() = runTest {
        listOf(false to listOf("Cyril", "Čáp", "Dana"), true to listOf("Dana", "Čáp", "Cyril"))
            .forEach { (descending, expected) ->
                val own = expected.filterNot { it == "Čáp" }
                val server = ScriptedTenants().apply {
                    projects = listOf(Shared("s1", "root"))
                    add(MINE, *own.map { Scripted(it, "events", mapOf("name" to it)) }.toTypedArray())
                    add("s1", Scripted("Čáp", "events", mapOf("name" to "Čáp")))
                }
                val reads = server.reads()
                val query = CollectionQuery(sort = listOf(SortSpec("name", null, descending)))

                val listed = QueryAllItems(reads)(server.database(reads, "events"), query)

                assertEquals(
                    expected,
                    assertIs<RepositoryResult.Content<List<*>>>(listed).value.map {
                        (it as cz.alldots.app.domain.CollectionItem).title()
                    }
                )
            }
    }
}
