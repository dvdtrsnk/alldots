import MacKit
import SwiftUI

/// What the last decision did, over the bar: it names what was created and offers to show it, and to take the decision
/// back. It goes by itself unless the pointer rests on it.
struct InboxOutcomeView: View {

    // MARK: - Dependencies
    let outcome: InboxDesk.Outcome
    @ObservedObject var desk: InboxDesk
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: outcome.isApproved ? "checkmark.circle.fill" : "xmark.circle.fill")
                .foregroundStyle(outcome.isApproved ? AnyShapeStyle(.green) : AnyShapeStyle(.secondary))
                .accessibilityHidden(true)
            Text(verbatim: text).lineLimit(1).truncationMode(.middle).help(outcome.title)
            if outcome.canOpen {
                Button { desk.openResult() } label: { InboxKeyLabel(title: inboxText("inbox.toast.show"), key: "O") }
                    .buttonStyle(.macQuiet)
                    .accessibilityIdentifier(MacInboxIdentifiers.toastShow)
            }
            if outcome.canUndo {
                Button { desk.undo() } label: { InboxKeyLabel(title: inboxText("inbox.toast.undo"), key: "Z") }
                    .buttonStyle(.macQuiet)
                    .accessibilityIdentifier(MacInboxIdentifiers.toastUndo)
            }
        }
        .font(MacTypography.body)
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .frame(minHeight: 36)
        .inboxFloating()
        .macHover($isHovering)
        .task(id: isHovering) {
            guard !isHovering, (try? await Task.sleep(for: .seconds(6))) != nil else { return }
            desk.dismissOutcome()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.toast)
    }

    private var text: String {
        if let savedInSpace = outcome.savedInSpace { return savedInSpace }
        // A decided request of Semp is the one decision that cannot be taken back.
        guard outcome.isApproved else {
            return inboxText(outcome.canUndo ? "inbox.toast.discarded" : "inbox.toast.denied", outcome.title)
        }
        return inboxText(outcome.canUndo ? "inbox.toast.processed" : "inbox.toast.approved", outcome.title)
    }
}
