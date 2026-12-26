import Foundation

public enum ItemPhase: Equatable, Sendable {

    case loading, content, error
}

/// The item and the collection it belongs to; names and colors are in the language of the signed-in person.
public struct ItemHeader: Equatable, Sendable {

    public let itemId: String
    public let databaseId: String
    public let databaseKey: String?
    public let databaseName: String
    public let icon: String?
    public let color: String?
    public let title: String
    /// The person can only read the item.
    public let readOnly: Bool
    /// The item is the root of a shared project.
    public let isShared: Bool

    public init(
        itemId: String,
        databaseId: String,
        databaseKey: String?,
        databaseName: String,
        icon: String?,
        color: String?,
        title: String,
        readOnly: Bool = false,
        isShared: Bool = false
    ) {
        self.itemId = itemId
        self.databaseId = databaseId
        self.databaseKey = databaseKey
        self.databaseName = databaseName
        self.icon = icon
        self.color = color
        self.title = title
        self.readOnly = readOnly
        self.isShared = isShared
    }
}

/// An item the person alone has tied to a shared project.
public struct PersonalLinkItem: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String

    public init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

/// The items of one database of the person's own that are tied to a shared project.
public struct PersonalLinkGroup: Equatable, Sendable, Identifiable {

    public let databaseId: String
    public let databaseKey: String?
    public let databaseName: String?
    public let count: Int
    public let items: [PersonalLinkItem]

    public var id: String { databaseId }

    public init(
        databaseId: String,
        databaseKey: String?,
        databaseName: String?,
        count: Int,
        items: [PersonalLinkItem]
    ) {
        self.databaseId = databaseId
        self.databaseKey = databaseKey
        self.databaseName = databaseName
        self.count = count
        self.items = items
    }
}

/// A collection connected to the item: `count` items of one database, openable as a collection.
public struct RelatedView: Equatable, Sendable, Identifiable {

    public let databaseId: String
    public let databaseKey: String?
    public let name: String
    public let icon: String?
    public let color: String?
    public let count: Int
    /// Set for the row of the mail of a shared project below a personal one, which stands beside the person's own.
    public let projectMail: ProjectMailLine?

    public var id: String { projectMail.map { "\(databaseId)/\($0.projectId)" } ?? databaseId }

    public init(
        databaseId: String,
        databaseKey: String?,
        name: String,
        icon: String?,
        color: String?,
        count: Int,
        projectMail: ProjectMailLine? = nil
    ) {
        self.databaseId = databaseId
        self.databaseKey = databaseKey
        self.name = name
        self.icon = icon
        self.color = color
        self.count = count
        self.projectMail = projectMail
    }
}

/// The shared project `projectId` of the space `spaceId`, whose mail a related row counts.
public struct ProjectMailLine: Equatable, Sendable {

    public let spaceId: String
    public let projectId: String
    public let projectName: String

    public init(spaceId: String, projectId: String, projectName: String) {
        self.spaceId = spaceId
        self.projectId = projectId
        self.projectName = projectName
    }
}

public enum PageStatus: Equatable, Sendable {

    case loading, ready, saving, conflict, error
}

/// The item's own document as Markdown; `failure` explains `.error` (nil there is unexpected).
public struct PageView: Equatable, Sendable {

    public let status: PageStatus
    public let markdown: String
    public let failure: FailureKind?

    public init(status: PageStatus, markdown: String, failure: FailureKind?) {
        self.status = status
        self.markdown = markdown
        self.failure = failure
    }
}

public enum PreviewStatus: Equatable, Sendable {

    case loading, ready, error
}

/// The picture that stands for an item: the property that holds it and the blob behind it.
public struct ItemPicture: Hashable, Sendable {

    public let propertyKey: String
    public let blobId: String

    public init(propertyKey: String, blobId: String) {
        self.propertyKey = propertyKey
        self.blobId = blobId
    }
}

/// A downloaded file shown in full; `base64` holds its bytes once the status is `.ready`.
public struct PreviewView: Equatable, Sendable {

    public let blobId: String
    public let filename: String?
    public let mimeType: String
    public let status: PreviewStatus
    public let base64: String?
    public let failure: FailureKind?

    public init(
        blobId: String,
        filename: String?,
        mimeType: String,
        status: PreviewStatus,
        base64: String?,
        failure: FailureKind?
    ) {
        self.blobId = blobId
        self.filename = filename
        self.mimeType = mimeType
        self.status = status
        self.base64 = base64
        self.failure = failure
    }
}

/// Items a relation can be pointed at, found by a search of the target database.
public struct PickerView: Equatable, Sendable {

    public let propertyKey: String
    public let name: String
    public let loading: Bool
    public let failure: Failed?
    public let candidates: [FieldTarget]
    /// In a shared project, the person's own items that have no copy there; they are listed after `candidates`.
    public let own: [FieldTarget]

    public init(
        propertyKey: String,
        name: String,
        loading: Bool,
        failure: Failed?,
        candidates: [FieldTarget],
        own: [FieldTarget] = []
    ) {
        self.propertyKey = propertyKey
        self.name = name
        self.loading = loading
        self.failure = failure
        self.candidates = candidates
        self.own = own
    }
}

public struct ImpactEntry: Equatable, Sendable {

    public let databaseKey: String?
    public let count: Int

    public init(databaseKey: String?, count: Int) {
        self.databaseKey = databaseKey
        self.count = count
    }
}

/// What deleting the item reaches, to be stated before it is confirmed.
public struct ImpactView: Equatable, Sendable {

    public let related: [ImpactEntry]
    public let nestedItems: Int
    public let nestedPages: Int
    public let takenOverValues: Int
    public let seriesInstances: Int
    public let attachments: Int
    public let hostEvents: Int
    /// The projects directly below a project that become top-level projects when it is deleted.
    public let subprojects: Int

    public init(
        related: [ImpactEntry],
        nestedItems: Int,
        nestedPages: Int,
        takenOverValues: Int,
        seriesInstances: Int,
        attachments: Int,
        hostEvents: Int,
        subprojects: Int = 0
    ) {
        self.related = related
        self.nestedItems = nestedItems
        self.nestedPages = nestedPages
        self.takenOverValues = takenOverValues
        self.seriesInstances = seriesInstances
        self.attachments = attachments
        self.hostEvents = hostEvents
        self.subprojects = subprojects
    }
}

/// The delete confirmation: it first reads the impact, then waits for the person.
public struct DeletionView: Equatable, Sendable {

    public let loading: Bool
    public let failure: Failed?
    public let impact: ImpactView?
    public let deleting: Bool

    public init(loading: Bool, failure: Failed?, impact: ImpactView?, deleting: Bool) {
        self.loading = loading
        self.failure = failure
        self.impact = impact
        self.deleting = deleting
    }
}

/// A write that did not go through; `kind` is nil for an unexpected failure.
public struct ItemWriteFailure: Equatable, Sendable {

    public let propertyKey: String?
    public let kind: FailureKind?

    public init(propertyKey: String?, kind: FailureKind?) {
        self.propertyKey = propertyKey
        self.kind = kind
    }
}

/// Everything one item detail shows.
public struct ItemState: Equatable, Sendable {

    public var phase: ItemPhase
    /// The expected failure behind `.error`; nil for an unexpected one.
    public var failure: FailureKind?
    public var header: ItemHeader?
    public var fields: [FieldView]
    public var related: [RelatedView]
    public var page: PageView
    public var preview: PreviewView?
    public var picker: PickerView?
    public var deletion: DeletionView?
    /// What only a project has; nil for any other item.
    public var project: ProjectView?
    public var saving: Bool
    /// The last write that failed; the item screen shows it as an alert.
    public var writeFailure: ItemWriteFailure?
    /// The last write of a choice itself (added and set, renamed, recolored or removed) that did not go through,
    /// shown only where choices are managed.
    public var choiceFailure: ItemWriteFailure?
    public var deleted: Bool
    /// The colours a choice can be given, in the order they are offered.
    public var swatches: [CalendarSwatch]
    /// The screen is the one of a shared space: no threads or mail signals of its own, recurrence or habit control.
    public var inSpace: Bool
    /// The person owns the space of the item, so threads of their own mail can be linked to its projects.
    public var ownsSpace: Bool
    /// The member can only read the space: the screen offers no create, edit, trash or reorder.
    public var readOnly: Bool
    /// Who created the item and who last changed it, in a space; nil outside one or when neither is named.
    public var attribution: Attribution?
    /// Its picture among the `fields`; nil when it has none or the person took it away.
    public var picture: ItemPicture?
    /// The move to a project of another tenant that is being asked about or made.
    public var move: ItemMoveView
    /// What only the person has tied to a shared project.
    public var personalLinks: [PersonalLinkGroup]
    /// Why the event's calendar keeps the person from changing what it holds and from deleting it.
    public var calendarLock: EventLock?
    /// The item is a copy of a health record, or a file or subpage of one: it is read-only.
    public var sharedRecord: SharedRecord?
    /// The question before something of the person's own is brought into a shared project.
    public var bring: BringQuestion?
    /// The question before a health record is taken out of a project.
    public var question: RecordTakeOut?
    /// The last write the server refused because it changed a copy of a health record.
    public var refusal: LockRefusal?
    /// The pages ended sharings left at a person or company of the person's own.
    public var returnedPages: [ReturnedPage]

    public init(
        phase: ItemPhase = .loading,
        failure: FailureKind? = nil,
        header: ItemHeader? = nil,
        fields: [FieldView] = [],
        related: [RelatedView] = [],
        page: PageView = PageView(status: .loading, markdown: "", failure: nil),
        preview: PreviewView? = nil,
        picker: PickerView? = nil,
        deletion: DeletionView? = nil,
        project: ProjectView? = nil,
        saving: Bool = false,
        writeFailure: ItemWriteFailure? = nil,
        choiceFailure: ItemWriteFailure? = nil,
        deleted: Bool = false,
        swatches: [CalendarSwatch] = [],
        inSpace: Bool = false,
        ownsSpace: Bool = false,
        readOnly: Bool = false,
        attribution: Attribution? = nil,
        picture: ItemPicture? = nil,
        move: ItemMoveView = ItemMoveView(),
        personalLinks: [PersonalLinkGroup] = [],
        calendarLock: EventLock? = nil,
        sharedRecord: SharedRecord? = nil,
        bring: BringQuestion? = nil,
        question: RecordTakeOut? = nil,
        refusal: LockRefusal? = nil,
        returnedPages: [ReturnedPage] = []
    ) {
        self.phase = phase
        self.failure = failure
        self.header = header
        self.fields = fields
        self.related = related
        self.page = page
        self.preview = preview
        self.picker = picker
        self.deletion = deletion
        self.project = project
        self.saving = saving
        self.writeFailure = writeFailure
        self.choiceFailure = choiceFailure
        self.deleted = deleted
        self.swatches = swatches
        self.inSpace = inSpace
        self.ownsSpace = ownsSpace
        self.readOnly = readOnly
        self.attribution = attribution
        self.picture = picture
        self.move = move
        self.personalLinks = personalLinks
        self.calendarLock = calendarLock
        self.sharedRecord = sharedRecord
        self.bring = bring
        self.question = question
        self.refusal = refusal
        self.returnedPages = returnedPages
    }
}

public enum ItemAction: Equatable, Sendable {

    case retry
    /// Reads the item again over what is on screen, for when the screen appears again.
    case refresh
    case dismissWriteFailure
    /// Sends the move offered in `move`.
    case confirmMove
    case dismissMove
    /// Brings what `bring` asks about into the shared project and links the copy.
    case confirmBring
    /// Writes the person's own link instead, which only they see.
    case linkOnlyForMe
    case dismissBring
    /// Takes the health record of `question` out of its project for everybody.
    case confirmTakeOut
    case dismissTakeOut
    case edit(Edit)
    case picker(Picker)
    case page(Page)
    case preview(Preview)
    case deletion(Deletion)
    case project(Project)
    case navigate(Navigate)

    /// Writes to the item's properties and values, one after the other: one made while another is being written, or
    /// before the item is read, waits. `shown` is what the field or picker began with, when the item shows another.
    public enum Edit: Equatable, Sendable {

        case rename(String, shown: String? = nil)
        /// What the person typed into a text, link, date, time or number property, read by the property's kind; an
        /// empty text clears it, and one that is no such value changes nothing.
        case setText(propertyKey: String, text: String, shown: String? = nil)
        case setNumber(propertyKey: String, number: Double?, shown: String? = nil)
        case setFlag(propertyKey: String, isOn: Bool)
        case setChoices(propertyKey: String, keys: [String], shown: [String]? = nil)
        /// Writes a member property: exactly these members (user ids), from the member picker; none clears it.
        case setMembers(propertyKey: String, userIds: [String], shown: [String]? = nil)
        /// Chooses `key` in a select or multi-select, or takes it away when the item holds it once the edit is due.
        case toggleChoice(propertyKey: String, key: String)
        /// Adds a new choice named `label` to a select or multi-select and sets it on the item, a multi-select keeping
        /// the choices it holds; a blank name changes nothing.
        case addChoice(propertyKey: String, label: String)
        /// Renames the choice `key` to `label` for every item of the database; a blank name changes nothing.
        case renameChoice(propertyKey: String, key: String, label: String)
        /// Gives the choice `key` the colour `color` (`#RRGGBB`) for every item of the database.
        case recolorChoice(propertyKey: String, key: String, color: String)
        /// Removes the choice `key`, and with it the key from every item that holds it.
        case removeChoice(propertyKey: String, key: String)
        /// Ends the link that makes a value follow its source; the value stays as the item's own.
        case unlink(propertyKey: String)
        /// Makes the value follow its source again.
        case relink(propertyKey: String)
        /// Points a relation at the item `targetId`, beside the others or in place of the one it holds.
        case addTarget(propertyKey: String, targetId: String)
        case removeTarget(propertyKey: String, targetId: String)
    }

    /// Points a relation at another item.
    public enum Picker: Equatable, Sendable {

        case open(propertyKey: String)
        case search(String)
        case choose(targetId: String)
        case close
    }

    public enum Page: Equatable, Sendable {

        case save(String)
        case reload
    }

    public enum Preview: Equatable, Sendable {

        case load(propertyKey: String)
        case close
    }

    public enum Deletion: Equatable, Sendable {

        case request
        case cancel
        case confirm
    }

    /// What only a project does: its subprojects.
    public enum Project: Equatable, Sendable {

        /// Counts what is tied to the projects below this one as well (true, the default) or only what is tied to it
        /// ("Only this project"); the related collections are read again.
        case setIncludeSubprojects(Bool)
        /// Sets the status the project was just given on every subproject that is still active, one write each.
        case closeSubprojects
        /// Leaves the active subprojects as they are.
        case dismissCloseOffer
    }

    public enum Navigate: Equatable, Sendable {

        /// `projectId` picks the row of a shared project below.
        case openRelated(databaseId: String, projectId: String? = nil)
        case openTarget(id: String, databaseKey: String?)
        /// Opens an item only the person sees, in their own tenant.
        case openPersonalLink(itemId: String, databaseKey: String?)
        /// Opens a page of `returnedPages` as a subpage of the notes opens.
        case openReturnedPage(id: String)
    }
}

public enum ItemEffect: Equatable, Sendable {

    case openItem(itemId: String, databaseKey: String?, spaceId: String? = nil)
    /// Open the collection of the items a related collection holds; `filterJson` is passed back to the collection.
    case openCollection(databaseId: String, databaseKey: String?, filterJson: String?, relationKey: String?)
    /// Open the conversations in the mail of the shared project `projectId` of the space `spaceId`.
    case openProjectMail(projectId: String, spaceId: String)
    /// Open the page `pageId`, titled `title`, as a subpage of the item's notes.
    case openPage(pageId: String, title: String)
    /// The item was deleted; its screen is to be closed.
    case close
}

public typealias ItemScreenModel = ScreenModel<ItemState, ItemAction, ItemEffect>

/// Item screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedItemScreenModel = ScriptedScreenModel<ItemState, ItemAction, ItemEffect>
