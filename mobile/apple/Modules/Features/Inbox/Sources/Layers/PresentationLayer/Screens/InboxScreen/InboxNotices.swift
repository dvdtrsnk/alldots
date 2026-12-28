import CoreKit
import DesignSystem
import SwiftUI

/// What the last decision did or why it did not go through, over the stack and also once the stack is empty.
struct InboxNoticesView: View {

    // MARK: - Dependencies
    let content: InboxContent
    let send: (InboxAction) -> Void

    // MARK: - Body
    var body: some View {
        VStack(spacing: Theme.Spacing.small) {
            if let result = content.result {
                if result.spaceId == nil {
                    InboxToastView(result: result, send: send)
                } else {
                    InboxSpaceToastView(result: result, canUndo: content.canUndo && !content.busy, send: send)
                }
            }
            if let problem = content.problem {
                InboxProblemView(
                    problem: problem,
                    failure: content.problemFailure,
                    changedItem: content.changedItem,
                    send: send
                )
            }
            if !content.kept.isEmpty {
                InboxKeptView(names: content.kept, send: send)
            }
        }
        .padding(.top, Theme.Spacing.small)
    }
}

/// What an approval did, as a toast over the stack: it names the item that was created and opens it. It hides itself
/// after a few seconds.
struct InboxToastView: View {

    // MARK: - Dependencies
    let result: InboxResult
    let send: (InboxAction) -> Void

    // MARK: - Body
    var body: some View {
        Button {
            send(result.itemId == nil ? .dismissResult : .openResult)
        } label: {
            HStack(spacing: Theme.Spacing.small) {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.Colors.accent)
                Text(message).lineLimit(1)
                if result.itemId != nil {
                    Text("inbox.toast.show", bundle: .module).bold().foregroundStyle(Theme.Colors.accent)
                }
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .capsule)
        .transition(.move(edge: .top).combined(with: .opacity))
        .task(id: result) {
            guard (try? await Task.sleep(for: .seconds(Self.visibleSeconds))) != nil else { return }
            send(.dismissResult)
        }
        .accessibilityIdentifier(InboxIdentifiers.toast)
    }

    // MARK: - Private
    private static let visibleSeconds = 4

    private var message: String {
        String(format: String(localized: "inbox.toast.done", bundle: .module), locale: .current, result.label)
    }
}

/// What an approval into a space did: it names the item and the space, opens the item there and takes the approval
/// back. It stays longer than the toast of a personal approval, because other people see the item, and then hides
/// itself.
struct InboxSpaceToastView: View {

    // MARK: - Dependencies
    let result: InboxResult
    let canUndo: Bool
    let send: (InboxAction) -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            HStack(alignment: .top, spacing: Theme.Spacing.small) {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(Theme.Colors.accent)
                    .accessibilityHidden(true)
                Text(result.savedInSpaceText).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: Theme.Spacing.medium) {
                if result.itemId != nil {
                    Button { send(.openResult) } label: { Text("inbox.toast.show", bundle: .module).bold() }
                        .accessibilityIdentifier(InboxIdentifiers.toastShow)
                }
                Button { send(.undo) } label: { Text("inbox.toast.undo", bundle: .module) }
                    .disabled(!canUndo)
                    .accessibilityIdentifier(InboxIdentifiers.toastUndo)
            }
            .buttonStyle(.borderless)
        }
        .padding(Theme.Spacing.medium)
        .glassEffect(.regular, in: .rect(cornerRadius: Theme.Radius.card))
        .padding(.horizontal, Theme.Spacing.medium)
        .transition(.move(edge: .top).combined(with: .opacity))
        .task(id: result) {
            guard (try? await Task.sleep(for: .seconds(Self.visibleSeconds))) != nil else { return }
            send(.dismissResult)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(InboxIdentifiers.toast)
    }

    // MARK: - Constants
    private static let visibleSeconds = 8
}

/// The items that an Undo of an approval into a space left in the space, until the person dismisses it.
struct InboxKeptView: View {

    // MARK: - Dependencies
    let names: [String]
    let send: (InboxAction) -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.small) {
            Image(systemName: "person.2.fill").foregroundStyle(Theme.Colors.accent).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("inbox.kept.title", bundle: .module).bold()
                Text(InboxSpaceUndoText.kept(names)).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
            }
            Spacer(minLength: 0)
            Button {
                send(.dismissKept)
            } label: {
                Image(systemName: "xmark")
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("inbox.dismiss", bundle: .module))
        }
        .padding(Theme.Spacing.medium)
        .glassEffect(.regular, in: .rect(cornerRadius: Theme.Radius.card))
        .padding(.horizontal, Theme.Spacing.medium)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(InboxIdentifiers.kept)
    }
}

/// A decision or a write that did not go through, as a banner over the stack. `changedItem` names the item of a space
/// whose change by a member refused an Undo.
struct InboxProblemView: View {

    // MARK: - Dependencies
    let problem: InboxProblem
    let failure: FailureKind?
    let changedItem: String?
    let send: (InboxAction) -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.small) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.Colors.destructive)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).bold()
                Text(message).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
            }
            Spacer(minLength: 0)
            Button {
                send(.dismissProblem)
            } label: {
                Image(systemName: "xmark")
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("inbox.dismiss", bundle: .module))
        }
        .padding(Theme.Spacing.medium)
        .glassEffect(.regular, in: .rect(cornerRadius: Theme.Radius.card))
        .padding(.horizontal, Theme.Spacing.medium)
        .accessibilityIdentifier(InboxIdentifiers.problem)
    }

    // MARK: - Private
    private var message: String {
        changedItem.map(InboxSpaceUndoText.changed) ?? FailureKind.message(for: failure)
    }

    private var title: String {
        switch problem {
        case .edit: String(localized: "inbox.problem.edit", bundle: .module)
        case .decision: String(localized: "inbox.problem.decision", bundle: .module)
        case .undo: String(localized: "inbox.problem.undo", bundle: .module)
        case .recompute: String(localized: "inbox.problem.recompute", bundle: .module)
        }
    }
}

/// The stack is empty: what was decided in this visit.
struct InboxEmptyView: View {

    // MARK: - Dependencies
    let handled: Int
    let dropped: Int

    // MARK: - Body
    var body: some View {
        ContentUnavailableView {
            Label { Text("inbox.empty.title", bundle: .module) } icon: {
                Image(systemName: "checkmark").foregroundStyle(.green)
            }
        } description: {
            Text(summary)
        }
        .accessibilityIdentifier(InboxIdentifiers.empty)
    }

    // MARK: - Private
    private var summary: String {
        String(
            format: String(localized: "inbox.empty.summary", bundle: .module),
            locale: .current,
            handled,
            dropped
        )
    }
}

// MARK: - Preview
#Preview("Saved in a space") {
    InboxNoticesView(
        content: InboxContent(
            canUndo: true,
            result: InboxResult(
                label: "Send the invoice to Alza",
                databaseKey: "tasks",
                itemId: "t1",
                spaceId: "s1",
                spaceName: "Family"
            )
        ),
        send: { _ in }
    )
}

#Preview("Undo in a space") {
    InboxNoticesView(
        content: InboxContent(problem: .undo, kept: ["Invoice.pdf"], changedItem: "Send the invoice to Alza"),
        send: { _ in }
    )
}
