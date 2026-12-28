import CoreKit
import DesignSystem
import SwiftUI

/// The line of a nested project that names the project above it and opens it.
struct ProjectParentButton: View {

    // MARK: - Dependencies
    let parent: ProjectLine
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            Label {
                HStack(spacing: 4) {
                    Text(parent.title)
                    if parent.isShared { SharedProjectMark() }
                }
            } icon: {
                Image(systemName: "arrow.turn.up.left")
            }
                .font(.subheadline)
                .foregroundStyle(Theme.Colors.accent)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(SharedProjectLabel.text(label, isShared: parent.isShared))
        .accessibilityIdentifier(CollectionsIdentifiers.projectParent)
    }
}

// MARK: - Subviews
private extension ProjectParentButton {

    var label: String {
        String(format: String(localized: "project.parent.label", bundle: .module), locale: .current, parent.title)
    }
}

// MARK: - Preview
#Preview {
    ProjectParentButton(parent: ProjectLine(id: "a", title: "Renovation", color: nil, closed: false), open: {})
        .padding()
}
