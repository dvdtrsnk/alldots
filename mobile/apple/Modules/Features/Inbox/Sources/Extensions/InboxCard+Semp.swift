import CoreKit

// MARK: - Semp
extension InboxCard {

    /// What the Semp bubble receives when it is dropped on the card: the captured text (the type of the card when it
    /// has none) and the type of the card. The chat is about the Inbox item the card was made from, never about the
    /// card, so a card whose source names no item (a transcript, a run, a capture without an id) gives none and the
    /// bubble says it cannot take it.
    var sempTarget: SempTarget {
        let quoted = quotes.joined(separator: " ")
        let itemId = origin?.itemId ?? ""
        return SempTarget(
            kind: .inbox,
            title: quoted.isEmpty ? type.chipText : quoted,
            meta: type.chipText,
            itemId: itemId.isEmpty ? nil : itemId
        )
    }
}
