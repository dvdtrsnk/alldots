import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What there is to say about the card that is not a field: Semp still computes it, its computation failed, it cannot
/// be used, or it needs the person to say what it is.
struct InboxNoticeView: View {

    // MARK: - Dependencies
    let card: InboxCard
    let recompute: () -> Void

    // MARK: - Body
    var body: some View {
        switch card.approvable {
        case .computing:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                quiet(Text("inbox.computing", bundle: .module))
            }
            .padding(.leading, 2)
        case .computeFailed: failed
        case .unsupported: quiet(Text("inbox.unsupported", bundle: .module))
        case .invalid, .ready, .missingFields: invalidOrHint
        }
    }
}

// MARK: - Subviews
private extension InboxNoticeView {

    @ViewBuilder var invalidOrHint: some View {
        if let text = card.invalidText {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "exclamationmark.triangle").accessibilityHidden(true)
                Text(verbatim: text).fixedSize(horizontal: false, vertical: true)
            }
            .font(MacTypography.body)
            .foregroundStyle(Theme.Colors.destructive)
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.Colors.destructive.opacity(0.08), in: .rect(cornerRadius: MacMetrics.Radius.medium))
            .accessibilityElement(children: .combine)
        } else if card.type == .clarify {
            quiet(Text("inbox.clarify.hint", bundle: .module))
        } else if let reason = card.reason {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Image(systemName: "sparkles").foregroundStyle(.tertiary).accessibilityHidden(true)
                quiet(Text(verbatim: reason))
            }
            .padding(.leading, 2)
        }
    }

    var failed: some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange).accessibilityHidden(true)
            quiet(Text("inbox.computeFailed", bundle: .module))
            Spacer(minLength: 0)
            Button(action: recompute) {
                Label { Text("inbox.recompute", bundle: .module) } icon: { Image(systemName: "arrow.clockwise") }
            }
            .buttonStyle(.inboxOutline)
            .accessibilityIdentifier(MacInboxIdentifiers.recompute)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(Color.orange.opacity(0.08), in: .rect(cornerRadius: MacMetrics.Radius.medium))
    }

    func quiet(_ text: Text) -> some View {
        text
            .font(MacTypography.body)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// What a request of Semp asks for: how risky it is, the operation and why the agent asked, with the way to its details
/// in Semp.
struct InboxApprovalView: View {

    // MARK: - Dependencies
    let card: InboxCard
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let approval = card.approval {
                HStack(spacing: 6) {
                    tag(approval.risk.title)
                        .foregroundStyle(approval.risk.tint)
                        .background(approval.risk.tint.opacity(0.14), in: .capsule)
                    tag(approval.operation)
                        .fontDesign(.monospaced)
                        .textSelection(.enabled)
                        .background(Color.primary.opacity(0.07), in: .capsule)
                }
                if let reason = approval.reason {
                    Text(verbatim: reason)
                        .font(.system(size: 14))
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else {
                Text("inbox.approval.unknown", bundle: .module)
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
            }
            Button { navigator.showSemp(.approvals) } label: {
                Label { Text("inbox.approval.show", bundle: .module) } icon: { Image(systemName: "sparkles") }
            }
            .buttonStyle(.inboxOutline)
            .accessibilityIdentifier(MacInboxIdentifiers.showInSemp)
        }
    }

    private func tag(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.system(size: 11.5, weight: .semibold))
            .lineLimit(1)
            .padding(.horizontal, 8)
            .frame(height: 21)
    }
}

/// A decision or a write that did not go through, over the card.
struct InboxProblemView: View {

    // MARK: - Dependencies
    let problem: InboxProblem
    let failure: FailureKind?
    let dismiss: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(Theme.Colors.destructive)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: problem.title).font(MacTypography.bodyStrong)
                Text(verbatim: failure.macMessage)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Button(action: dismiss) { Image(systemName: "xmark") }
                .buttonStyle(.macIcon)
                .macHelp(Text("inbox.dismiss", bundle: .module))
                .accessibilityIdentifier(MacInboxIdentifiers.problemDismiss)
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .padding(.vertical, 7)
        .inboxFloating()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.problem)
    }
}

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
        // A decided request of Semp is the one decision that cannot be taken back.
        guard outcome.isApproved else {
            return inboxText(outcome.canUndo ? "inbox.toast.discarded" : "inbox.toast.denied", outcome.title)
        }
        return inboxText(outcome.canUndo ? "inbox.toast.processed" : "inbox.toast.approved", outcome.title)
    }
}

/// Tells that the last decision is being taken back.
struct InboxUndoingView: View {

    // MARK: - Body
    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("inbox.undoing", bundle: .module)
        }
        .font(MacTypography.body)
        .padding(.horizontal, 12)
        .frame(minHeight: 36)
        .inboxFloating()
        .accessibilityElement(children: .combine)
    }
}

/// The words of a button with the key that does the same.
struct InboxKeyLabel: View {

    // MARK: - Dependencies
    let title: String
    let key: String

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: title)
            Text(verbatim: key).font(.system(size: 11, weight: .medium)).opacity(0.55).accessibilityHidden(true)
        }
        .fixedSize()
    }
}

// MARK: - Style
/// A button with a hairline around it.
struct InboxOutlineButtonStyle: ButtonStyle {

    @Environment(\.isEnabled)
    private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(MacTypography.body)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .macRow(isSelected: configuration.isPressed)
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.small).strokeBorder(Color.primary.opacity(0.16))
            }
            .opacity(isEnabled ? 1 : 0.45)
    }
}

// MARK: - Outline
extension ButtonStyle where Self == InboxOutlineButtonStyle {

    static var inboxOutline: InboxOutlineButtonStyle { InboxOutlineButtonStyle() }
}

// MARK: - Floating
private extension View {

    /// A note that floats over the card.
    func inboxFloating() -> some View {
        background(MacColors.floating, in: .rect(cornerRadius: 9))
            .overlay { RoundedRectangle(cornerRadius: 9).strokeBorder(Color.primary.opacity(0.1)) }
            .shadow(color: .black.opacity(0.14), radius: 12, y: 4)
    }
}
