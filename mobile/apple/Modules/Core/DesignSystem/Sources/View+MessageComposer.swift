import SwiftUI

/// What the system message composer opens with: the number to send to, when one is known, and the text.
public struct MessageDraft: Equatable, Identifiable, Sendable {

    public let recipient: String?
    public let body: String

    public var id: String { (recipient ?? "") + "\n" + body }

    /// Whether this device can send text messages: an iPhone (or an iPad) with Messages; never a Mac, which has
    /// no message composer, nor the simulator, which cannot send. Offer `messageComposer(draft:)` only when this
    /// is `true`.
    public static var canSend: Bool {
        #if os(iOS)
            MessageComposer.canSendText
        #else
            false
        #endif
    }

    public init(recipient: String?, body: String) {
        self.recipient = recipient
        self.body = body
    }
}

// MARK: - Message composer
extension View {

    /// Shows the system message composer for `draft` while it is set on iOS and clears it when the person sends or
    /// cancels the message. A Mac has no message composer, so there it shows nothing.
    public func messageComposer(draft: Binding<MessageDraft?>) -> some View {
        #if os(iOS)
            sheet(item: draft) { draftValue in
                MessageComposer(
                    recipients: draftValue.recipient.map { [$0] } ?? [],
                    body: draftValue.body,
                    onFinish: { draft.wrappedValue = nil }
                )
                .ignoresSafeArea()
            }
        #else
            self
        #endif
    }
}
