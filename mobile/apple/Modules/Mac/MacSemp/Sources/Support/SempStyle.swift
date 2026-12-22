import DesignSystem
import MacKit
import SwiftUI

/// The measures and surfaces the pages of Semp share.
enum SempStyle {

    // MARK: - Measures
    /// The text of a conversation.
    static let textSize: CGFloat = 14
    /// The widest a conversation and its composer get.
    static let conversationWidth: CGFloat = 740
    /// The list of chats beside a conversation.
    static let listWidth: CGFloat = 264
    /// A page narrower than this shows the conversation alone and the chats in a popover.
    static let splitWidth: CGFloat = 680
}

// MARK: - Card
extension View {

    /// The quiet box around a request, the steps of a run or an item that changed.
    func sempCard(tint: Color? = nil) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10)
        return background((tint ?? .primary).opacity(tint == nil ? 0.025 : 0.06), in: shape)
            .overlay { shape.strokeBorder((tint ?? .primary).opacity(tint == nil ? 0.09 : 0.2)) }
    }
}

/// A button with a hairline around it, beside the main one of a card.
struct SempOutlineButtonStyle: ButtonStyle {

    func makeBody(configuration: Configuration) -> some View {
        OutlinedLabel(configuration: configuration)
    }

    private struct OutlinedLabel: View {

        let configuration: ButtonStyleConfiguration
        @State private var isHovering = false
        @Environment(\.isEnabled)
        private var isEnabled

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: MacMetrics.Radius.small)
            configuration.label
                .font(MacTypography.bodyStrong)
                .padding(.horizontal, 12)
                .frame(minHeight: 28)
                .background(Color.primary.opacity(fill), in: shape)
                .overlay { shape.strokeBorder(Color.primary.opacity(0.14)) }
                .opacity(isEnabled ? 1 : 0.45)
                .contentShape(.rect)
                .onHover { isHovering = $0 }
        }

        private var fill: Double {
            if configuration.isPressed { return MacMetrics.Fill.pressed }
            guard isEnabled else { return 0 }
            return isHovering ? MacMetrics.Fill.hover : 0
        }
    }
}

// MARK: - Styles
extension ButtonStyle where Self == SempOutlineButtonStyle {

    static var sempOutline: SempOutlineButtonStyle { SempOutlineButtonStyle() }
}
