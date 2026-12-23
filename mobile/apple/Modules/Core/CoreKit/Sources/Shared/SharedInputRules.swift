@preconcurrency internal import SharedSDK

// MARK: - Mail addresses
extension MailRecipient {

    /// Whether a message can be sent to the address, by the rule the editor of a message follows.
    public var hasValidAddress: Bool { SharedSDK.MailAddressRule.shared.accepts(text: address) }
}

// MARK: - Mail files
extension MailComposeFile {

    /// How many bytes the files of one message can have together, by the limit of the server.
    public static var maximumTotalByteSize: Int { Int(SharedSDK.MailAttachmentLimit.shared.totalBytes) }
}
