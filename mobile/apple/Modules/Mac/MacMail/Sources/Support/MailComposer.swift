import CoreKit
import SwiftUI

/// Opens the editor of a message for the pages of the mail.
struct MailComposer {

    /// `address` is who a new message is for.
    var open: @MainActor (_ start: MailComposeStart, _ address: String?) -> Void = { _, _ in }

    @MainActor
    func callAsFunction(_ start: MailComposeStart = .new, to address: String? = nil) { open(start, address) }
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry var mailComposer = MailComposer()
}
