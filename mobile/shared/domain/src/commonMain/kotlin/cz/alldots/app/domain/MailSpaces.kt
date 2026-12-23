package cz.alldots.app.domain

import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole

/** A project of a space the person owns, which a thread of their personal mail is linked to. */
data class MailSpaceProject(val spaceId: String, val projectId: String)

/**
 * A task to make in the space a thread is linked to. [day] is `yyyy-MM-dd`, `null` for none. The server makes at most
 * one task for one [submissionKey], so sending the same submission again answers the task it made.
 */
data class MailSpaceTask(val name: String, val day: String?, val submissionKey: String)

/** The longest name the server takes for a task made from a thread. */
private const val TASK_NAME_MAX_LENGTH = 500

/** [text] as the name of a [MailSpaceTask]: trimmed and as long as the server takes, or `null` when it is blank. */
fun mailSpaceTaskName(text: String): String? =
    text.trim().take(TASK_NAME_MAX_LENGTH).trimEnd().ifEmpty { null }

/**
 * How a write that names a space from the mail ended: [Done] with its answer, [Refused] for a reason the person can
 * read, or [Unavailable] when the server could not reach the provider's copy of an attachment.
 */
sealed interface MailSpaceOutcome<out T> {
    data class Done<out T>(val value: T) : MailSpaceOutcome<T>

    data class Refused(val refusal: MailSpaceRefusal) : MailSpaceOutcome<Nothing>

    data class Unavailable(val reason: MailContentUnavailable) : MailSpaceOutcome<Nothing>
}

/**
 * The link of a personal mail thread to a project of a space the person owns, and what they make in that space from a
 * linked thread. None of the writes waits on the device: each needs the server's own answer.
 */
interface MailSpaceRepository {
    /** Links the thread [threadId] to [project], in the place of the link it has. */
    suspend fun link(threadId: String, project: MailSpaceProject): RepositoryResult<MailSpaceOutcome<Unit>>

    suspend fun unlink(threadId: String): RepositoryResult<MailSpaceOutcome<Unit>>

    /**
     * Makes [task] in the project [project] the thread is linked to and answers the id of the task. The server refuses
     * it when the thread is linked to another project ([MailSpaceRefusal.LINK_CHANGED]).
     */
    suspend fun createTask(
        threadId: String,
        project: MailSpaceProject,
        task: MailSpaceTask,
    ): RepositoryResult<MailSpaceOutcome<MailSpaceItemRef>>

    /**
     * Copies the attachment [attachmentId] of the message [emailId] into the files of the project [project] its thread
     * is linked to and answers the id of the Files item, refused like [createTask]. The server may have to ask the mail
     * provider for the bytes.
     */
    suspend fun copyAttachment(
        emailId: String,
        attachmentId: String,
        project: MailSpaceProject,
    ): RepositoryResult<MailSpaceOutcome<MailSpaceItemRef>>
}

/** An item [itemId] of the space [spaceId]. */
data class MailSpaceItemRef(val spaceId: String, val itemId: String)

/**
 * The names of a thread's linked project. [spaceName] is `null` when the person's list of spaces does not have the
 * space or cannot be read. [project] is the project's name by the project list of the space, `null` for a project that
 * list does not have, or the failure of reading it.
 */
data class MailSpaceProjectNames(val spaceName: String?, val project: RepositoryResult<String?>)

/**
 * What the mail screens need of the spaces: the ones the person owns, the projects of one of them ([catalogOf] reads
 * the catalog bound to that space), the names of a linked project, and the writes of [links].
 */
class MailSpaceSharing(
    private val spaces: SpacesRepository,
    links: MailSpaceRepository,
    private val catalogOf: (String) -> CatalogRepository,
) : MailSpaceRepository by links {
    suspend fun ownedSpaces(): RepositoryResult<List<Space>> =
        spaces.spaces().map { all -> all.filter { it.role == SpaceRole.OWNER } }

    /** The open projects of the space [spaceId]. */
    suspend fun projects(spaceId: String): RepositoryResult<List<ProjectRef>> = catalogOf(spaceId).projects()

    /** The names of [project], whether it is open or closed. */
    suspend fun names(project: MailSpaceProject): MailSpaceProjectNames {
        val listed = (spaces.spaces() as? RepositoryResult.Content)?.value.orEmpty()
        return MailSpaceProjectNames(
            spaceName = listed.firstOrNull { it.id == project.spaceId }?.name,
            project = catalogOf(project.spaceId).projectTree().map { it.node(project.projectId)?.title },
        )
    }
}
