import AppKit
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
    /// Round enough for the send button in its corner.
    static let composerRadius: CGFloat = 22

    // MARK: - Colors
    /// The text of a message and of the composer. `labelColor` is a third paler in a text view that lies on glass.
    static let text = NSColor(Color.primary)
}

// MARK: - Card
extension View {

    /// The box around a request, the steps of a run or an item that changed. `tint` marks one that needs attention.
    func sempCard(tint: Color? = nil) -> some View {
        background((tint ?? .clear).opacity(0.07), in: .rect(cornerRadius: MacMetrics.Radius.medium)).macCard()
    }
}
