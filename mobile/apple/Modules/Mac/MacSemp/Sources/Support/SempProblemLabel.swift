import DesignSystem
import MacKit
import SwiftUI

/// A line that says what did not work.
struct SempProblemLabel: View {

    // MARK: - Dependencies
    private let text: String

    // MARK: - Init
    init(_ text: String) {
        self.text = text
    }

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(systemName: "exclamationmark.circle")
            Text(verbatim: text).fixedSize(horizontal: false, vertical: true)
        }
        .font(MacTypography.body)
        .foregroundStyle(Theme.Colors.destructive)
        .accessibilityElement(children: .combine)
    }
}
