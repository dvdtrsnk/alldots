package cz.alldots.app.presentation

import cz.alldots.app.core.EventLock
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.LockRefusal
import cz.alldots.app.core.ReturnedPage
import cz.alldots.app.core.SharedRecord

enum class ItemPhase { LOADING, CONTENT, ERROR }

/** The item and the collection it belongs to; names and colors are in the language of the signed-in person. */
data class ItemHeader(
    val itemId: String,
    val databaseId: String,
    val databaseKey: String?,
    val databaseName: String,
    val icon: String?,
    val color: String?,
    val title: String,
    val readOnly: Boolean = false,
    /** The root of a shared project. */
    val isShared: Boolean = false,
)

/** A collection connected to the item: [count] items of one database, openable as a collection. */
data class RelatedView(
    val databaseId: String,
    val databaseKey: String?,
    val name: String,
    val icon: String?,
    val color: String?,
    val count: Int,
    /** The row is the mail of a shared project below this one; [name] stays that of the mail's database. */
    val projectMail: ProjectMailLine? = null,
)

/** The shared project whose mail a related row is. */
data class ProjectMailLine(val spaceId: String, val projectId: String, val projectName: String)

enum class PageStatus { LOADING, READY, SAVING, CONFLICT, ERROR }

/**
 * The item's own document as Markdown at [version]; [failure] explains [PageStatus.ERROR], and `null` there is
 * unexpected.
 */
data class PageView(val status: PageStatus, val markdown: String, val failure: FailureKind?, val version: String = "")

enum class PreviewStatus { LOADING, READY, ERROR }

/** A downloaded file shown in full; [base64] holds its bytes once [status] is [PreviewStatus.READY]. */
data class PreviewView(
    val blobId: String,
    val filename: String?,
    val mimeType: String,
    val status: PreviewStatus,
    val base64: String?,
    val failure: FailureKind?,
)

/** Items a relation can be pointed at, found by a search of the target database. */
data class PickerView(
    val propertyKey: String,
    val name: String,
    val loading: Boolean,
    val failure: Failed?,
    val candidates: List<TargetView>,
    /** In a shared project, the person's own items that have no copy there; they are listed after [candidates]. */
    val own: List<TargetView> = emptyList(),
)

data class PersonalLinkItem(val id: String, val title: String)

data class PersonalLinkGroup(
    val databaseId: String,
    val databaseKey: String?,
    val databaseName: String?,
    val count: Int,
    val items: List<PersonalLinkItem>,
)

data class ImpactEntry(val databaseKey: String?, val count: Int)

/** What deleting the item reaches, to be stated before it is confirmed. [subprojects] become top-level projects. */
data class ImpactView(
    val related: List<ImpactEntry>,
    val nestedItems: Int,
    val nestedPages: Int,
    val takenOverValues: Int,
    val seriesInstances: Int,
    val attachments: Int,
    val hostEvents: Int,
    val subprojects: Int,
)

/** A project as the detail of a project lists it: the one above it, or one below it. */
data class ProjectLine(
    val id: String,
    val title: String,
    val color: String?,
    val closed: Boolean,
    val spaceId: String? = null,
    val isShared: Boolean = false,
)

/** A project below the one the detail shows; [depth] is 1 for a direct subproject, 2 for one of its own, and so on. */
data class SubprojectLine(val project: ProjectLine, val depth: Int)

/**
 * The offer to close the subprojects too: the project was set to [status] (`done` or `archived`) while [count] of the
 * projects below it are still active. [CloseOffer] stays until it is taken, dismissed, or nothing below is active.
 */
data class CloseOffer(val status: String, val count: Int)

/**
 * What a project's detail shows beside its fields: its [parent] (`null` for a top-level project), every project below
 * it as [subprojects] (parents before their children, in the list's order), and whether its related collections count
 * the subprojects' items as well ([includeSubprojects]; `false` is "Only this project"). [closeOffer] is the offer to
 * close the subprojects too, and [closing] is true while they are being closed.
 */
data class ProjectView(
    val parent: ProjectLine?,
    val subprojects: List<SubprojectLine>,
    val includeSubprojects: Boolean,
    val closeOffer: CloseOffer?,
    val closing: Boolean,
    val color: String?,
)

/** The delete confirmation: it first reads the impact, then waits for the person. */
data class DeletionView(val loading: Boolean, val failure: Failed?, val impact: ImpactView?, val deleting: Boolean)

/** A write that did not go through; [kind] is `null` for an unexpected failure. */
data class ItemWriteFailure(val propertyKey: String?, val kind: FailureKind?)

/**
 * Everything one item detail shows. [saving] is true while an edit is being written or waits to be; [deleted] once the
 * item is gone, deleted or hidden because its app module was switched off. [writeFailure] is the last write that
 * failed; [choiceFailure] is the last write of a choice itself (added and set, renamed, recolored or removed) that did
 * not go through, kept apart so that only the place that manages choices shows it. The next edit the person makes
 * clears both; one that waited while the write failed does not. [swatches] are the colours a choice can be given, in
 * the order they are offered. [picture] is among [fields]. [project] is set for a project whose neighbours could be read.
 */
data class ItemState(
    val phase: ItemPhase = ItemPhase.LOADING,
    val failure: FailureKind? = null,
    val header: ItemHeader? = null,
    val fields: List<FieldView> = emptyList(),
    val related: List<RelatedView> = emptyList(),
    val page: PageView = PageView(PageStatus.LOADING, "", null),
    val preview: PreviewView? = null,
    val picker: PickerView? = null,
    val deletion: DeletionView? = null,
    val project: ProjectView? = null,
    val saving: Boolean = false,
    val writeFailure: ItemWriteFailure? = null,
    val choiceFailure: ItemWriteFailure? = null,
    val deleted: Boolean = false,
    val swatches: List<CalendarSwatch> = CALENDAR_SWATCHES,
    /** The item is one of a shared space, which has no mail threads or mail signals of its own. */
    val inSpace: Boolean = false,
    /** The person owns the space of the item, so threads of their own mail can be linked to its projects. */
    val ownsSpace: Boolean = false,
    /** The member can only read: only the personal properties of the item can be set, nothing else is edited. */
    val readOnly: Boolean = false,
    /** Who created the item and who last changed it, in a space; `null` outside one or when neither is named. */
    val attribution: Attribution? = null,
    val picture: ItemPicture? = null,
    val move: ItemMoveView = ItemMoveView(),
    /** Why the event's calendar keeps the person from changing what it holds and from deleting it. */
    val calendarLock: EventLock? = null,
    /** What the person alone has tied to a project of a space, by collection. */
    val personalLinks: List<PersonalLinkGroup> = emptyList(),
    /**
     * The shared projects whose part of [related] could not be read. No app draws them; drawing them is left to a later
     * change.
     */
    val unavailableProjects: List<String> = emptyList(),
    /** The item is a copy of a health record, or a file or subpage of one: it is read-only. */
    val sharedRecord: SharedRecord? = null,
    val bring: BringQuestion? = null,
    val question: RecordTakeOut? = null,
    /** The last write the server refused because it changed a copy of a health record. */
    val refusal: LockRefusal? = null,
    /** The pages ended sharings left at a person or company of the person's own. */
    val returnedPages: List<ReturnedPage> = emptyList(),
    /** The page shows what a reply changed in its text, so it is drawn where the changes can be marked. */
    val changesMarked: Boolean = false,
)
