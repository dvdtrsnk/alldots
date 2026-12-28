import DesignSystem
import MacKit
import SwiftUI

/// One property of an item as a line of its page: the icon and the name in a column of their own, then the value.
struct PropertyRow<Value: View>: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    let symbol: String
    let tint: Color
    @ViewBuilder let value: Value

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            HStack(spacing: 8) {
                AppIconTile(symbol: symbol, tint: tint, size: 18)
                Text(title, bundle: .module).foregroundStyle(.secondary).lineLimit(1)
            }
            .frame(width: Self.labelWidth, height: Self.height, alignment: .leading)
            HStack(spacing: 6) { value }
                .frame(maxWidth: .infinity, minHeight: Self.height, alignment: .leading)
        }
        .font(MacTypography.body)
        .accessibilityElement(children: .contain)
    }

    private static var labelWidth: CGFloat { 124 }
    private static var height: CGFloat { 32 }
}

/// A value that opens its editor when it is clicked; an empty one is faint.
struct PropertyButton<Label: View>: View {

    // MARK: - Dependencies
    var isEmpty = false
    /// The value is only shown: nothing opens.
    var isReadOnly = false
    let identifier: String
    let action: () -> Void
    @ViewBuilder let label: Label

    // MARK: - Body
    var body: some View {
        Group {
            if isReadOnly {
                value.accessibilityElement(children: .combine)
            } else {
                Button(action: action) { value.macRow() }.buttonStyle(.plain)
            }
        }
        .accessibilityIdentifier(identifier)
    }

    private var value: some View {
        HStack(spacing: 6) { label }
            .foregroundStyle(isEmpty ? AnyShapeStyle(.tertiary) : AnyShapeStyle(.primary))
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 7)
            .frame(minHeight: 26)
    }
}

/// The title over a part of the details, with the number of what it holds and a button that adds to it.
struct DetailSectionHeader<Trailing: View>: View {

    // MARK: - Dependencies
    let title: Text
    @ViewBuilder let trailing: Trailing

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            title
                .font(MacTypography.groupHeader)
                .foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            trailing
        }
        .frame(height: 28)
    }
}
