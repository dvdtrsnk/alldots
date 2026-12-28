import DesignSystem
import SwiftUI

/// The name of a project with the mark of a shared one behind it; a long name is cut before the mark.
struct CalendarProjectName: View {

    // MARK: - Dependencies
    let name: String
    let isShared: Bool

    // MARK: - Body
    var body: some View {
        HStack(spacing: 4) {
            Text(verbatim: name).lineLimit(1)
            if isShared { SharedProjectMark() }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: Self.spoken(name, isShared: isShared)))
    }

    /// What VoiceOver reads for the name.
    static func spoken(_ name: String, isShared: Bool) -> String {
        isShared ? name + ", " + String(localized: "project.shared", bundle: .module) : name
    }
}
