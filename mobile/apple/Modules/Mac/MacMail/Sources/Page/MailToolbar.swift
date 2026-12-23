import DesignSystem
import MacKit
import SwiftUI

/// The buttons of the page header for the conversation the page shows or the threads selected in its list.
struct MailToolbar: View {

    // MARK: - Dependencies
    let face: MailFace
    let perform: (MailCommand) -> Void
    @Environment(\.mailComposer)
    private var composer

    // MARK: - Body
    var body: some View {
        HStack(spacing: 2) {
            button(.reply)
            button(.replyAll)
            button(.forward)
            divider
            button(face.isPutAway ? .restore : .archive)
            button(.trash).disabled(face.isTrash)
            button(.toggleFlag)
            button(.toggleRead)
            divider
            Button { composer() } label: { Image(systemName: "square.and.pencil") }
                .macHelp(Text("mail.compose", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.compose)
        }
        .buttonStyle(.macIcon)
    }

    private func button(_ command: MailCommand) -> some View {
        Button { perform(command) } label: {
            let isLit = command == .toggleFlag && face.isFlagged
            Image(systemName: command.symbol(face)).foregroundStyle(isLit ? Color.orange : Color.secondary)
        }
        .disabled(!command.isEnabled(face))
        .macHelp(Text(verbatim: command.title(face)))
        .accessibilityIdentifier(command.identifier)
    }

    private var divider: some View {
        Divider().frame(height: 14).padding(.horizontal, 4)
    }
}
