import CoreKit
import MacKit
import SwiftUI

/// The editor of a message as a page, for a place that opens one instead of the window the mail opens.
struct MailComposePage: View {

    // MARK: - Dependencies
    let close: () -> Void
    @StateObject private var composition: MailComposition
    @StateObject private var session = MailComposeSession()
    @State private var title = mailText("mail.compose.title")

    // MARK: - Init
    init(start: MailComposeStart, models: any ScreenModelFactory, close: @escaping () -> Void) {
        self.close = close
        _composition = StateObject(
            wrappedValue: MailComposeWindows.shared.following(MailComposition(start: start, models: models))
        )
    }

    // MARK: - Body
    var body: some View {
        MailComposeView(composition: composition, session: session, onTitle: { title = $0 }, close: close)
            .frame(maxWidth: 860)
            .frame(maxWidth: .infinity)
            .background(MacColors.page)
            .macKeepsClearOfBars()
            .macPage(title: title)
    }
}
