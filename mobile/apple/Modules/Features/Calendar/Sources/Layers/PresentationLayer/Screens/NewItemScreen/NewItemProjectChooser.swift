import CoreKit
import DesignSystem
import SwiftUI

/// Chooses the project of a new item: no project first, then the projects by their path, each with its colour and, for
/// a shared one, the mark. Choosing closes it.
struct NewItemProjectChooser: View {

    // MARK: - Dependencies
    let projects: [ProjectRef]
    let chosenId: String
    let onChoose: (String) -> Void
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - State
    @State private var search = ""

    // MARK: - Body
    var body: some View {
        NavigationStack {
            List {
                Section {
                    row(id: "", identifier: CalendarSheetIdentifiers.newItemProjectNone, isShared: false) {
                        Text("newItem.project.none", tableName: "Sheets", bundle: .module)
                    }
                    ForEach(Self.matching(projects, search: search)) { project in
                        row(
                            id: project.id,
                            identifier: CalendarSheetIdentifiers.newItemProjectRowPrefix + project.id,
                            isShared: project.isShared,
                            color: project.color
                        ) {
                            Text(ProjectPath.text(project.path))
                        }
                    }
                }
                if !search.isEmpty && Self.matching(projects, search: search).isEmpty {
                    Section {
                        Text("newItem.project.noMatch", tableName: "Sheets", bundle: .module)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .groupedListStyle()
            .searchable(
                text: $search, prompt: Text("newItem.project.search", tableName: "Sheets", bundle: .module)
            )
            .navigationTitle(Text("newItem.project", tableName: "Sheets", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button { dismiss() } label: { Text("calendars.done", tableName: "Sheets", bundle: .module) }
                }
            }
        }
    }
}

// MARK: - Choices
extension NewItemProjectChooser {

    /// The projects whose path the search finds.
    static func matching(_ projects: [ProjectRef], search: String) -> [ProjectRef] {
        projects.filter { search.isEmpty || ProjectPath.matches($0.path, search: search) }
    }
}

// MARK: - Subviews
private extension NewItemProjectChooser {

    func row<Title: View>(
        id: String, identifier: String, isShared: Bool, color: String? = nil, @ViewBuilder title: () -> Title
    ) -> some View {
        Button {
            onChoose(id)
            dismiss()
        } label: {
            HStack(spacing: 12) {
                if !id.isEmpty {
                    Circle()
                        .fill(color.flatMap { Color(hex: $0) } ?? Theme.Colors.secondaryText)
                        .frame(width: 12, height: 12)
                        .accessibilityHidden(true)
                }
                title().foregroundStyle(Color.primary)
                if isShared { SharedProjectMark() }
                Spacer(minLength: Theme.Spacing.small)
                if chosenId == id {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.Colors.accent)
                }
            }
            .contentShape(Rectangle())
        }
        .listRowButton()
        .accessibilityAddTraits(chosenId == id ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }
}
