package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.core.ProjectRef

/** One project of a space, by its ids. */
data class MailSpaceProjectRef(val spaceId: String, val projectId: String)

/**
 * What is known of the project a thread is linked to: its names are being read ([LOADING]), it can be opened
 * ([READY]), the space does not have it any more ([UNAVAILABLE]), or the projects of the space could not be read
 * ([ERROR]).
 */
enum class MailSpaceProjectPhase { LOADING, READY, UNAVAILABLE, ERROR }

/** A linked project as a screen names it; a name is `null` until it is read and while it cannot be. */
data class MailSpaceProjectView(
    val project: MailSpaceProjectRef,
    val phase: MailSpaceProjectPhase = MailSpaceProjectPhase.LOADING,
    val projectName: String? = null,
    val spaceName: String? = null,
) {
    /**
     * Whether the project can be opened and get a task or a copy. One its space does not have can only be replaced or
     * unlinked.
     */
    val usable: Boolean get() = phase != MailSpaceProjectPhase.UNAVAILABLE
}

/**
 * Why a write that names a space did not go through: a reason the person can read ([refusal], or [unavailable] for an
 * attachment the server could not fetch from its provider), else [kind], which is `null` for an exception nobody
 * expects.
 */
data class MailSpaceFailure(
    val kind: FailureKind?,
    val refusal: MailSpaceRefusal? = null,
    val unavailable: MailContentUnavailable? = null,
)

/**
 * The sheet that links the thread to a project: the space being picked ([spaceId], `null` before one is) and its open
 * projects. [failure] says why the last link did not go through.
 */
data class MailSpacePicker(
    val spaceId: String? = null,
    val projects: List<ProjectRef> = emptyList(),
    val projectsPhase: ChoicesPhase = ChoicesPhase.IDLE,
    val failure: MailSpaceFailure? = null,
)

/**
 * The sheet that makes a task in the space; it starts with [suggestedName], the subject of the thread. It stays open
 * without a link while it has a [failure] to show.
 */
data class MailSpaceTaskForm(val suggestedName: String, val failure: MailSpaceFailure? = null)

enum class MailSpaceItemKind { PROJECT, TASK, FILE }

/** Something of a space the app can open. */
data class MailSpaceItem(val kind: MailSpaceItemKind, val spaceId: String, val itemId: String)

/** The task made last in a space from the thread, which the screen offers to open until it is left. */
data class MailSpaceMadeTask(val item: MailSpaceItem, val name: String, val spaceName: String?)

/**
 * The thread's side of the spaces the person owns. [spaces] are those spaces, empty for a person who owns none, who
 * is offered nothing. [link] is the project the thread is linked to. [writingLink] and [creatingTask] are `true` while
 * the link is written and while a task is made, also after their sheet was closed. [picker] and [taskForm] are the
 * open sheets. [failure] says next to [MailThreadState.actionFailed] why a write whose sheet is closed, or that has
 * none, did not go through.
 */
data class MailThreadSpaceState(
    val spaces: List<ShareSpace> = emptyList(),
    val link: MailSpaceProjectView? = null,
    val writingLink: Boolean = false,
    val picker: MailSpacePicker? = null,
    val creatingTask: Boolean = false,
    val taskForm: MailSpaceTaskForm? = null,
    val madeTask: MailSpaceMadeTask? = null,
    val failure: MailSpaceFailure? = null,
)

/**
 * A copy of an attachment into the space its thread is linked to, apart from its save into the person's own Files.
 * [item] is the file of the space once it is there.
 */
data class MailAttachmentCopy(
    val phase: MailAttachmentSavePhase = MailAttachmentSavePhase.IDLE,
    val item: MailSpaceItem? = null,
    val failure: MailSpaceFailure? = null,
)

/** What the person does with the link of a thread, and the task they make through it. */
sealed interface MailThreadSpaceAction {
    /** Opens the choice of a project, at the space the thread is linked to or the only one the person owns. */
    data object OpenPicker : MailThreadSpaceAction

    data class ChooseSpace(val spaceId: String) : MailThreadSpaceAction

    /** Links the thread to a project of the chosen space, in the place of the link it has. */
    data class Link(val projectId: String) : MailThreadSpaceAction

    data object ClosePicker : MailThreadSpaceAction

    data object Unlink : MailThreadSpaceAction

    data object OpenTaskForm : MailThreadSpaceAction

    /** Makes a task in the linked project; [day] is `yyyy-MM-dd`, `null` for none. A blank [name] sends nothing. */
    data class CreateTask(val name: String, val day: String?) : MailThreadSpaceAction

    data object CloseTaskForm : MailThreadSpaceAction
}
