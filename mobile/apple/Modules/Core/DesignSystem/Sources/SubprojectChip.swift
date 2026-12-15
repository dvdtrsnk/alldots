import SwiftUI

/// The name of the subproject an item of a project's list comes from, in the subproject's color. A row that shows it
/// gives it its own accessibility label and identifier.
public struct SubprojectChip: View {

    // MARK: - Dependencies
    private let name: String
    private let tint: Color

    // MARK: - Init
    public init(name: String, tint: Color) {
        self.name = name
        self.tint = tint
    }

    // MARK: - Body
    public var body: some View {
        Text(name)
            .font(.caption)
            .foregroundStyle(tint)
            .padding(.horizontal, Theme.Spacing.small)
            .padding(.vertical, 2)
            .background(tint.opacity(Theme.Opacity.selectedFill), in: Capsule())
            .lineLimit(1)
    }
}

// MARK: - Preview
#Preview {
    SubprojectChip(name: "Child project", tint: .purple)
        .padding()
}
