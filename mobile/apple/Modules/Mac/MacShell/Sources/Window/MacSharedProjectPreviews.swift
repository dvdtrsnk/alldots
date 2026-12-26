import CoreKit
import MacKit
import SwiftUI

// MARK: - Previews
#Preview("Shared, read-only and pinned shared projects") {
    SharedProjectsPreview()
}

#Preview("A question before a move") {
    SharedProjectsPreview(asksMove: true)
}

#Preview("One project is lost") {
    SharedProjectsPreview(lost: ["Cottage"])
}

#Preview("Several projects are lost") {
    SharedProjectsPreview(lost: ["Cottage", "Garden"])
}

/// A window of someone who shares projects, over scripted screens. The sidebar is at its smallest width and the name
/// of each shared project is longer than its row.
private struct SharedProjectsPreview: View {

    private let shell: MacShellModel
    private let window: MacWindowModel

    init(asksMove: Bool = false, lost: [String] = []) {
        let models = ScriptedScreenModelFactory()
        let club = "Volunteer club by the river"
        let tree = [
            Self.row("cottage", "Cottage in the mountains above the lake", spaceId: "s", isShared: true),
            Self.row("garden", "Garden", depth: 1, spaceId: "s"),
            Self.row("holiday", "Holiday plans for the whole family", spaceId: "t", isShared: true, readOnly: true),
            Self.row("club", club, spaceId: "u", isShared: true),
            Self.row("home", "Home")
        ]
        let move = ItemMoveView(offer: ItemMoveOffer(
            itemId: "home", title: "Home", projectId: "cottage", projectTitle: "Cottage", audience: .othersSee,
            contents: nil
        ))
        let projects = ScriptedCollectionScreenModel(state: CollectionState(
            phase: .content,
            sections: [CollectionSection(
                kind: .option, key: "home", label: "Home", color: nil, rows: tree.map(\.row), tree: tree
            )],
            move: asksMove ? move : ItemMoveView()
        ))
        models.collection = { _ in projects }
        models.overview = {
            ScriptedOverviewScreenModel(state: .content(OverviewContent(habitCount: 0, projects: [
                OverviewProject(id: "club", name: club, color: nil, status: nil, spaceId: "u", isShared: true)
            ])))
        }
        let defaults = UserDefaults(suiteName: "MacSharedProjectsPreview") ?? .standard
        shell = MacShellModel(
            pages: MacPageFactory(models: models, areas: []),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {}
        )
        shell.preferences.sidebarWidth = MacShellPreferences.sidebarWidths.lowerBound
        window = MacWindowModel(shell: shell, destination: .start)
        shell.preferences.expand("cottage")
        if asksMove { shell.asksMove(in: window) }
        if !lost.isEmpty { window.lostNotice = MacLostNotice(names: lost) }
    }

    var body: some View {
        MacShellView(window: window, shell: shell).frame(width: 1000, height: 640)
    }

    private static func row(
        _ id: String, _ title: String, depth: Int = 0, spaceId: String? = nil, isShared: Bool = false,
        readOnly: Bool = false
    ) -> ProjectTreeRow {
        ProjectTreeRow(
            row: CollectionRow(
                id: id, title: title, group: nil, date: nil, subtitle: [], fileType: nil, spaceId: spaceId,
                isShared: isShared, readOnly: readOnly
            ),
            depth: depth, childCount: 0, expanded: true, dimmed: false, hasParent: depth > 0
        )
    }
}
