import DesignSystem
import SwiftUI

/// What a property button of a task's card shows: its symbol alone while the property is empty, and the symbol with
/// the value in the property's colour once it is set.
struct TaskPropertyLabel: View {

    // MARK: - Dependencies
    let symbol: String
    let title: String?
    let tint: Color?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: symbol)
            if let title { Text(title).lineLimit(1) }
        }
        .foregroundStyle(tint ?? Color.primary)
        .frame(minWidth: 24, minHeight: 24)
    }
}

// MARK: - Style
extension View {

    /// A property button of a task's card: a glass circle, or a glass capsule once it shows a value.
    func propertyButton(isChip: Bool) -> some View {
        buttonStyle(.glass)
            .buttonBorderShape(isChip ? .capsule : .circle)
            .controlSize(.regular)
            .fixedSize()
    }
}
