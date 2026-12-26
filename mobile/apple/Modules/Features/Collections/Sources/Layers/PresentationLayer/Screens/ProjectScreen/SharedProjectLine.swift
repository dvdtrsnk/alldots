import DesignSystem
import SwiftUI

/// The first line of the page of a shared project, which opens the sheet of its sharing. The title of the page is in
/// the navigation bar, which takes no mark.
struct SharedProjectLine: View {

    // MARK: - Dependencies
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            HStack(spacing: 4) {
                SharedProjectMark()
                Text("project.shared", bundle: .module)
            }
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("project.shared", bundle: .module))
        .accessibilityIdentifier(CollectionsIdentifiers.projectSharedLine)
    }
}

// MARK: - Preview
#Preview {
    SharedProjectLine {}
        .padding()
}
