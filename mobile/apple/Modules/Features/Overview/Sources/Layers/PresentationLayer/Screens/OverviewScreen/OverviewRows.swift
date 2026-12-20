import CoreKit
import Foundation
import SwiftUI

/// The rows of each card of the overview, from the loaded content. Only the Inbox and the mail count anything: what
/// waits for the person; the Journal has its own tab.
enum OverviewRows {

    // MARK: - Sections
    /// The cards of the overview in the order they are shown: each with the key of its title and its rows, none for a
    /// card without a row. The overview of a space has the Tasks and Recordings rows, the projects and the
    /// collections, and the personal one lists the shared spaces below its collections.
    static func sections(_ content: OverviewContent) -> [OverviewSection] {
        [
            OverviewSection(titleKey: "overview.section.main", rows: main(content)),
            OverviewSection(titleKey: "overview.section.projects", rows: projects(content)),
            OverviewSection(titleKey: "overview.section.collections", rows: collections(content)),
            OverviewSection(titleKey: "overview.section.spaces", rows: spaces(content))
        ].filter { !$0.rows.isEmpty }
    }

    // MARK: - Main
    static func main(_ content: OverviewContent) -> [OverviewRow] {
        content.inSpace ? [tasks, recordingsRow] : communication(content) + planning(content)
    }

    private static func communication(_ content: OverviewContent) -> [OverviewRow] {
        [
            OverviewRow(
                id: "inbox",
                symbol: "tray",
                tile: .tile("#FF3B30"),
                title: Text("overview.row.inbox", bundle: .module),
                trailing: content.inboxPending > 0 ? .badge(content.inboxPending) : .none,
                target: .inbox,
                identifier: OverviewIdentifiers.rowPrefix + "inbox"
            ),
            OverviewRow(
                id: "mail",
                symbol: "envelope",
                tile: .tile("#1C6ED6"),
                title: Text("overview.row.mail", bundle: .module),
                trailing: content.mailUnread > 0 ? .count(content.mailUnread) : .none,
                target: .mail,
                identifier: OverviewIdentifiers.rowPrefix + "mail"
            )
        ] + recordings(content)
    }

    /// The Recordings row of the person's own overview, which belongs to the Transcripts app module.
    private static func recordings(_ content: OverviewContent) -> [OverviewRow] {
        content.transcriptsEnabled ? [recordingsRow] : []
    }

    /// The Recordings row. A space's overview always has it: its Transcripts app module is on from the space's
    /// provisioning and nothing switches it.
    private static var recordingsRow: OverviewRow {
        OverviewRow(
            id: "recordings",
            symbol: "mic",
            tile: .tile("#1C1C1E"),
            title: Text("overview.row.recordings", bundle: .module),
            target: .recordings,
            identifier: OverviewIdentifiers.rowPrefix + "recordings"
        )
    }

    private static func planning(_ content: OverviewContent) -> [OverviewRow] {
        [tasks] + habits(content) + finance(content) + appBlocking(content)
    }

    private static var tasks: OverviewRow {
        OverviewRow(
            id: "tasks",
            symbol: "checkmark.circle",
            tile: .tile("#007AFF"),
            title: Text("overview.row.tasks", bundle: .module),
            target: .tasks,
            identifier: OverviewIdentifiers.rowPrefix + "tasks"
        )
    }

    /// The Habits row, which belongs to the Habits app module and is shown once the person tracks a habit, running or
    /// ended. It tells how today stands.
    private static func habits(_ content: OverviewContent) -> [OverviewRow] {
        guard content.habitsEnabled, content.habitCount > 0 else { return [] }
        return [
            OverviewRow(
                id: "habits",
                symbol: "flame",
                tile: .tile("#FF5E3A"),
                title: Text("overview.row.habits", bundle: .module),
                trailing: content.habitsScheduledToday > 0
                    ? .progress(done: content.habitsDoneToday, total: content.habitsScheduledToday)
                    : .none,
                target: .habits,
                identifier: OverviewIdentifiers.rowPrefix + "habits"
            )
        ]
    }

    /// The Finance row, which belongs to the Finance app module.
    private static func finance(_ content: OverviewContent) -> [OverviewRow] {
        guard content.financeEnabled else { return [] }
        return [
            OverviewRow(
                id: "finance",
                symbol: "creditcard",
                tile: .tile("#34C759"),
                title: Text("overview.row.finance", bundle: .module),
                target: .finance,
                identifier: OverviewIdentifiers.rowPrefix + "finance"
            )
        ]
    }

    /// The App blocking row, which belongs to the App blocking app module and opens its settings.
    private static func appBlocking(_ content: OverviewContent) -> [OverviewRow] {
        guard content.appBlockingEnabled else { return [] }
        return [
            OverviewRow(
                id: "appBlocking",
                symbol: "hand.raised.fill",
                tile: .tile("#AF52DE"),
                title: Text("overview.row.appBlocking", bundle: .module),
                target: .appBlocking,
                identifier: OverviewIdentifiers.rowPrefix + "appBlocking"
            )
        ]
    }

    // MARK: - Projects
    /// "All" first, always, then the pinned projects.
    static func projects(_ content: OverviewContent) -> [OverviewRow] {
        [allProjects] + pinnedProjects(content)
    }

    private static var allProjects: OverviewRow {
        OverviewRow(
            id: "allProjects",
            symbol: "square.stack",
            tile: .tile("#AF52DE"),
            title: Text("overview.row.allProjects", bundle: .module),
            target: .allProjects,
            identifier: OverviewIdentifiers.rowPrefix + "allProjects"
        )
    }

    private static func pinnedProjects(_ content: OverviewContent) -> [OverviewRow] {
        content.projects.map { project in
            OverviewRow(
                id: project.id,
                symbol: OverviewSymbols.projectFallback,
                tile: .tile(project.color, fallback: .purple),
                title: Text(verbatim: project.name),
                subtitle: status(project.status).map { Text(verbatim: $0) },
                target: .project(id: project.id),
                identifier: OverviewIdentifiers.projectPrefix + project.id
            )
        }
    }

    // MARK: - Collections
    static func collections(_ content: OverviewContent) -> [OverviewRow] {
        content.collections.map { collection in
            OverviewRow(
                id: collection.databaseId,
                symbol: OverviewSymbols.collection(icon: collection.icon, ownerModuleId: collection.ownerModuleId),
                tile: .tile(collection.color),
                title: Text(verbatim: collection.name),
                target: .collection(ownerModuleId: collection.ownerModuleId, databaseId: collection.databaseId),
                identifier: OverviewIdentifiers.collectionPrefix + collection.ownerModuleId
            )
        }
    }

    // MARK: - Spaces
    /// A row for each shared space, which opens the overview of that space. A space has none of its own.
    static func spaces(_ content: OverviewContent) -> [OverviewRow] {
        guard !content.inSpace else { return [] }
        return content.spaces.map { space in
            OverviewRow(
                id: space.id,
                symbol: "person.2",
                tile: .tile("#5856D6"),
                title: Text(verbatim: space.name),
                target: .space(id: space.id),
                identifier: OverviewIdentifiers.spacePrefix + space.id
            )
        }
    }

    // MARK: - Words
    /// The words of a project's status, or nil for a status the app does not know.
    static func status(_ key: String?) -> String? {
        switch key {
        case "inProgress": String(localized: "overview.project.status.inProgress", bundle: .module)
        case "longTerm": String(localized: "overview.project.status.longTerm", bundle: .module)
        case "done": String(localized: "overview.project.status.done", bundle: .module)
        case "archived": String(localized: "overview.project.status.archived", bundle: .module)
        default: nil
        }
    }
}

// MARK: - Tile color
extension Color {

    /// The color of a row's tile: the stored `#RRGGBB` value, or `fallback` when there is none.
    static func tile(_ hex: String?, fallback: Color = .gray) -> Color {
        Color(hex: hex) ?? fallback
    }
}

/// A card of the overview: the key of its title in the module's catalog and its rows.
struct OverviewSection: Identifiable {

    let titleKey: String
    let rows: [OverviewRow]

    var id: String { titleKey }
}
