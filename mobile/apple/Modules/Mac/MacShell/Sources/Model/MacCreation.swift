import CoreKit
import Foundation
import MacKit

/// Something the person can make from anywhere: from the button of the sidebar, the menu bar and the search.
public struct MacCreation: Identifiable, Sendable {

    // MARK: - Properties
    public let id: String
    public let title: String
    public let symbol: String
    public let what: MacQuickCreate

    // MARK: - All
    @MainActor
    static func available(_ content: OverviewContent?) -> [MacCreation] {
        [task, event, project, capture, mail] + (content?.transcriptsEnabled == true ? [recording] : [])
    }

    public static let task = MacCreation(
        id: "task", title: String(localized: "create.task", bundle: .module), symbol: "checkmark.circle", what: .task()
    )
    public static let event = MacCreation(
        id: "event", title: String(localized: "create.event", bundle: .module), symbol: "calendar", what: .event()
    )
    public static let project = MacCreation(
        id: "project", title: String(localized: "create.project", bundle: .module), symbol: "folder", what: .project()
    )
    public static let capture = MacCreation(
        id: "capture", title: String(localized: "create.capture", bundle: .module), symbol: "tray", what: .capture
    )
    public static let mail = MacCreation(
        id: "mail", title: String(localized: "create.mail", bundle: .module), symbol: "envelope", what: .mail()
    )
    public static let recording = MacCreation(
        id: "recording", title: String(localized: "create.recording", bundle: .module), symbol: "mic",
        what: .recording()
    )
}
