import CoreKit
import SwiftUI

/// Opens the editor of a message for the pages of the mail.
struct MailComposer {

    /// `letter` is what a new message starts with.
    var open: @MainActor (_ start: MailComposeStart, _ letter: MailLetter) -> Void = { _, _ in }

    @MainActor
    func callAsFunction(_ start: MailComposeStart = .new, _ letter: MailLetter = MailLetter()) { open(start, letter) }
}

/// What a new message starts with: who it is for and what a link wrote for it already.
struct MailLetter: Equatable {

    var recipients: [String] = []
    var copies: [String] = []
    var subject = ""
    var body = ""
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry var mailComposer = MailComposer()
}
