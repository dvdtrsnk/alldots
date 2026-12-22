import CoreKit

/// What the person has written so far, to tell whether leaving would lose something.
struct MailWriting: Equatable {

    var subject = ""
    var body = ""
    var recipients: [[MailRecipient]] = [[], [], []]
    var senderId: String?
    var files: [String] = []

    // MARK: - Init
    init() {}

    init(state: MailComposeState, subject: String, body: String) {
        self.subject = subject
        self.body = body
        recipients = [state.toRecipients, state.ccRecipients, state.bccRecipients]
        senderId = state.senderId
        files = state.attachments.map(\.id)
    }

    /// Nothing written at all; the account a message would go from is no writing.
    var isBlank: Bool {
        subject.isEmpty && body.allSatisfy(\.isWhitespace) && files.isEmpty && recipients.allSatisfy(\.isEmpty)
    }
}
