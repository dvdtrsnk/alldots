import CoreKit
import DesignSystem
import SwiftUI

/// "Move under...": the projects a project may be put under, each with the names above it ("Parent > Child"), searched
/// by both names, and the top level for a project that lies under another (`MovePicker.canClearParent`). The way to
/// move a project without dragging it.
struct MoveUnderSheet: View {

    // MARK: - Dependencies
    let picker: MovePicker
    let send: (CollectionAction) -> Void

    // MARK: - State
    @State private var query = ""

    // MARK: - Body
    var body: some View {
        NavigationStack {
            list
                .navigationTitle(heading)
                .inlineNavigationTitle()
                .searchable(text: $query, prompt: Text("picker.search", bundle: .module))
                .onChange(of: query) { _, text in send(.tree(.searchMovePicker(text))) }
                .toolbar {
                    PlainToolbarItem(placement: .cancellationAction) {
                        Button { send(.tree(.closeMovePicker)) } label: { Text("picker.cancel", bundle: .module) }
                            .accessibilityIdentifier(CollectionsIdentifiers.movePickerCancel)
                    }
                }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(CollectionsIdentifiers.movePickerSheet)
    }
}

// MARK: - Subviews
private extension MoveUnderSheet {

    var heading: String {
        String(
            format: String(localized: "collection.tree.moveUnder.title", bundle: .module),
            locale: .current,
            picker.title
        )
    }

    var list: some View {
        List {
            if picker.canClearParent {
                Button { send(.tree(.clearParent(projectId: picker.projectId))) } label: {
                    Label { Text("collection.tree.topLevel", bundle: .module) } icon: {
                        Image(systemName: "arrow.up.to.line")
                    }
                    .contentShape(Rectangle())
                }
                .listRowButton()
                .foregroundStyle(.primary)
                .accessibilityIdentifier(CollectionsIdentifiers.movePickerTopLevel)
            }
            if picker.candidates.isEmpty {
                Text("picker.empty", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            }
            ForEach(picker.candidates) { candidate in
                Button { send(.tree(.move(projectId: picker.projectId, parentId: candidate.id))) } label: {
                    HStack(spacing: Theme.Spacing.medium) {
                        CollectionBadge(title: candidate.title, tint: Theme.Colors.accent, isRound: true, size: 30)
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text(ProjectPath.text(candidate.path)).lineLimit(2)
                            if candidate.isShared { SharedProjectMark() }
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .listRowButton()
                .foregroundStyle(.primary)
                .accessibilityLabel(SharedProjectLabel.text(
                    candidate.path.joined(separator: ", "),
                    isShared: candidate.isShared
                ))
                .accessibilityIdentifier(CollectionsIdentifiers.movePickerCandidatePrefix + candidate.id)
            }
        }
    }
}

// MARK: - Preview
#Preview {
    MoveUnderSheet(
        picker: MovePicker(
            projectId: "c",
            title: "Grandchild project",
            canClearParent: true,
            search: "",
            candidates: [
                MoveCandidate(id: "a", title: "Parent project", path: ["Parent project"]),
                MoveCandidate(id: "b", title: "Child project", path: ["Parent project", "Child project"])
            ]
        ),
        send: { _ in }
    )
}
