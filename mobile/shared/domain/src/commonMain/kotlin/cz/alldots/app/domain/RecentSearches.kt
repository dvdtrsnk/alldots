package cz.alldots.app.domain

import kotlinx.coroutines.flow.Flow

private const val MAX_RECENT_SEARCHES = 5

/** The searches the person made lately, most recent first, as one search overlay sees them. */
interface RecentSearches {
    fun list(): List<String>

    /** [list] now and after each change of it. */
    val lists: Flow<List<String>>

    /** Remembers [query] as the most recent search, forgetting an equal one and any beyond the fifth. */
    fun remember(query: String)
}

/** The recent searches of a window, kept in memory for one sign-in ([KeptForSignIn]). */
class InMemoryRecentSearches(signedIn: () -> String?, sessionChanges: Flow<*>) {
    private val queries = KeptForSignIn(emptyList<String>(), signedIn, sessionChanges)

    /** Those a search overlay opened now shows and adds to, until the sign-in of now ends. */
    fun opened(): RecentSearches = object : RecentSearches {
        private val own = queries.opened()

        override fun list(): List<String> = own.value

        override val lists: Flow<List<String>> = own.values

        override fun remember(query: String) {
            val key = foldForSearch(query)
            own.change { (listOf(query) + it.filter { old -> foldForSearch(old) != key }).take(MAX_RECENT_SEARCHES) }
        }
    }
}

/** Remembers a search once it is worth keeping: a blank one is not. */
class RememberRecentSearch(private val recents: RecentSearches) {
    operator fun invoke(query: String) {
        val text = query.trim()
        if (text.isNotEmpty()) recents.remember(text)
    }
}

private const val WITH_MARKS = "áàâäãå" + "čć" + "ď" + "éèêëě" + "íìîï" + "ňń" + "óòôöõ" +
    "ř" + "šś" + "ť" + "úùûüů" + "ýÿ" + "žźż"
private const val WITHOUT_MARKS = "aaaaaa" + "cc" + "d" + "eeeee" + "iiii" + "nn" + "ooooo" +
    "r" + "ss" + "t" + "uuuuu" + "yy" + "zzz"

/** Lower case without the marks of Latin letters, so that "Půlmaraton" and "pulmaraton" are one search. */
fun foldForSearch(text: String): String = buildString {
    for (character in text.trim().lowercase()) {
        val index = WITH_MARKS.indexOf(character)
        append(if (index >= 0) WITHOUT_MARKS[index] else character)
    }
}
