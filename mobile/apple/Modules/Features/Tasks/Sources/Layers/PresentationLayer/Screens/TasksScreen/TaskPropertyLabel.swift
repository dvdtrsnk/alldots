import DesignSystem
import SwiftUI

/// What a property button of a task's card shows: its symbol alone while the property is empty, and the symbol with
/// the value in the property's colour once it is set.
struct TaskPropertyLabel: View {

    // MARK: - Dependencies
    let symbol: String
    let title: String?
    let tint: Color?
    /// The value is a shared project, which carries the mark behind its name.
    var isShared = false

    // MARK: - Body
    private static let maxWidth: CGFloat = 180

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: symbol)
            if let title { Text(title).lineLimit(1).truncationMode(.tail) }
            if isShared { SharedProjectMark() }
        }
        .foregroundStyle(tint ?? Color.primary)
        .frame(minWidth: 24, maxWidth: Self.maxWidth, minHeight: 24)
    }
}

// MARK: - Style
extension View {

    /// A property button of a task's card: a soft grey circle, or a capsule once it shows a value.
    func propertyButton(isChip: Bool) -> some View {
        buttonStyle(PropertyButtonStyle(isChip: isChip))
            .fixedSize()
    }
}

private struct PropertyButtonStyle: ButtonStyle {

    let isChip: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, isChip ? 12 : 7)
            .frame(minWidth: 38, minHeight: 38)
            .background(.quaternary, in: Capsule())
            .opacity(configuration.isPressed ? Theme.Opacity.pressed : 1)
            .contentShape(Capsule())
    }
}
