import DesignSystem
import MacKit
import SwiftUI

/// A row of a popover: a symbol, its words, what stands at the trailing edge and a check for the picked one.
struct PopoverRow<Label: View>: View {

    // MARK: - Dependencies
    var isPicked = false
    /// The row the arrows are on in a searched list.
    var isHighlighted = false
    /// A quiet value at the trailing edge.
    var value: String?
    let identifier: String
    let action: () -> Void
    @ViewBuilder let label: Label

    // MARK: - Body
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                label
                Spacer(minLength: 4)
                if let value { Text(verbatim: value).foregroundStyle(.tertiary).monospacedDigit() }
                if isPicked {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Theme.Colors.appAccent)
                        .accessibilityHidden(true)
                }
            }
            .font(MacTypography.body)
            .padding(.horizontal, 8)
            .frame(minHeight: 26)
            .macRow(isSelected: isHighlighted)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isPicked ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }
}

/// The symbol in front of a popover's row, in a column of its own.
struct PopoverSymbol: View {

    // MARK: - Dependencies
    let name: String
    var tint = Color.secondary

    // MARK: - Body
    var body: some View {
        Image(systemName: name)
            .font(.system(size: 12))
            .foregroundStyle(tint)
            .frame(width: 18)
            .accessibilityHidden(true)
    }
}

/// The hairline between the parts of a popover.
struct PopoverDivider: View {

    // MARK: - Body
    var body: some View {
        Divider().padding(.vertical, 5).padding(.horizontal, 8)
    }
}

/// A small explanation under the rows of a popover or under a property.
struct HintText: View {

    // MARK: - Dependencies
    let text: Text

    // MARK: - Body
    var body: some View {
        text
            .font(MacTypography.caption)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
