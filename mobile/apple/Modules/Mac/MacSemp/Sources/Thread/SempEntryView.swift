import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One line of the conversation: the person's message at the trailing edge, Semp's reply over the whole column with
/// what it did. What can be done with a message shows under the pointer and in its context menu.
struct SempEntryView: View {

    // MARK: - Dependencies
    let entry: SempEntry
    /// Whether this is the last message, whose buttons always show.
    let isLast: Bool
    /// Whether the conversation asks for a reply that is not there yet.
    let isAsking: Bool
    let databaseKeys: [String: String]
    let spaceIds: [String: String]
    let send: (SempThreadAction) -> Void
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        Group {
            switch entry.role {
            case .user: userMessage
            case .assistant: assistantMessage
            case .system: systemMessage
            }
        }
        .contentShape(.rect)
        .onHover { isHovering = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSempIdentifiers.entryPrefix + entry.id)
    }
}

// MARK: - Person
private extension SempEntryView {

    var userMessage: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !entry.chips.isEmpty {
                SempFlow(spacing: 6, alignment: .trailing) {
                    ForEach(Array(entry.chips.enumerated()), id: \.offset) { _, chip in
                        chipView(chip)
                    }
                }
            }
            if let text = entry.text, !text.isEmpty {
                HStack(alignment: .bottom, spacing: 6) {
                    if entry.delivery == nil {
                        messageTools(text).opacity(isHovering ? 1 : 0).padding(.bottom, 4)
                    }
                    SempMessageText(
                        text: text, isMarkdown: false, actions: [copyAction(text)], mentions: entry.mentions,
                        databaseKeys: mentionKeys, spaceIds: spaceIds
                    )
                        .sempHug(maxWidth: 520)
                        .padding(.horizontal, 13)
                        .padding(.vertical, 8)
                        .background(
                            Color.primary.opacity(MacMetrics.Fill.selected),
                            in: .rect(cornerRadius: MacMetrics.Radius.large)
                        )
                        .opacity(entry.delivery == .sending ? 0.55 : 1)
                }
            }
            if entry.delivery == .failed { failedDelivery }
        }
        .padding(.leading, 40)
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    /// A chip of an item, such as an attached file, opens it.
    @ViewBuilder
    func chipView(_ chip: SempChip) -> some View {
        let view = SempChipView(kind: chip.kind, label: chip.label, exists: chip.exists)
        if chip.exists, let itemId = chip.itemId {
            Button { send(.open(.change(itemId: itemId, databaseKey: chip.databaseKey))) } label: { view }
                .buttonStyle(.plain)
                .accessibilityIdentifier(MacSempIdentifiers.chipPrefix + itemId)
        } else {
            view
        }
    }

    /// The database of each mentioned item, over what the conversation knows.
    var mentionKeys: [String: String] {
        let mentioned = entry.mentions.compactMap { mention in mention.databaseKey.map { (mention.itemId, $0) } }
        return databaseKeys.merging(mentioned) { _, own in own }
    }

    var failedDelivery: some View {
        VStack(alignment: .trailing, spacing: 8) {
            SempProblemLabel(FailureKind.sempMessage(for: entry.deliveryFailure))
            HStack(spacing: 8) {
                Button { send(.resolveUnsent(id: entry.id, retry: false)) } label: {
                    Text("semp.send.discard", bundle: .module)
                }
                .macButton(.second())
                .accessibilityIdentifier(MacSempIdentifiers.discardSend)
                Button { send(.resolveUnsent(id: entry.id, retry: true)) } label: {
                    Text("semp.send.retry", bundle: .module)
                }
                .macButton(.primary)
                .accessibilityIdentifier(MacSempIdentifiers.retrySend)
            }
        }
        .padding(.top, 2)
    }
}

// MARK: - Semp
private extension SempEntryView {

    var assistantMessage: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let run = entry.run {
                SempRunLine(
                    chip: run,
                    toggle: { send(.toggleRun(messageId: run.messageId)) },
                    openRun: { send(.open(.run(runId: run.runId, messageId: run.messageId))) }
                )
            }
            switch entry.replyPhase {
            case .thinking, .working: SempWaitingReply(entry: entry, isAsking: isAsking, send: send)
            case .failed: failedReply
            case .done: EmptyView()
            }
            if let text = entry.text, !text.isEmpty {
                SempMessageText(
                    text: text, isMarkdown: true, actions: replyActions(text), databaseKeys: databaseKeys,
                    spaceIds: spaceIds
                )
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            changes
            ForEach(entry.approvals) { item in
                SempApprovalCard(item: item, showsSource: false) { approve in
                    send(.decide(approvalId: item.id, approve: approve))
                }
            }
            if entry.incomplete { incompleteNote }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // The space between two messages, where the buttons of this one show.
        .padding(.bottom, 32)
        .overlay(alignment: .bottomLeading) {
            if entry.replyPhase == .done, let text = entry.text, !text.isEmpty {
                replyTools(text).padding(.bottom, 3).opacity(showsTools ? 1 : 0)
            }
        }
    }

    /// What the message changed; a change approved in advance is on the system message that says it was executed.
    @ViewBuilder var changes: some View {
        if !entry.changes.isEmpty { SempChangesCard(messageId: entry.id, changes: entry.changes, send: send) }
        if let undo = entry.undo {
            SempUndoLine(undo: undo) { send(.revert(messageId: entry.id)) }
        }
    }

    var failedReply: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.circle")
                Text("semp.reply.failed", bundle: .module)
            }
            .font(MacTypography.bodyStrong)
            .foregroundStyle(Theme.Colors.destructive)
            if let message = entry.failure?.message {
                Text(verbatim: message)
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                Button { send(.askAgain(messageId: entry.id, regenerate: false)) } label: {
                    Text("semp.reply.retry", bundle: .module)
                }
                .macButton(.primary)
                .accessibilityIdentifier(MacSempIdentifiers.retryReply)
                Button { send(.open(.status)) } label: { Text("semp.reply.details", bundle: .module) }
                    .macButton(.second())
                    .accessibilityIdentifier(MacSempIdentifiers.replyDetails)
            }
            .padding(.top, 4)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sempCard(tint: Theme.Colors.destructive)
    }

    var incompleteNote: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "exclamationmark.triangle")
            Text("semp.reply.incomplete", bundle: .module).fixedSize(horizontal: false, vertical: true)
        }
        .font(MacTypography.body)
        .foregroundStyle(Theme.Colors.sempWaiting)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder var systemMessage: some View {
        if let card = entry.handoff {
            SempHandoffView(card: card) { send(.open(.handoffRun(messageId: entry.id))) }.padding(.bottom, 20)
        } else {
            VStack(alignment: .leading, spacing: 10) {
                systemLine
                changes
            }
            .padding(.bottom, 20)
        }
    }

    var systemLine: some View {
        Text(verbatim: SempSystemMessage.text(entry.systemKey) ?? entry.text ?? SempSystemMessage.other)
            .font(MacTypography.caption)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
    }
}

// MARK: - Tools
private extension SempEntryView {

    var showsTools: Bool { isLast || isHovering }

    func messageTools(_ text: String) -> some View {
        HStack(spacing: 4) {
            time
            SempCopyButton(text: text, label: Text("semp.message.copy", bundle: .module))
        }
    }

    func replyTools(_ text: String) -> some View {
        HStack(spacing: 0) {
            SempCopyButton(text: text, label: Text("semp.reply.copy", bundle: .module))
            ShareLink(item: text) { Image(systemName: "square.and.arrow.up") }
                .macButton(.icon)
                .macHelp(Text("semp.reply.share", bundle: .module))
                .accessibilityIdentifier(MacSempIdentifiers.share)
            if entry.canRegenerate {
                Button { send(.askAgain(messageId: entry.id, regenerate: true)) } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .macButton(.icon)
                .macHelp(Text("semp.reply.regenerate", bundle: .module))
                .accessibilityIdentifier(MacSempIdentifiers.regenerate)
            }
            time.padding(.leading, 6)
        }
        // The symbols line up with the text over them.
        .padding(.leading, -6)
    }

    @ViewBuilder var time: some View {
        if let createdAt = entry.createdAt, let clock = SempTime.clock(createdAt) {
            Text(verbatim: clock)
                .font(MacTypography.caption)
                .foregroundStyle(.tertiary)
                .help(SempTime.full(createdAt) ?? clock)
        }
    }

    func copyAction(_ text: String) -> SempTextAction {
        SempTextAction(title: String(localized: "semp.message.copy", bundle: .module)) { SempPasteboard.copy(text) }
    }

    func replyActions(_ text: String) -> [SempTextAction] {
        var actions = [
            SempTextAction(title: String(localized: "semp.reply.copy", bundle: .module)) { SempPasteboard.copy(text) }
        ]
        if entry.canRegenerate {
            actions.append(SempTextAction(title: String(localized: "semp.reply.regenerate", bundle: .module)) {
                send(.askAgain(messageId: entry.id, regenerate: true))
            })
        }
        if let run = entry.run {
            actions.append(SempTextAction(title: String(localized: "semp.run.whole", bundle: .module)) {
                send(.open(.run(runId: run.runId, messageId: run.messageId)))
            })
        }
        return actions
    }
}

/// The messages the system writes into a conversation, from their keys.
enum SempSystemMessage {

    static var other: String { String(localized: "semp.system.other", bundle: .module) }

    /// Nil for a key the app has no words for.
    static func text(_ key: String?) -> String? {
        switch key {
        case "approval.outcome.executed": String(localized: "semp.system.executed", bundle: .module)
        case "approval.outcome.rejected": String(localized: "semp.system.rejected", bundle: .module)
        case "approval.outcome.conflict": String(localized: "semp.system.conflict", bundle: .module)
        case "handoff.outcome.done": String(localized: "semp.handoff.done", bundle: .module)
        case "handoff.outcome.error": String(localized: "semp.handoff.failed", bundle: .module)
        default: nil
        }
    }
}

/// Copies `text` and shows a check mark for a moment.
struct SempCopyButton: View {

    // MARK: - Dependencies
    let text: String
    let label: Text
    @State private var copies = 0
    @State private var showsCopied = false

    // MARK: - Body
    var body: some View {
        Button {
            SempPasteboard.copy(text)
            copies += 1
            showsCopied = true
        } label: {
            Image(systemName: showsCopied ? "checkmark" : "square.on.square")
        }
        .macButton(.icon)
        .macHelp(label)
        .accessibilityIdentifier(MacSempIdentifiers.copy)
        .task(id: copies) {
            guard showsCopied, (try? await Task.sleep(for: .seconds(1.5))) != nil else { return }
            showsCopied = false
        }
    }
}
