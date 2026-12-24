import MacKit
import SwiftUI

/// A button with a hairline around it, for the few actions that stand on the page itself.
struct MailOutlineButtonStyle: ButtonStyle {

    @Environment(\.isEnabled)
    private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(MacTypography.body)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .macRow(isSelected: configuration.isPressed)
            .overlay { RoundedRectangle(cornerRadius: MacMetrics.Radius.small).strokeBorder(.separator) }
            .opacity(isEnabled ? 1 : 0.45)
    }
}

// MARK: - Style
extension ButtonStyle where Self == MailOutlineButtonStyle {

    static var mailOutline: MailOutlineButtonStyle { MailOutlineButtonStyle() }
}
