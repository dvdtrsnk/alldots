package cz.alldots.app.domain.note

import cz.alldots.app.domain.PageDocument
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map

/**
 * Makes a page ready to name subpages again: the server takes no page that names a trashed one, so those that are in
 * the trash come out of it first. One the page still names, on the server or in what the device has not sent yet, is
 * not in the trash: the change that removed it waits on the device.
 */
class RestoreSubpages(private val pages: NotePageRepository) {

    /** Restores the subpages among [named] that the page [now] does not hold, and answers whether there were any. */
    suspend operator fun invoke(named: Set<String>, now: PageDocument): RepositoryResult<Boolean> {
        val trashed = named - NoteDocument.pageIds(now.markdown) - NoteDocument.pageIds(now.onServer)
        if (trashed.isEmpty()) return RepositoryResult.Content(false)
        return pages.restoreSubpages(trashed.toList()).map { true }
    }
}
