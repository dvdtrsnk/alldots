package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailSharePreview
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole

/** A shared project, by the space it lives in, which a thread of the person's personal mail is linked to. */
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
 * The links of a personal mail thread to shared projects the person may edit, and what they make in such a space from a
 * linked thread. None of the writes waits on the device: each needs the server's own answer.
 */
interface MailSpaceRepository {
    /** What the members of [project] would see of the thread [threadId] were it linked; changes nothing. */
    suspend fun preview(threadId: String, project: MailSpaceProject): RepositoryResult<MailSharePreview>

    /** Adds the link of the thread [threadId] to [project]. */
    suspend fun link(threadId: String, project: MailSpaceProject): RepositoryResult<MailSpaceOutcome<Unit>>

    /** Takes the link of the thread [threadId] to [project] away. */
    suspend fun unlink(threadId: String, project: MailSpaceProject): RepositoryResult<MailSpaceOutcome<Unit>>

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
 * The names of a thread's linked project. [spaceName] is the name of the shared project, `null` when the person's list
 * of shared projects does not have the space or cannot be read. [project] is the project's name by the project list,
 * `null` for a project that list does not have, or the failure of reading it.
 */
data class MailSpaceProjectNames(val spaceName: String?, val project: RepositoryResult<String?>)

/**
 * What the mail screens need of the shared projects: the ones the person may edit, the projects they can link a thread
 * to, the names of a linked project, and the writes of [links].
 */
class MailSpaceSharing(
    private val sharedProjects: SharedProjectsRepository,
    links: MailSpaceRepository,
    private val catalog: CatalogRepository,
) : MailSpaceRepository by links {
    /** The shared projects the person owns or edits. */
    suspend fun writable(): RepositoryResult<List<SharedProject>> =
        sharedProjects.sharedProjects().map { all -> all.filter { it.space.role != SpaceRole.VIEWER } }

    /** The open projects of those shared projects, and of their subprojects. */
    suspend fun projects(): RepositoryResult<List<ProjectRef>> =
        catalog.projects().map { all -> all.filter { it.spaceId != null && !it.readOnly } }

    /**
     * The names of the shared projects whose members will read a message of a conversation that is linked to the
     * projects [linked], and that answers the mail of the space [answered], which counts only for a person who may edit
     * there. A shared project the person does not have is left out.
     */
    suspend fun readers(linked: List<MailSpaceProject>, answered: String?): RepositoryResult<List<String>> {
        val inConversation = linked.map { it.spaceId }.toSet()
        val spaces = (inConversation + listOfNotNull(answered)).toList()
        if (spaces.isEmpty()) return RepositoryResult.Content(emptyList())
        return sharedProjects.sharedProjects().map { all ->
            spaces.mapNotNull { id ->
                all.firstOrNull { it.space.id == id && (id in inConversation || it.space.role != SpaceRole.VIEWER) }
                    ?.name
            }
        }
    }

    /**
     * The names of [project], whether it is open or closed. The merged tree may lack projects of a tenant that did not
     * answer: while the shared project is still the person's, or that cannot be read, a missing one is a failure and not
     * a project that is gone.
     */
    suspend fun names(project: MailSpaceProject): MailSpaceProjectNames {
        val read = sharedProjects.sharedProjects()
        val listed = (read as? RepositoryResult.Content)?.value
        val shared = listed?.firstOrNull { it.space.id == project.spaceId }
        val tree = catalog.projectTree()
        val kept = listed == null || shared != null
        val title = if (kept && tree is RepositoryResult.Content && tree.value.mayLack(project)) {
            RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        } else {
            tree.map { it.node(project.projectId)?.title }
        }
        return MailSpaceProjectNames(spaceName = shared?.name, project = title)
    }

    /** Whether [this] cannot tell that [project] is gone: it holds nothing of its space, or that did not answer. */
    private fun ProjectTree.mayLack(project: MailSpaceProject): Boolean {
        val space = Tenant.Space(project.spaceId)
        return ids.none { node(it)?.tenant == space } || project.projectId !in this && space in unanswered
    }
}
