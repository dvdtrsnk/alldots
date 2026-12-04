package cz.alldots.app.data

import cz.alldots.app.domain.PeopleDirectory
import cz.alldots.app.domain.PersonContact
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The People database through the generic item API: the search is the database's query with its text (`q`), which
 * matches a person's name, e-mail addresses and phone numbers, and a new person is an item created in it. A person's
 * `emails` hold one address per line or comma-separated, and `phones` one number per line.
 */
internal class HttpPeopleDirectory(private val items: ItemsApi, private val writes: ItemWrites) : PeopleDirectory {
    override suspend fun search(text: String): RepositoryResult<List<PersonContact>> =
        items.databaseId(WorkKeys.PEOPLE).then { database ->
            items.query(database, ItemQuery(sort = listOf(WorkKeys.NAME to "asc"), text = text, limit = SEARCH_LIMIT))
        }.map { page -> page.items.map { it.toContact() } }

    override suspend fun create(name: String, address: String): RepositoryResult<PersonContact> =
        items.databaseId(WorkKeys.PEOPLE).then { database ->
            writes.create(
                database,
                buildJsonObject {
                    put(WorkKeys.NAME, name)
                    put(EMAILS, address)
                },
            )
        }.map { it.toContact() }

    private fun ItemDto.toContact() = PersonContact(
        id = id,
        name = properties.text(WorkKeys.NAME).orEmpty(),
        addresses = properties.text(EMAILS).orEmpty().split('\n', ',').map(String::trim).filter(String::isNotEmpty),
        phones = properties.text(PHONES).orEmpty().lines().map(String::trim).filter(String::isNotEmpty),
    )

    private companion object {
        const val EMAILS = "emails"
        const val PHONES = "phones"
        const val SEARCH_LIMIT = 50
    }
}
