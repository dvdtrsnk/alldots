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

/// What VoiceOver reads for a row that names a project: the name, then "shared project" for the root of a shared one.
enum SharedProjectLabel {

    static func text(_ name: String, isShared: Bool) -> Text {
        guard isShared else { return Text(verbatim: name) }
        let format = String(localized: "project.shared.label", bundle: .module)
        return Text(verbatim: String(format: format, locale: .current, name))
    }
}

// MARK: - Preview
#Preview {
    SharedProjectLine {}
        .padding()
}
