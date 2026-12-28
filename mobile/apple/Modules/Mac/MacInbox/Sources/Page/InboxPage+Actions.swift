import AppKit
import CoreKit
import MacKit
import SwiftUI

// MARK: - Actions
extension InboxPage {

    func perform(_ act: InboxAct, on id: InboxRowID) {
        let card = desk.content?.cards.first { InboxRowID.card($0.id) == id }
        switch act {
        case .approve: desk.decide(approve: true, cardId: id.cardId)
        case .reject: desk.decide(approve: false, cardId: id.cardId)
        case .recompute: id.cardId.map { desk.inbox.send(.recompute(cardId: $0)) }
        case .reset: id.cardId.map { desk.inbox.send(.reset(cardId: $0)) }
        case .pickType(let typeId):
            guard let card, let field = card.typeField else { return }
            desk.select(id)
            desk.inbox.sendNow(.pick(cardId: card.id, key: field.key, choiceId: typeId))
        case .askSemp: card.map(askSemp)
        case .openTarget: id.itemId.map { desk.day.send(.openInboxTarget(entryId: $0)) }
        case .editText:
            desk.select(id)
            desk.isDetailOpen = true
            desk.edit(id)
        case .delete: desk.deleting = desk.captured.first { InboxRowID.item($0.id) == id }
        }
    }

    func askSemp(about card: InboxCard) {
        let target = card.sempTarget
        if let itemId = target.itemId {
            navigator.showSemp(.item(inboxItemId: itemId, title: target.title, meta: target.meta))
        } else {
            navigator.showSemp(about: [target])
        }
    }

    func readAgain() {
        desk.inbox.send(.refresh)
        desk.day.send(.retry)
    }

    // MARK: Keyboard
    func take(_ press: MacKeyPress) -> Bool {
        guard let command = InboxCommand(press) else { return false }
        guard isPossible(command) else { return false }
        desk.inOrder { if isPossible(command) { run(command) } }
        return true
    }

    private func run(_ command: InboxCommand) {
        switch command {
        case .move(let steps): desk.move(steps, in: listed)
        case .process: process()
        case .discard: discard()
        case .undo: desk.undo()
        case .openResult: desk.openResult()
        case .recompute: desk.card.map { perform(.recompute, on: .card($0.id)) }
        case .edit: edit()
        case .preview: preview()
        case .capture: writeCapture()
        case .pickType(let index): pickType(index)
        case .back: desk.isDetailOpen = false
        }
    }

    /// Whether the key means anything now; one that does not is left to whoever else wants it.
    func isPossible(_ command: InboxCommand) -> Bool {
        switch command {
        case .undo: desk.canUndo
        case .openResult: desk.outcome?.canOpen == true
        case .recompute: desk.card?.approvable == .computeFailed
        case .edit: canWrite
        case .preview: !(desk.shownAttachments?.files.isEmpty ?? true)
        case .pickType(let index): desk.card?.typeField?.options.indices.contains(index) == true
        case .back: isNarrow && desk.isDetailOpen
        case .move, .process, .discard, .capture: true
        }
    }

    /// The rows the arrows go through.
    var listed: [InboxRowID] {
        desk.sections.filter { $0.kind != .decided || isDecidedOpen }.flatMap(\.rows).map(\.id)
    }

    func writeCapture() {
        guard isNarrow, desk.isDetailOpen else { return draft.focusRequests += 1 }
        desk.settle {
            desk.isDetailOpen = false
            // The field is there a turn after the list is.
            Task { draft.focusRequests += 1 }
        }
    }

    func process() {
        if isNarrow, !desk.isDetailOpen {
            desk.isDetailOpen = desk.selection != nil
        } else if let item = desk.item {
            if item.target != nil { perform(.openTarget, on: .item(item.id)) }
        } else {
            desk.approveWithKey()
        }
    }

    func discard() {
        if isNarrow, !desk.isDetailOpen { return }
        if let item = desk.item {
            if desk.isChangeable(item) { desk.deleting = item }
        } else {
            desk.decide(approve: false)
        }
    }

    /// Whether what is selected has something for the keyboard to write in.
    var canWrite: Bool {
        if let item = desk.item { return desk.isChangeable(item) }
        return desk.card?.firstWritableField != nil
    }

    func edit() {
        desk.isDetailOpen = true
        if let item = desk.item {
            desk.edit(.item(item.id))
        } else {
            desk.wantedField = desk.card?.firstWritableField
        }
    }

    func preview() {
        guard let shown = desk.shownAttachments, let first = shown.files.first else { return }
        desk.attachments.show(first.id, of: shown.owner)
    }

    func pickType(_ index: Int) {
        guard let card = desk.card, let field = card.typeField else { return }
        desk.inbox.sendNow(.pick(cardId: card.id, key: field.key, choiceId: field.options[index].id))
    }

    /// Whether the command comes from keys pressed while the person works beside the page: in the Semp panel or in
    /// the peek, ⌘Return must not decide the card. A command picked in the menu is meant for it.
    var isTypedElsewhere: Bool {
        NSApp.currentEvent?.type == .keyDown && (isWorkingAside || desk.keyboard.isWritingElsewhere)
    }

    // MARK: Menu bar
    var commands: [MacCommand] {
        let card = desk.card
        let isIdle = desk.content?.busy == false
        return [
            MacCommand(
                "inbox.menu.process",
                title: isCapturing ? inboxText("inbox.capture.send") : (card?.type ?? .task).approveTitle,
                symbol: "checkmark",
                shortcut: MacShortcut(MacShortcut.return),
                isEnabled: isCapturing || card != nil && isIdle
            ) {
                if isCapturing {
                    draft.sendRequests += 1
                } else if !isTypedElsewhere {
                    desk.approveWithKey()
                }
            },
            MacCommand(
                "inbox.menu.discard",
                title: (card?.type ?? .task).rejectTitle,
                symbol: "xmark",
                isEnabled: card != nil && isIdle
            ) { desk.decide(approve: false) },
            MacCommand(
                "inbox.menu.undo",
                title: inboxText("inbox.undo"),
                symbol: "arrow.uturn.backward",
                isEnabled: desk.canUndo
            ) { desk.undo() },
            MacCommand(
                "inbox.menu.recompute",
                title: inboxText("inbox.recompute"),
                symbol: "arrow.clockwise",
                shortcut: MacShortcut("r"),
                isEnabled: card?.approvable == .computeFailed
            ) {
                if let card = desk.card { perform(.recompute, on: .card(card.id)) }
            },
            MacCommand(
                "inbox.menu.reset",
                title: inboxText("inbox.reset"),
                isEnabled: card?.edited == true
            ) {
                if let card = desk.card { perform(.reset, on: .card(card.id)) }
            },
            MacCommand("inbox.menu.capture", title: inboxText("inbox.capture.command"), symbol: "tray") {
                writeCapture()
            }
        ]
    }
}

// MARK: - Reading a card
extension InboxCard {

    /// The field a card that asks for its type picks it in.
    var typeField: InboxField? {
        type == .clarify ? groups.flatMap(\.fields).first { $0.type == .tile && !$0.options.isEmpty } : nil
    }

    /// The first field the keyboard can write in.
    var firstWritableField: String? {
        groups.flatMap(\.fields)
            .first { [.text, .secret, .area].contains($0.type) && $0.key != InboxFieldsView.pageKey }?
            .key
    }
}
