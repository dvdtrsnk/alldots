import Foundation

/// How a property of an item is drawn and edited.
public enum FieldKind: Equatable, Sendable {

    case text, longText, number, select, multiSelect, date, time, checkbox, relation, file, url, member
}

/// A choice of a select property; the label is in the language of the signed-in person.
public struct FieldOption: Equatable, Sendable, Hashable {

    public let key: String
    public let label: String
    public let color: String?
    /// An SF Symbol name (`house.fill`) or an emoji; nil for a choice without an icon.
    public let icon: String?

    public init(key: String, label: String, color: String?, icon: String? = nil) {
        self.key = key
        self.label = label
        self.color = color
        self.icon = icon
    }
}

/// An item another item points at. `databaseKey` is nil for a database a person created. `path` is, for a project a
/// picker offers, the names from its top-level project down to it, itself last; it is empty for anything else.
public struct FieldTarget: Equatable, Sendable, Hashable {

    public let id: String
    public let databaseKey: String?
    public let title: String
    public let color: String?
    public let path: [String]
    /// The shared project it is in; nil for a personal one.
    public let spaceId: String?
    /// It is the root of a shared project.
    public let isShared: Bool

    public init(
        id: String,
        databaseKey: String?,
        title: String,
        color: String?,
        path: [String] = [],
        spaceId: String? = nil,
        isShared: Bool = false
    ) {
        self.id = id
        self.databaseKey = databaseKey
        self.title = title
        self.color = color
        self.path = path
        self.spaceId = spaceId
        self.isShared = isShared
    }
}

/// A member of a space as a screen names them: the display name, else the e-mail address. A former member left the
/// space or was removed from it.
public struct MemberView: Equatable, Sendable, Hashable {

    public let userId: String
    public let name: String
    public let former: Bool

    public init(userId: String, name: String, former: Bool) {
        self.userId = userId
        self.name = name
        self.former = former
    }
}

/// Who created an item of a space and who last changed it; nil is an attribution nobody holds any more.
public struct Attribution: Equatable, Sendable {

    public let createdBy: MemberView?
    public let lastChangedBy: MemberView?

    public init(createdBy: MemberView?, lastChangedBy: MemberView?) {
        self.createdBy = createdBy
        self.lastChangedBy = lastChangedBy
    }
}

/// What a property holds, ready to draw.
public enum FieldContent: Equatable, Sendable {

    case empty
    case text(String)
    case number(Double)
    case flag(Bool)
    /// A calendar day or a date with a time, as the server stores it.
    case day(String)
    /// A time of day, `HH:mm`.
    case clock(String)
    case link(String)
    case choices([FieldOption])
    case targets([FieldTarget])
    /// The members of a space a member property holds, by name.
    case members([MemberView])
    case blob(blobId: String, filename: String?, mimeType: String, byteSize: Int64)
}

/// Where a value that is not the item's own comes from.
public enum OriginKind: Equatable, Sendable {

    /// Follows its source until the first change.
    case inherited
    /// Was inherited and no longer follows its source.
    case inheritedBroken
    /// Always computed from another item.
    case derived
}

public enum OriginAuthor: Equatable, Sendable {

    case user
    case agent
}

/// The item a value is taken from; `title` is empty when the server did not name it.
public struct OriginSource: Equatable, Sendable, Hashable {

    public let itemId: String?
    public let databaseKey: String?
    public let title: String

    public init(itemId: String?, databaseKey: String?, title: String) {
        self.itemId = itemId
        self.databaseKey = databaseKey
        self.title = title
    }
}

public struct ValueOrigin: Equatable, Sendable {

    public let kind: OriginKind
    public let sources: [OriginSource]
    public let brokenBy: OriginAuthor?

    public init(kind: OriginKind, sources: [OriginSource], brokenBy: OriginAuthor?) {
        self.kind = kind
        self.sources = sources
        self.brokenBy = brokenBy
    }
}

/// One property of an item with its value, its choices and where the value comes from.
public struct FieldView: Equatable, Sendable, Identifiable {

    public let propertyKey: String
    public let name: String
    public let kind: FieldKind
    public let content: FieldContent
    public let options: [FieldOption]
    public let editable: Bool
    public let origin: ValueOrigin?

    public var id: String { propertyKey }

    public init(
        propertyKey: String,
        name: String,
        kind: FieldKind,
        content: FieldContent,
        options: [FieldOption],
        editable: Bool,
        origin: ValueOrigin?
    ) {
        self.propertyKey = propertyKey
        self.name = name
        self.kind = kind
        self.content = content
        self.options = options
        self.editable = editable
        self.origin = origin
    }
}
