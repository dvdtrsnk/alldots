package cz.alldots.app.domain

/** One item of the person's own that a shared project is linked to. */
data class PersonalLink(val id: String, val title: String)

/** The items of one database of the person's own linked to a shared project; [count] counts all of them. */
data class PersonalLinks(
    val databaseId: String,
    val databaseKey: String?,
    val databaseName: String?,
    val count: Int,
    val items: List<PersonalLink>,
)

/** What only the person themselves sees linked to a project of a shared project. */
interface PersonalLinksRepository {
    suspend fun links(projectId: String, includeSubprojects: Boolean): RepositoryResult<List<PersonalLinks>>
}
