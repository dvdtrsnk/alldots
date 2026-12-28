import DesignSystem
import MacKit
import SwiftUI

/// A small label capsule: the account, the sender's relationship and project, or Semp's draft.
struct MailTag: View {

    // MARK: - Style
    enum Style {

        case neutral
        case person
        case draft
    }

    // MARK: - Dependencies
    let text: String
    var symbol: String?
    var style = Style.neutral

    // MARK: - Body
    var body: some View {
        HStack(spacing: 3) {
            if let symbol { Image(systemName: symbol).font(.system(size: 8, weight: .semibold)) }
            Text(verbatim: text)
        }
        .foregroundStyle(foreground)
        .macChip(tint: tint)
        .help(text)
    }

    private var foreground: AnyShapeStyle {
        switch style {
        case .neutral: AnyShapeStyle(Theme.Colors.secondaryText)
        case .person: AnyShapeStyle(Color(light: 0x0F6B76, dark: 0x6FD3DE))
        case .draft: AnyShapeStyle(Theme.Colors.appAccent)
        }
    }

    private var tint: Color? {
        switch style {
        case .neutral: nil
        case .person: .teal
        case .draft: Theme.Colors.appAccent
        }
    }
}
