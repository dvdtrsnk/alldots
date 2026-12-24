import CoreKit
import SwiftUI

/// What the menu of a row or of the open card asks for.
enum InboxAct {

    // MARK: - Card
    case approve
    case reject
    case recompute
    case reset
    case pickType(String)
    case askSemp

    /// Changes the captured text, of a card or of an item.
    case editText

    // MARK: - Captured item
    case openTarget
    case delete
}

/// Everything that can be done with a card.
struct InboxCardMenu: View {

    // MARK: - Dependencies
    let card: InboxCard
    /// Whether the captured text can be changed.
    let canEdit: Bool
    let isBusy: Bool
    let perform: (InboxAct) -> Void

    // MARK: - Body
    var body: some View {
        Button { perform(.approve) } label: { Label(card.type.approveTitle, systemImage: "checkmark") }
            .disabled(card.approvable != .ready || isBusy)
        Button { perform(.reject) } label: { Label(card.type.rejectTitle, systemImage: "xmark") }
            .disabled(isBusy)
        if let types, !types.isEmpty {
            Menu {
                ForEach(types, id: \.identity) { type in
                    Button { perform(.pickType(type.id ?? "")) } label: {
                        Text(verbatim: [type.initials, type.label].compactMap { $0 }.joined(separator: " "))
                    }
                }
            } label: {
                Label(card.type.question, systemImage: "questionmark")
            }
        }
        Divider()
        if card.approvable == .computeFailed {
            Button { perform(.recompute) } label: {
                Label(inboxText("inbox.recompute"), systemImage: "arrow.clockwise")
            }
        }
        if card.edited {
            Button { perform(.reset) } label: {
                Label(inboxText("inbox.reset"), systemImage: "arrow.uturn.backward")
            }
        }
        if canEdit {
            Button { perform(.editText) } label: { Label(inboxText("inbox.item.edit"), systemImage: "pencil") }
        }
        Button { perform(.askSemp) } label: { Label(inboxText("inbox.askSemp"), systemImage: "sparkles") }
    }

    /// What a card that asks for its type can become.
    private var types: [InboxChoice]? {
        guard card.type == .clarify else { return nil }
        return card.groups.flatMap(\.fields).first { $0.type == .tile }?.options
    }
}

/// What can be done with an item captured today.
struct InboxItemMenu: View {

    // MARK: - Dependencies
    let item: JournalInboxItem
    let canEdit: Bool
    let perform: (InboxAct) -> Void

    // MARK: - Body
    var body: some View {
        if item.target != nil {
            Button { perform(.openTarget) } label: {
                Label(inboxText("inbox.item.openTarget"), systemImage: "arrow.up.forward")
            }
            Divider()
        }
        Button { perform(.editText) } label: { Label(inboxText("inbox.item.edit"), systemImage: "pencil") }
            .disabled(!canEdit)
        Button(role: .destructive) { perform(.delete) } label: {
            Label(inboxText("inbox.item.delete"), systemImage: "trash")
        }
        .disabled(!canEdit)
    }
}
