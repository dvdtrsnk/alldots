package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.PeopleDirectory
import cz.alldots.app.domain.PersonContact
import cz.alldots.app.domain.RepositoryResult

/** A People database whose search and create run the lambdas a test replaces, recording each call. */
class ScriptedPeopleDirectory : PeopleDirectory {
    var onSearch: suspend (String) -> RepositoryResult<List<PersonContact>> = { RepositoryResult.Content(emptyList()) }
    var onCreate: suspend (String, String) -> RepositoryResult<PersonContact> = { name, address ->
        RepositoryResult.Content(PersonContact("new-$address", name, listOf(address), emptyList()))
    }
    val searches = mutableListOf<String>()
    val created = mutableListOf<Pair<String, String>>()

    override suspend fun search(text: String): RepositoryResult<List<PersonContact>> {
        heldBack()?.let { return it }
        searches += text
        return onSearch(text)
    }

    override suspend fun create(name: String, address: String): RepositoryResult<PersonContact> {
        heldBack()?.let { return it }
        created += name to address
        return onCreate(name, address)
    }

    fun failCreates(kind: FailureKind) {
        onCreate = { _, _ -> RepositoryResult.Failure(kind) }
    }
}
