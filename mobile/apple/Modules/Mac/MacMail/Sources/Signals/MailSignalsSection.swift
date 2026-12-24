import MacKit
import SwiftUI

/// A titled part of the page with the sentence that explains it.
struct MailSignalsSection<Content: View>: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    let footer: LocalizedStringKey?
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title, bundle: .module).font(MacTypography.sectionTitle).accessibilityAddTraits(.isHeader)
                if let footer {
                    Text(footer, bundle: .module)
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
