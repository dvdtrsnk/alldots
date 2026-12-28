import DesignSystem
import SwiftUI

/// The name of a project with the mark of a shared one behind it; a long name is cut before the mark.
struct ProjectName: View {

    // MARK: - Dependencies
    let name: String
    let isShared: Bool
    /// The widest the name may be, where the row gives it no limit of its own.
    var cap: CGFloat?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 4) {
            if let cap {
                Text(verbatim: name).lineLimit(1).widthCapped(cap)
            } else {
                Text(verbatim: name).lineLimit(1)
            }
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
