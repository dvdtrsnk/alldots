import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The label of a field, with the dot that says it was edited by hand, and its control. A required field without a
/// value shows its label in red.
struct InboxFieldRow<Control: View>: View {

    // MARK: - Dependencies
    let field: InboxField
    @ViewBuilder let control: Control

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            InboxFieldLabel(field: field)
                .frame(width: Self.labelWidth, alignment: .leading)
                .frame(minHeight: MacMetrics.tallRowHeight)
            control
                .frame(maxWidth: .infinity, minHeight: MacMetrics.tallRowHeight, alignment: .leading)
        }
    }

    // MARK: - Constants
    private static var labelWidth: CGFloat { 112 }
}

struct InboxFieldLabel: View {

    // MARK: - Dependencies
    let field: InboxField

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: field.title)
                .font(MacTypography.body)
                .foregroundStyle(field.missing ? Theme.Colors.destructive : Theme.Colors.secondaryText)
                .lineLimit(2)
                .help(field.title)
            if field.edited { InboxEditedDot() }
        }
    }
}
