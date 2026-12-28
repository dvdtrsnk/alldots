import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// "Move under…": the projects a project may be put under, each with the names above it, found by any of them, and
/// the top level for a project that lies under another.
struct MoveUnderPicker: View {

    // MARK: - Dependencies
    let picker: MovePicker
    let send: (CollectionAction) -> Void

    // MARK: - State
    @State private var query = ""
    @State private var current = 0

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            EditorSearchField(
                text: $query,
                prompt: heading,
                move: { current = min(max(current + $0, 0), max(picker.candidates.count - 1, 0)) },
                submit: moveToCurrent
            )
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        if picker.canClearParent, query.isEmpty {
                            EditorRow(isCurrent: false, action: {
                                send(.tree(.clearParent(projectId: picker.projectId)))
                            }, content: {
                                Image(systemName: "arrow.up.to.line").foregroundStyle(.secondary).frame(width: 19)
                                Text("collection.tree.topLevel", bundle: .module)
                            })
                            .accessibilityIdentifier(MacCollectionsIdentifiers.moveTopLevel)
                        }
                        ForEach(Array(picker.candidates.enumerated()), id: \.element.id) { index, candidate in
                            row(candidate, isCurrent: index == current)
                        }
                        if picker.candidates.isEmpty {
                            Text("picker.empty", bundle: .module)
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 12)
                                .frame(height: 30)
                        }
                    }
                    .padding(.vertical, 5)
                }
                .frame(height: min(CGFloat(max(picker.candidates.count, 1)) * 36 + 44, 300))
                .onChange(of: current) { _, index in
                    if picker.candidates.indices.contains(index) { proxy.scrollTo(picker.candidates[index].id) }
                }
            }
        }
        .onChange(of: query) { _, text in
            current = 0
            send(.tree(.searchMovePicker(text)))
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.movePicker)
        .popoverContent()
    }
}

// MARK: - Subviews
private extension MoveUnderPicker {

    var heading: String {
        String(
            format: String(localized: "collection.tree.moveUnder.title", bundle: .module),
            locale: .current,
            picker.title
        )
    }

    func row(_ candidate: MoveCandidate, isCurrent: Bool) -> some View {
        EditorRow(isCurrent: isCurrent, action: { move(candidate) }, content: {
            ItemBadge(title: candidate.title, tint: Theme.Colors.appAccent, isRound: true, size: 19)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 4) {
                    Text(verbatim: candidate.title).lineLimit(1)
                    if candidate.isShared { SharedProjectMark().fixedSize() }
                }
                if candidate.path.count > 1 {
                    Text(verbatim: ProjectPath.text(candidate.path.dropLast()))
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        })
        .help(ProjectPath.text(candidate.path))
        .accessibilityIdentifier(MacCollectionsIdentifiers.moveCandidatePrefix + candidate.id)
    }

    /// Nothing while the candidates are still those of an earlier text.
    func moveToCurrent() {
        guard picker.search == query, picker.candidates.indices.contains(current) else { return }
        move(picker.candidates[current])
    }

    func move(_ candidate: MoveCandidate) {
        send(.tree(.move(projectId: picker.projectId, parentId: candidate.id)))
    }
}
