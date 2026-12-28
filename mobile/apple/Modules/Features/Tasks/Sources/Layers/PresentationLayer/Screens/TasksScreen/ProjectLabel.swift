import CoreKit
import DesignSystem
import SwiftUI

/// The project a task is in, as projects look elsewhere in the app: a dot and the name in the project's colour.
struct ProjectLabel: View {

    // MARK: - Dependencies
    let name: String
    let color: String?
    /// The root of a shared project carries the mark behind its name.
    var isShared = false
    @Environment(\.dynamicTypeSize)
    private var dynamicTypeSize

    // MARK: - Body
    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(tint).frame(width: 7, height: 7)
            // At the largest text sizes one line holds only the start of a name.
            Text(name).lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
            if isShared { SharedProjectMark() }
        }
        .font(.subheadline)
        .foregroundStyle(tint)
    }
}

// MARK: - Private
private extension ProjectLabel {

    var tint: Color { Color(hex: color) ?? Theme.Colors.secondaryText }
}
