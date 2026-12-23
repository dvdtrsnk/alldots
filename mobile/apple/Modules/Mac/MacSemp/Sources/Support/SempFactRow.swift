import MacKit
import SwiftUI

/// A name and a value on one line.
struct SempFactRow: View {

    // MARK: - Dependencies
    let label: LocalizedStringKey
    let value: String

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            Text(label, bundle: .module).foregroundStyle(.secondary)
            Spacer(minLength: 0)
            Text(verbatim: value).multilineTextAlignment(.trailing).textSelection(.enabled)
        }
        .font(MacTypography.body)
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .accessibilityElement(children: .combine)
    }
}
