import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The open conversations the signals on screen match, with the button that gives the project to them and what the last
/// assignment did.
struct MailSignalsPreview: View {

    // MARK: - Dependencies
    let state: ProjectMailSignalsState
    let send: (ProjectMailSignalsAction) -> Void
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        MailSignalsSection(title: "mail.signals.preview", footer: nil) {
            summary
            VStack(spacing: 0) {
                ForEach(state.preview.threads) { thread in
                    row(thread)
                    Divider()
                }
            }
            if state.preview.total > state.preview.threads.count {
                note(mailText("mail.signals.preview.newest", state.preview.threads.count, state.preview.total))
            }
            if let assignment = state.assignment { result(assignment) }
            HStack(spacing: 10) {
                Button { send(.assign) } label: {
                    Text(verbatim: mailText("mail.signals.assign", state.preview.threads.count))
                }
                .buttonStyle(.mailOutline)
                .disabled(!state.canAssign)
                .accessibilityIdentifier(MacMailIdentifiers.signalsAssign)
                if state.unsaved { note(mailText("mail.signals.assign.unsaved")) }
            }
        }
    }
}

// MARK: - Subviews
private extension MailSignalsPreview {

    func note(_ text: String) -> some View {
        Text(verbatim: text).font(MacTypography.caption).foregroundStyle(.secondary)
    }

    @ViewBuilder var summary: some View {
        switch state.preview.phase {
        case .loading where state.preview.threads.isEmpty: note(mailText("mail.signals.preview.loading"))
        case .error:
            MailNotice(
                symbol: "exclamationmark.triangle.fill",
                text: mailText("mail.signals.preview.failed"),
                detail: state.preview.failure.macMessage,
                action: Text("mail.signals.preview.retry", bundle: .module),
                actionIdentifier: MacMailIdentifiers.signalsPreviewRetry,
                perform: { send(.retryPreview) }
            )
        case .loading, .ready:
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: state.preview.total == 0
                    ? mailText("mail.signals.preview.none")
                    : mailText("mail.signals.preview.count", state.preview.total))
                    .font(MacTypography.body)
                if state.preview.alreadyAssigned > 0 {
                    note(mailText("mail.signals.preview.alreadyAssigned", state.preview.alreadyAssigned))
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(MacMailIdentifiers.signalsPreviewCount)
        }
    }

    func row(_ thread: MailSignalThreadItem) -> some View {
        let sender = thread.senderName.isEmpty ? thread.senderAddress : thread.senderName
        return Button { navigator.follow(.mailThread(id: thread.id), plain: .peek) } label: {
            HStack(spacing: 10) {
                MailAvatar(name: thread.senderName, address: thread.senderAddress, size: 22)
                Text(verbatim: sender)
                    .font(MacTypography.bodyStrong)
                    .frame(width: 170, alignment: .leading)
                Text(verbatim: thread.subject.isEmpty ? "\u{2014}" : thread.subject).font(MacTypography.body)
                Spacer(minLength: 8)
                Text(verbatim: MailFormatting.listTime(thread.lastMessageAt))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize()
            }
            .lineLimit(1)
            .padding(.horizontal, 6)
            .frame(height: 34)
            .macRow()
        }
        .buttonStyle(.plain)
        .help(thread.subject)
        .accessibilityIdentifier(MacMailIdentifiers.signalsThreadPrefix + thread.id)
    }

    func result(_ assignment: MailSignalsAssignment) -> some View {
        MailNotice(
            symbol: "checkmark.circle.fill",
            tint: .green,
            text: mailText("mail.signals.assigned", assignment.assigned, assignment.skipped),
            dismiss: { send(.dismissAssignment) }
        )
        .accessibilityIdentifier(MacMailIdentifiers.signalsAssignment)
    }
}
