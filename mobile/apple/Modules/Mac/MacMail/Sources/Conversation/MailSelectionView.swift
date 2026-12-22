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
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { buttons(commands[...]) }
                VStack(spacing: 8) {
                    HStack(spacing: 8) { buttons(commands.prefix(2)) }
                    HStack(spacing: 8) { buttons(commands.dropFirst(2)) }
                }
            }
        }
        .padding(MacMetrics.Spacing.large)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.selection)
    }

    private func buttons(_ commands: ArraySlice<MailCommand>) -> some View {
        ForEach(commands, id: \.self) { command in
            Button { perform(command) } label: {
                Label { Text(verbatim: command.title(face)) } icon: { Image(systemName: command.symbol(face)) }
            }
            .buttonStyle(.mailOutline)
            .disabled(!command.isEnabled(face))
        }
        .fixedSize()
    }

    private var commands: [MailCommand] {
        [face.isPutAway ? .restore : .archive] + (face.isTrash ? [] : [.trash]) + [.toggleRead, .toggleFlag]
    }
}
