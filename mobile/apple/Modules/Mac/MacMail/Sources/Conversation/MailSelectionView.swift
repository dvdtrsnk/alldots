import MacKit
import SwiftUI

/// What stands in for the conversation while several threads are selected: how many, and what can be done with them.
struct MailSelectionView: View {

    // MARK: - Dependencies
    let count: Int
    let face: MailFace
    let perform: (MailCommand) -> Void

    // MARK: - Body
    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "square.stack")
                .font(.system(size: 30, weight: .light))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
            Text(verbatim: mailText("mail.selected", count)).font(MacTypography.sectionTitle)
            MailFlow(spacing: 8, lineSpacing: 8) {
                ForEach(commands, id: \.self) { command in
                    Button { perform(command) } label: {
                        Label { Text(verbatim: command.title(face)) } icon: { Image(systemName: command.symbol(face)) }
                    }
                    .buttonStyle(.mailOutline)
                    .disabled(!command.isEnabled(face))
                }
            }
        }
        .padding(MacMetrics.Spacing.large)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.selection)
    }

    private var commands: [MailCommand] {
        [face.isPutAway ? .restore : .archive] + (face.isTrash ? [] : [.trash]) + [.toggleRead, .toggleFlag]
    }
}
