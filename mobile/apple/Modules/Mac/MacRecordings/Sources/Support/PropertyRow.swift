import MacKit
import SwiftUI

/// A property of a page of the area: its symbol and name, then its values, which wrap.
struct PropertyRow<Values: View>: View {

    // MARK: - Dependencies
    let symbol: String
    let title: Text
    @ViewBuilder let values: Values

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            HStack(spacing: 7) {
                Image(systemName: symbol).font(MacTypography.body).frame(width: 16).accessibilityHidden(true)
                title
            }
            .foregroundStyle(.secondary)
            .frame(width: 112, height: 26, alignment: .leading)
            WrappingRow(spacing: 2) { values }.frame(minHeight: 26)
        }
        .font(MacTypography.body)
    }
}
