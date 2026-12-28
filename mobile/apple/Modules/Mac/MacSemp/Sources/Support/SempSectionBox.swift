import MacKit
import SwiftUI

/// A group of rows with its name over it.
struct SempSectionBox<Header: View, Content: View>: View {

    // MARK: - Dependencies
    var footer: Text?
    @ViewBuilder let header: Header
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            header.font(MacTypography.groupHeader).foregroundStyle(.secondary).padding(.horizontal, 2)
            VStack(alignment: .leading, spacing: 0) { content }
                .frame(maxWidth: .infinity, alignment: .leading)
                .sempCard()
            if let footer {
                footer
                    .font(MacTypography.caption)
                    .foregroundStyle(.tertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 2)
            }
        }
    }
}

/// The hairline between two rows of a box.
struct SempRowDivider: View {

    var body: some View { Divider().opacity(0.7).padding(.leading, 14) }
}
