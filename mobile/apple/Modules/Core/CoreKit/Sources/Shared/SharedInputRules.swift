@preconcurrency internal import SharedSDK

// MARK: - Mail
extension MailRecipient {

    /// Whether a message can be sent to the address, by the rule the editor of a message follows.
    public var hasValidAddress: Bool { SharedSDK.MailAddressRule.shared.accepts(text: address) }
}

// MARK: - Inbox
/// The files an Inbox item can have.
public enum InboxAttachmentTypes {

    /// The media types the server keeps.
    public static var mimeTypes: [String] { SharedSDK.InboxAttachmentTypes.shared.mimeTypes }
}
