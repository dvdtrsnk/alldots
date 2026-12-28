import CoreKit
import SwiftUI

/// One conversation of a project's mail, as a row of the mail list without a read state: below the text the
/// subproject it comes from and who added it.
struct ProjectMailRow: View {

    // MARK: - Dependencies
    let thread: ProjectMailThreadItem
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        MailThreadRow(
            thread: MailThreadItem(
                threadId: thread.threadId,
                subject: thread.subject,
                lastMessageAt: thread.lastMessageAt,
                senderName: thread.senderName,
                senderAddress: thread.senderAddress,
                messageCount: thread.messageCount,
                preview: thread.preview,
                hasAttachment: thread.hasAttachment,
                projectName: thread.subprojectName,
                fromSubproject: thread.subprojectName != nil
            ),
            showsReadState: false,
            footnote: thread.addedByName.map { ProjectMailText.addedBy([$0]) },
            open: open
        )
    }
}
