import CoreKit
import Foundation

// MARK: - Title and icon
extension MacDestination {

    /// The name of the kind of the page: the title of its tab until the page tells its own.
    public var kindTitle: String {
        switch self {
        case .start: String(localized: "page.start", bundle: .module)
        case .inbox: String(localized: "page.inbox", bundle: .module)
        case .journal: String(localized: "page.journal", bundle: .module)
        case .calendar: String(localized: "page.calendar", bundle: .module)
        case .invitations: String(localized: "page.invitations", bundle: .module)
        case .tasks: String(localized: "page.tasks", bundle: .module)
        case .item(let kind, _, _): Self.itemTitle(kind)
        case .meeting: String(localized: "page.event", bundle: .module)
        case .collection(let target, _): Self.collectionTitle(target)
        case .collectionItem(_, let databaseKey, _): Self.collectionItemTitle(databaseKey: databaseKey)
        case .note: String(localized: "page.note", bundle: .module)
        case .mail(_, let title): title ?? String(localized: "page.mail", bundle: .module)
        case .mailThread: String(localized: "page.mailThread", bundle: .module)
        case .mailCompose: String(localized: "page.mailCompose", bundle: .module)
        case .projectMailSignals: String(localized: "page.mailSignals", bundle: .module)
        case .projectMail: String(localized: "page.mail", bundle: .module)
        case .semp(let place): Self.sempTitle(place)
        case .projectAgent: String(localized: "page.projectAgent", bundle: .module)
        case .aiChanges: String(localized: "page.aiChanges", bundle: .module)
        case .habits: String(localized: "page.habits", bundle: .module)
        case .habit: String(localized: "page.habit", bundle: .module)
        case .sleep: String(localized: "page.sleep", bundle: .module)
        case .recordings: String(localized: "page.recordings", bundle: .module)
        case .transcript: String(localized: "page.transcript", bundle: .module)
        case .trash: String(localized: "page.trash", bundle: .module)
        case .settings: String(localized: "page.settings", bundle: .module)
        case .pending(.finance): String(localized: "page.finance", bundle: .module)
        }
    }

    /// The icon of the kind of the page, in the color the iPhone app's overview gives it.
    public var kindIcon: MacPageIcon {
        switch self {
        case .start: MacPageIcon(symbol: "square.on.square.dashed")
        case .inbox: MacPageIcon(symbol: "tray", hex: "#FF3B30")
        case .journal: MacPageIcon(symbol: "book", hex: "#B08D45")
        case .calendar, .invitations, .item(.event, _, _), .meeting: MacPageIcon(symbol: "calendar", hex: "#FF3B30")
        case .tasks, .item(.task, _, _): MacPageIcon(symbol: "checkmark.circle", hex: "#007AFF")
        case .collection(let target, _): Self.collectionIcon(target)
        case .collectionItem(_, "projects", _): .project(color: nil)
        case .collectionItem(_, let databaseKey, _): Self.databaseIcon(databaseKey)
        case .note: MacPageIcon(symbol: "doc.text")
        case .mail, .mailThread, .mailCompose, .projectMailSignals, .projectMail:
            MacPageIcon(symbol: "envelope", hex: "#1C6ED6")
        case .semp, .projectAgent, .aiChanges: MacPageIcon(symbol: "sparkles", hex: "#5856D6")
        case .habits, .habit: MacPageIcon(symbol: "flame", hex: "#FF5E3A")
        case .sleep: MacPageIcon(symbol: "bed.double", hex: "#5856D6")
        case .recordings, .transcript: MacPageIcon(symbol: "mic", hex: "#1C1C1E")
        case .trash: MacPageIcon(symbol: "trash")
        case .settings: MacPageIcon(symbol: "gearshape")
        case .pending(.finance): MacPageIcon(symbol: "creditcard", hex: "#34C759")
        }
    }
}

// MARK: - Private
private extension MacDestination {

    static func itemTitle(_ kind: ItemKind) -> String {
        switch kind {
        case .task: String(localized: "page.task", bundle: .module)
        case .event: String(localized: "page.event", bundle: .module)
        }
    }

    static func sempTitle(_ place: MacSempPlace) -> String {
        switch place {
        case .thread(_, _, _, let title, _): title ?? String(localized: "page.semp", bundle: .module)
        case .chats: String(localized: "page.semp.chats", bundle: .module)
        case .approvals: String(localized: "page.semp.approvals", bundle: .module)
        case .status: String(localized: "page.semp.status", bundle: .module)
        case .run: String(localized: "page.semp.run", bundle: .module)
        }
    }

    static func collectionTitle(_ target: CollectionTarget) -> String {
        if let key = databaseKey(of: target), key == "projects" {
            return String(localized: "page.projects", bundle: .module)
        }
        return String(localized: "page.collection", bundle: .module)
    }

    static func collectionItemTitle(databaseKey: String?) -> String {
        databaseKey == "projects"
            ? String(localized: "page.project", bundle: .module)
            : String(localized: "page.item", bundle: .module)
    }

    static func databaseKey(of target: CollectionTarget) -> String? {
        switch target {
        case .whole(let databaseKey, _, let ownerModuleId): databaseKey ?? ownerModuleId
        case .ofItem(let databaseKey, _, _, _): databaseKey
        case .matching(let databaseKey, _, _, _, _): databaseKey
        }
    }

    static func collectionIcon(_ target: CollectionTarget) -> MacPageIcon {
        let key = databaseKey(of: target)
        return key == "projects" ? MacPageIcon(symbol: "square.stack", hex: "#AF52DE") : databaseIcon(key)
    }

    static func databaseIcon(_ key: String?) -> MacPageIcon {
        MacPageIcon(symbol: MacSymbols.database(key))
    }
}
