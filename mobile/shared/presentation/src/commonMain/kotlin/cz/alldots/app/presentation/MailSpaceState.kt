package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailSharePreview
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
 * The sheet that links the thread to a shared project: the open projects the person can link. [failure] says why the
 * last link did not go through.
 */
data class MailSpacePicker(
    val projects: List<ProjectRef> = emptyList(),
    val projectsPhase: ChoicesPhase = ChoicesPhase.IDLE,
    val failure: MailSpaceFailure? = null,
)

/**
 * The sheet that makes a task in the linked [project]; it starts with [suggestedName], the subject of the thread. It
 * stays open without a link while it has a [failure] to show.
 */
data class MailSpaceTaskForm(
    val project: MailSpaceProjectView,
    val suggestedName: String,
    val failure: MailSpaceFailure? = null,
)

/**
 * Asks before the conversation is added to [project]: all its members will see it. [preview] counts what they will
 * see, `null` until it is read and when it cannot be.
 */
data class MailShareQuestion(val project: MailSpaceProjectView, val preview: MailSharePreview? = null)

enum class MailSpaceItemKind { PROJECT, TASK, FILE }

/** Something of a space the app can open. */
data class MailSpaceItem(val kind: MailSpaceItemKind, val spaceId: String, val itemId: String)

/** The task made last in a space from the thread, which the screen offers to open until it is left. */
data class MailSpaceMadeTask(val item: MailSpaceItem, val name: String, val spaceName: String?)

/**
 * The thread's side of the shared projects the person may edit. [canLink] is `true` when there is one, else they are
 * offered nothing. [links] are the projects the thread is linked to, in the order of the server, and [suggested] one
 * the server proposes. [writingLink] and [creatingTask] are `true` while a link is written and while a task is made,
 * also after their sheet was closed. [picker], [question] and [taskForm] are what is open. [failure] says next to
 * [MailThreadState.actionFailed] why a write whose sheet is closed, or that has none, did not go through.
 */
data class MailThreadSpaceState(
    val canLink: Boolean = false,
    val links: List<MailSpaceProjectView> = emptyList(),
    val suggested: MailSpaceProjectView? = null,
    val question: MailShareQuestion? = null,
    val writingLink: Boolean = false,
    val picker: MailSpacePicker? = null,
    val creatingTask: Boolean = false,
    val taskForm: MailSpaceTaskForm? = null,
    val madeTask: MailSpaceMadeTask? = null,
    val failure: MailSpaceFailure? = null,
) {
    /** The linked projects a task or a copy can be made in: none for a person who may edit no shared project. */
    val targets: List<MailSpaceProjectView> get() = if (canLink) links.filter { it.usable } else emptyList()
}

/**
 * A copy of an attachment into the space its thread is linked to, apart from its save into the person's own Files.
 * [item] is the file of the space once it is there.
 */
data class MailAttachmentCopy(
    val phase: MailAttachmentSavePhase = MailAttachmentSavePhase.IDLE,
    val item: MailSpaceItem? = null,
    val failure: MailSpaceFailure? = null,
)

/** What the person does with the links of a thread, and the task they make through one. */
sealed interface MailThreadSpaceAction {
    /** Opens the choice of a shared project. */
    data object OpenPicker : MailThreadSpaceAction

    /** Reads the projects of an open choice again. */
    data object RetryProjects : MailThreadSpaceAction

    /** Asks whether to add the conversation to the project; nothing is sent that adds it. */
    data class Link(val spaceId: String, val projectId: String) : MailThreadSpaceAction

    /** Adds the conversation to the project that was asked about. */
    data object ConfirmLink : MailThreadSpaceAction

    data object DismissLink : MailThreadSpaceAction

    data object ClosePicker : MailThreadSpaceAction

    data class Unlink(val project: MailSpaceProjectRef) : MailThreadSpaceAction

    data class OpenTaskForm(val project: MailSpaceProjectRef) : MailThreadSpaceAction

    /**
     * Makes a task in the project of the open form; [day] is `yyyy-MM-dd`, `null` for none. A blank [name] sends
     * nothing.
     */
    data class CreateTask(val name: String, val day: String?) : MailThreadSpaceAction

    data object CloseTaskForm : MailThreadSpaceAction
}
