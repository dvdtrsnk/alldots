import MacKit
import SwiftUI

// MARK: - Style
/// A button with a hairline around it.
struct InboxOutlineButtonStyle: ButtonStyle {

    @Environment(\.isEnabled)
    private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(MacTypography.body)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .macRow(isSelected: configuration.isPressed)
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.small).strokeBorder(Color.primary.opacity(0.16))
            }
            .opacity(isEnabled ? 1 : 0.45)
    }
}

// MARK: - Outline
extension ButtonStyle where Self == InboxOutlineButtonStyle {

    static var inboxOutline: InboxOutlineButtonStyle { InboxOutlineButtonStyle() }
}
