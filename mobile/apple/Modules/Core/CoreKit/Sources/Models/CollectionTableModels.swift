import Foundation

/// One property of a collection as a column of a table. `isEditable` is false for a property the system or a module
/// owns and for a file; `isSortable` says whether the server orders by it.
public struct CollectionColumn: Equatable, Sendable, Identifiable {

    public let propertyKey: String
    public let name: String
    public let kind: FieldKind
    public let options: [FieldOption]
    /// Whether the system or a module fills the property.
    public let isSystem: Bool
    public let isEditable: Bool
    public let isSortable: Bool

    public var id: String { propertyKey }

    public init(
        propertyKey: String,
        name: String,
        kind: FieldKind,
        options: [FieldOption] = [],
        isSystem: Bool = false,
        isEditable: Bool = true,
        isSortable: Bool = true
    ) {
        self.propertyKey = propertyKey
        self.name = name
        self.kind = kind
        self.options = options
        self.isSystem = isSystem
        self.isEditable = isEditable
        self.isSortable = isSortable
    }
}

/// What one item holds in a column; a value computed from another item is not editable.
public struct CollectionCell: Equatable, Sendable {

    public let content: FieldContent
    public let isEditable: Bool
    public let origin: ValueOrigin?

    public init(content: FieldContent, isEditable: Bool = true, origin: ValueOrigin? = nil) {
        self.content = content
        self.isEditable = isEditable
        self.origin = origin
    }
}

/// The column the person ordered a table by.
public struct ColumnSort: Equatable, Sendable, Hashable {

    public let propertyKey: String
    public let isDescending: Bool

    public init(propertyKey: String, isDescending: Bool) {
        self.propertyKey = propertyKey
        self.isDescending = isDescending
    }
}

/// A collection as a table: its title property, every other property a person can read as a column, and the cells of
/// every item the sections show, by the item's id and the column's key, with the picture of each item that has one.
/// `sort` is nil while the collection is in one
/// of its own orders (`CollectionState.selectedSort`).
public struct CollectionTable: Equatable, Sendable {

    public let titleKey: String
    public let titleName: String
    public let columns: [CollectionColumn]
    public let cells: [String: [String: CollectionCell]]
    public let pictures: [String: ItemPicture]
    public let sort: ColumnSort?
    /// The rows whose event a calendar keeps, by item id: they are not deleted, and the cells the calendar holds are
    /// not editable.
    public let locks: [String: EventLock]
    /// The rows that are copies of health records, by item id: they are not deleted and no cell of them but the tasks
    /// is edited.
    public let sharedRecords: [String: SharedRecord]

    public init(
        titleKey: String,
        titleName: String,
        columns: [CollectionColumn],
        cells: [String: [String: CollectionCell]],
        pictures: [String: ItemPicture] = [:],
        sort: ColumnSort? = nil,
        locks: [String: EventLock] = [:],
        sharedRecords: [String: SharedRecord] = [:]
    ) {
        self.titleKey = titleKey
        self.titleName = titleName
        self.columns = columns
        self.cells = cells
        self.pictures = pictures
        self.sort = sort
        self.locks = locks
        self.sharedRecords = sharedRecords
    }
}

/// What a table asks of its collection.
extension CollectionAction {

    public enum Table: Equatable, Sendable {

        /// Fills `CollectionState.table` from now on; a screen without a table never asks for it.
        case show
        /// Orders the rows by a column, with no groups but those of the section property, or, with nil, as the
        /// collection orders them itself.
        case sort(ColumnSort?)
        /// Writes what the person typed into a text, link, date, time or number property of every item, read by the
        /// property's kind: an empty text clears it, and one that is no such value changes nothing. Of the title, a
        /// blank text changes nothing. `shown` is the text the person began to type over, by the id of each item that
        /// shows another one by now.
        case setText(itemIds: [String], propertyKey: String, text: String, shown: [String: String] = [:])
        case setNumber(itemIds: [String], propertyKey: String, number: Double?)
        case setFlag(itemIds: [String], propertyKey: String, isOn: Bool)
        case setChoices(itemIds: [String], propertyKey: String, keys: [String])
        /// Chooses `added` and takes `removed` away in a select or multi-select, each item keeping its other choices.
        case changeChoices(itemIds: [String], propertyKey: String, added: [String], removed: [String])
        /// Moves the items to the trash.
        case delete(itemIds: [String])
        case subprojects(Subprojects)
    }

    /// The answer to `CollectionState.closeOffer`.
    public enum Subprojects: Equatable, Sendable {

        /// Sets every active project below the closed one to its status.
        case close
        case leave
    }
}
