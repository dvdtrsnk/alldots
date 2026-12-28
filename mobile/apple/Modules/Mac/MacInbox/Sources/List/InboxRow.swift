import CoreKit
import SwiftUI

/// What can be selected in the Inbox: a card that waits for a decision, or an item captured today that has none.
enum InboxRowID: Hashable {

    case card(String)
    case item(String)

    var cardId: String? { if case .card(let id) = self { id } else { nil } }

    var itemId: String? { if case .item(let id) = self { id } else { nil } }

    var identifier: String {
        switch self {
        case .card(let id), .item(let id): MacInboxIdentifiers.rowPrefix + id
        }
    }
}

/// A row of the list as it reads.
struct InboxRow: Identifiable, Equatable {

    /// What the trailing edge says about a card that is not simply ready.
    enum Mark: Equatable {

        case computing
        case problem
        /// A required field has no value.
        case missing
        case edited
    }

    let id: InboxRowID
    let symbol: String
    let tint: Color
    let title: String
    let subtitle: String
    let mark: Mark?
    let hasAttachments: Bool
    /// The row for Semp, on which it can be dropped.
    let sempTarget: SempTarget
}

/// The rows under one header of the list, in the order of the stack.
struct InboxSection: Identifiable, Equatable {

    enum Kind: Hashable {

        /// Captured today and still without a card: it waits on the device, or Semp has not proposed anything yet.
        case underWay
        /// What an agent of Semp asks to be allowed.
        case approvals
        case cards
        /// Captured today and decided.
        case decided
    }

    let kind: Kind
    let rows: [InboxRow]

    var id: Kind { kind }

    var title: String {
        switch kind {
        case .underWay: inboxText("inbox.list.underWay")
        case .approvals: inboxText("inbox.list.approvals")
        case .cards: inboxText("inbox.list.cards")
        case .decided: inboxText("inbox.list.decided")
        }
    }
}

// MARK: - Sections
extension InboxSection {

    /// The list of `cards`, only those of the kind `filter` when there is one, and of the items `captured` today that
    /// no card stands for, the newest first.
    static func sections(
        cards: [InboxCard],
        filter: InboxCardType?,
        captured: [JournalInboxItem]
    ) -> [InboxSection] {
        let shown = cards.filter { filter == nil || $0.type == filter }
        let approvals = shown.filter { $0.type == .approval }
        let others = shown.filter { $0.type != .approval }
        let inStack = Set(cards.compactMap { $0.origin?.itemId })
        let items = filter == nil ? captured.filter { !inStack.contains($0.id) }.reversed() : []
        return [
            InboxSection(kind: .underWay, rows: items.filter { !$0.status.isDecided }.map { InboxRow($0) }),
            InboxSection(kind: .approvals, rows: approvals.map { InboxRow($0) }),
            InboxSection(kind: .cards, rows: others.map { InboxRow($0) }),
            InboxSection(kind: .decided, rows: items.filter(\.status.isDecided).map { InboxRow($0) })
        ].filter { !$0.rows.isEmpty }
    }
}

// MARK: - Card
extension InboxRow {

    init(_ card: InboxCard) {
        let origin = card.origin
        let when = InboxFormatting.brief(date: origin?.date, time: origin?.time)
        let source = card.type == .approval ? origin?.runSource : nil
        self.init(
            id: .card(card.id),
            symbol: card.type.symbol,
            tint: card.type.tint,
            title: card.title,
            subtitle: [card.type == .approval ? nil : card.type.title, source, when]
                .compactMap { $0 }
                .joined(separator: " · "),
            mark: Mark(card),
            hasAttachments: origin?.attachments.isEmpty == false,
            sempTarget: card.sempTarget
        )
    }
}

// MARK: - Mark
private extension InboxRow.Mark {

    init?(_ card: InboxCard) {
        switch card.approvable {
        case .computing: self = .computing
        case .computeFailed, .invalid, .unsupported: self = .problem
        // A card that asks for its type says so with its symbol.
        case .missingFields where card.type != .clarify: self = .missing
        case .missingFields, .ready:
            guard card.edited else { return nil }
            self = .edited
        }
    }
}

// MARK: - Title
extension InboxCard {

    /// What the card is called in the list: the name it proposes, else what it was made from.
    var title: String {
        if type == .approval {
            return origin?.runTitle ?? approval?.operation ?? type.title
        }
        let name = groups.flatMap(\.fields).first { $0.type == .text && ["name", "title"].contains($0.key) }?.text
        let candidates = [name, origin?.text, quotes.first, origin?.name, origin?.attachments.first?.name]
        return candidates.compactMap { $0?.firstLine }.first ?? type.title
    }

    /// The fields that keep the card from being approved.
    var missing: [InboxField] { groups.flatMap(\.fields).filter(\.missing) }

    /// What Semp gets for the card. Its thread is about the captured item, whose newest card the server finds itself.
    var sempTarget: SempTarget {
        let quoted = quotes.joined(separator: " ")
        return SempTarget(
            kind: .inbox,
            title: quoted.isEmpty ? title : quoted,
            meta: type.title,
            itemId: origin?.itemId
        )
    }
}

// MARK: - Run
extension InboxOrigin {

    var runTitle: String? { threadTitle ?? heartbeatName ?? mcpClientName }
}

// MARK: - Item
extension InboxRow {

    init(_ item: JournalInboxItem) {
        self.init(
            id: .item(item.id),
            symbol: item.status.symbol,
            tint: item.status.tint,
            title: item.title,
            subtitle: [item.status.title, InboxFormatting.time(item.time)].compactMap { $0 }.joined(separator: " · "),
            mark: item.status == .pending ? .computing : nil,
            hasAttachments: !item.attachments.isEmpty,
            sempTarget: item.sempTarget
        )
    }
}

// MARK: - Title
extension JournalInboxItem {

    /// The object Semp gets for the item. One that waits on the device has no id the server knows.
    var sempTarget: SempTarget {
        SempTarget(kind: .inbox, title: title, meta: status.title, itemId: status == .waiting ? nil : id)
    }

    var title: String {
        text?.firstLine ?? attachments.first.map(\.title) ?? inboxText("inbox.item.untitled")
    }
}

// MARK: - Status
extension JournalInboxStatus {

    /// Whether the person decided on the item; every other one is on its way to a card.
    var isDecided: Bool { [.confirmed, .rejected].contains(self) }
}

// MARK: - Line
extension String {

    /// The first line with anything on it; nil for a text without one.
    var firstLine: String? {
        split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty }
    }
}
