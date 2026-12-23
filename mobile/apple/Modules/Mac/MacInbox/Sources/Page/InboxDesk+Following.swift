import CoreKit
import MacKit

// MARK: - Following
extension InboxDesk {

    func take(_ new: InboxState) {
        let old = content ?? InboxContent()
        state = new
        guard case .content(let content) = new else {
            // The cards that come next tell nothing about a decision or an undo of these.
            deciding = nil
            isUndoing = false
            return
        }
        attachments.take(content.attachment)
        drafts.keep(cards: Set(content.cards.map(\.id)))
        conclude(content, before: old)
        followSelection(content, before: old)
        prepareAttachments()
    }

    func take(_ new: JournalState) {
        dayState = new
        attachments.take(new.attachment)
        followItem()
        prepareAttachments()
    }

    /// Keeps something selected where a captured item was: the card that stands for it now, or without the item the
    /// first card.
    func followItem() {
        guard let itemId = selection?.itemId else { return }
        if let card = content?.cards.first(where: { $0.origin?.itemId == itemId }) {
            show(.card(card.id))
        } else if item == nil {
            show(cardOrder.first.map(InboxRowID.card))
        }
    }

    /// Takes note of a decision or an undo that came back.
    func conclude(_ content: InboxContent, before old: InboxContent) {
        if let (card, approved) = deciding, !content.busy {
            deciding = nil
            if content.handled + content.dropped > old.handled + old.dropped {
                decided.append(card.id)
                outcome = Outcome(
                    id: card.id,
                    title: card.title,
                    isApproved: approved,
                    canOpen: content.result?.itemId != nil,
                    canUndo: content.canUndo
                )
                if approved, card.type != .approval, content.result == nil {
                    inbox.send(.findResult(cardId: card.id))
                }
            }
        } else if content.handled + content.dropped < old.handled + old.dropped {
            returning = decided.popLast()
        }
        if isUndoing, old.busy, !content.busy { isUndoing = false }
        if content.result?.itemId != nil, outcome?.id == decided.last { outcome?.canOpen = true }
    }

    /// Keeps a card selected: the one an undo brought back, else the one that took the place of a card that is gone.
    func followSelection(_ content: InboxContent, before old: InboxContent) {
        let ids = Set(content.cards.map(\.id))
        if let filter, !content.cards.contains(where: { $0.type == filter }) { self.filter = nil }
        if let returning, ids.contains(returning) {
            self.returning = nil
            if !cardOrder.contains(returning) { filter = nil }
            return show(.card(returning))
        }
        if let current = selection?.cardId, !ids.contains(current) {
            let order = InboxSection.sections(cards: old.cards, filter: filter, captured: [])
                .flatMap(\.rows)
                .compactMap(\.id.cardId)
            let below = order.firstIndex(of: current).map { order[$0...] } ?? []
            let next = below.first(where: ids.contains) ?? cardOrder.last
            show(next.map(InboxRowID.card))
        } else if selection == nil {
            show(cardOrder.first.map(InboxRowID.card))
            isDetailOpen = false
        } else {
            followItem()
        }
    }
}
