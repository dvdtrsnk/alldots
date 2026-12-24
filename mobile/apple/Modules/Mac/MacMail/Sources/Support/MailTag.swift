import DesignSystem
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
            Text(verbatim: text).font(.system(size: 10.5, weight: .medium)).lineLimit(1)
        }
        .foregroundStyle(foreground)
        .padding(.horizontal, 6)
        .padding(.vertical, 1.5)
        .background(background, in: .capsule)
        .help(text)
    }

    private var foreground: AnyShapeStyle {
        switch style {
        case .neutral: AnyShapeStyle(Theme.Colors.secondaryText)
        case .person: AnyShapeStyle(Color(light: 0x0F6B76, dark: 0x6FD3DE))
        case .draft: AnyShapeStyle(.background)
        }
    }

    private var background: Color {
        switch style {
        case .neutral: Color.secondary.opacity(0.13)
        case .person: Color.teal.opacity(0.14)
        case .draft: Theme.Colors.brand.opacity(0.85)
        }
    }
}
