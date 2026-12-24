import MacKit
import SwiftUI

/// The name of a field in front of it, in one column for all of them.
struct MailComposeLabel<Content: View>: View {

    // MARK: - Dependencies
    private let title: LocalizedStringKey
    private let content: Content

    // MARK: - Init
    init(_ title: LocalizedStringKey, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title, bundle: .module)
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .frame(width: 62, alignment: .leading)
            content
        }
        .frame(minHeight: 34)
    }
}
