import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The quick create panel of a project, on its own or under another one: a name, and the project opens.
struct NewProjectPanel: View {

    // MARK: - Dependencies
    private let parentId: String?
    /// The tenant of the parent.
    private let spaceId: String?
    @StateObject private var store: CollectionStore
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var name = ""
    /// Return came before the projects were read; the project is created once they are.
    @State private var isAsked = false
    @FocusState private var isFocused: Bool

    // MARK: - Init
    init(parentId: String?, spaceId: String? = nil, models: any ContentScreenModelFactory) {
        self.parentId = parentId
        self.spaceId = spaceId
        _store = StateObject(wrappedValue: CollectionStore(models.makeCollection(target: Self.target(under: parentId))))
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                MacPageIconView(MacDestination.allProjects.kindIcon, size: 26)
                VStack(alignment: .leading, spacing: 1) {
                    Text(parentId == nil ? "project.new" : "project.newSubproject", bundle: .module)
                        .font(MacTypography.sectionTitle)
                    if let parent {
                        Text(verbatim: parent).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
            TextField(text: $name) { Text("item.title.placeholder", bundle: .module) }
                .textFieldStyle(.roundedBorder)
                .controlSize(.large)
                .focused($isFocused)
                .macInitialFocus($isFocused)
                .onSubmit(save)
                .accessibilityIdentifier(MacCollectionsIdentifiers.newProjectField)
            if let failure = store.state.writeFailure {
                Text(verbatim: failure.kind.macMessage)
                    .font(MacTypography.caption)
                    .foregroundStyle(Theme.Colors.destructive)
            } else if store.state.phase == .error {
                Text(verbatim: store.state.failure.macMessage)
                    .font(MacTypography.caption)
                    .foregroundStyle(Theme.Colors.destructive)
            }
            HStack(spacing: 8) {
                Spacer()
                Button { navigator.endCreate() } label: { Text("delete.cancel", bundle: .module) }
                    .macButton(.quiet)
                    .keyboardShortcut(.cancelAction)
                Button(action: save) { Text("collection.create", bundle: .module) }
                    .macButton(.primary)
                    .disabled(!canCreate)
                    .accessibilityIdentifier(MacCollectionsIdentifiers.newProjectSave)
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity)
        .onChange(of: store.state.canCreate) { if isAsked { save() } }
        .observing(store) { effect in
            switch effect {
            case .openItem(let id, _, let made):
                navigator.endCreate()
                navigator.open(.project(id: id, spaceId: made ?? spaceId))
            case .close: navigator.endCreate()
            // The panel keeps the name, with the reason under it.
            case .createRefused: break
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.newProjectPanel)
    }
}

// MARK: - Creating
extension NewProjectPanel {

    /// A project made in the collection of a project's subprojects hangs under it.
    static func target(under parentId: String?) -> CollectionTarget {
        parentId.map { .ofItem(databaseKey: DatabaseKey.projects, relationKey: "parent", itemId: $0) }
            ?? .whole(databaseKey: DatabaseKey.projects, databaseId: nil)
    }

    private var parent: String? { parentId.flatMap { CollectionTitleHints.itemTitle(id: $0) } }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var canCreate: Bool { !trimmed.isEmpty && store.state.canCreate && !store.state.creating }

    private func save() {
        isAsked = !trimmed.isEmpty && !store.state.canCreate
        if canCreate { store.write(.write(.create(title: trimmed))) }
    }
}
