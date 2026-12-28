import CoreKit
import MacKit
import SwiftUI

/// The projects a new item can be put in, narrowed by what is typed.
struct CalendarNewItemProjects: View {

    // MARK: - Dependencies
    let projects: [ProjectRef]
    /// Empty for no project.
    let chosen: String
    let choose: (String) -> Void

    // MARK: - State
    @State private var query = ""
    @FocusState private var isSearching: Bool

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            MacSearchField(
                text: $query,
                prompt: String(localized: "newItem.project.search", bundle: .module),
                onSubmit: { if !query.isEmpty, let first = found.first { choose(first.id) } }
            )
            .focused($isSearching)
            .macInitialFocus($isSearching)
            .padding(10)
            Divider()
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    row(id: "", name: String(localized: "newItem.project.none", bundle: .module))
                    ForEach(found) { project in
                        row(
                            id: project.id, name: ProjectPath.text(project.path), color: project.color,
                            isShared: project.isShared
                        )
                    }
                    if found.isEmpty {
                        Text("newItem.project.noMatch", bundle: .module).foregroundStyle(.secondary).padding(8)
                    }
                }
                .padding(5)
            }
            .frame(height: 260)
        }
    }

    private var found: [ProjectRef] {
        guard !query.trimmingCharacters(in: .whitespaces).isEmpty else { return projects }
        return projects.filter { ProjectPath.matches($0.path, search: query) }
    }

    private func row(id: String, name: String, color: String? = nil, isShared: Bool = false) -> some View {
        Button { choose(id) } label: {
            HStack(spacing: 7) {
                CalendarDot(color: color ?? "#8E8E93", size: 8).opacity(id.isEmpty ? 0.3 : 1)
                CalendarProjectName(name: name, isShared: isShared).truncationMode(.head)
                Spacer(minLength: 0)
                if chosen == id { Image(systemName: "checkmark").foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 7)
            .frame(height: 26)
            .macRow()
        }
        .buttonStyle(.plain)
        .help(name)
        .accessibilityIdentifier(
            id.isEmpty ? MacCalendarIdentifiers.newItemProjectNone
                : MacCalendarIdentifiers.newItemProjectRowPrefix + id
        )
    }
}
