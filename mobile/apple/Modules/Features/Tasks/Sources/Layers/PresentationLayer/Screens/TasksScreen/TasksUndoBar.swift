import DesignSystem
import SwiftUI

/// The task deleted last, offered back for a moment, in a glass capsule over the bottom of the list.
struct TasksUndoBar: View {

    // MARK: - Dependencies
    let title: String
    let undo: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.medium) {
            Text(deletedText)
                .lineLimit(1)
                .accessibilityIdentifier(TasksIdentifiers.deletedBanner)
            Button(action: undo) {
                Text("tasks.undo", bundle: .module).bold()
            }
            .accessibilityIdentifier(TasksIdentifiers.undoButton)
        }
        .padding(.horizontal, Theme.Spacing.large)
        .padding(.vertical, Theme.Spacing.medium)
        .glassEffect(.regular.interactive(), in: .capsule)
        .padding(.bottom, Theme.Spacing.small)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

// MARK: - State
private extension TasksUndoBar {

    var deletedText: String {
        String(format: String(localized: "tasks.deleted", bundle: .module), locale: .current, title)
    }
}

// MARK: - Preview
#Preview {
    TasksUndoBar(title: "Koupit mléko") {}
}
