import CoreKit
import MacKit
import SwiftUI

/// The editor of a message as a page or as the content of the quick create panel, where the mail did not open a window
/// for it.
struct MailComposePage: View {

    // MARK: - Dependencies
    let start: MailComposeStart
    let models: any ScreenModelFactory
    let close: () -> Void
    @StateObject private var session = MailComposeSession()
    @State private var title = mailText("mail.compose.title")

    // MARK: - Body
    var body: some View {
        MailComposeView(start: start, models: models, session: session, onTitle: { title = $0 }, close: close)
            .frame(maxWidth: 860)
            .frame(maxWidth: .infinity)
            .background(Color.mailPaper)
            .macPage(title: title)
    }
}
