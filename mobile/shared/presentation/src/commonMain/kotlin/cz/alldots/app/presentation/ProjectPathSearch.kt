package cz.alldots.app.presentation

import cz.alldots.app.domain.pathMatches

/** The search of a picker that already holds its projects, by the rule every other search of projects follows. */
object ProjectPathSearch {
    /** Whether the project whose names from the top one down are [path] is found by [search]; a blank one finds all. */
    fun matches(path: List<String>, search: String): Boolean = path.pathMatches(search)
}
