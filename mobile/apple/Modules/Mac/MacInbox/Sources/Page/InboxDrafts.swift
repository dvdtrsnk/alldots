import Combine
import CoreKit

/// What is typed in the fields of the cards and not sent yet. It is sent when its field loses the keyboard and before
/// anything that acts on the card or leaves it, so a decision always takes the text the person sees.
@MainActor
final class InboxDrafts: ObservableObject {

    /// A field of a card.
    struct Place: Hashable {

        let cardId: String
        let key: String
    }

    private struct Draft {

        var text: String
        let isSecret: Bool
    }

    // MARK: - Dependencies
    private let send: (InboxAction) -> Void

    // MARK: - Published Properties
    @Published private var drafts: [Place: Draft] = [:]

    // MARK: - Init
    init(send: @escaping (InboxAction) -> Void) {
        self.send = send
    }

    // MARK: - Methods
    /// The text typed in `field` of the card, else the one the card holds.
    func text(of field: InboxField, in cardId: String) -> String {
        drafts[Place(cardId: cardId, key: field.key)]?.text ?? field.text
    }

    var isEmpty: Bool { drafts.isEmpty }

    /// Whether anything typed in the card waits to be sent.
    func hasDraft(in cardId: String) -> Bool { drafts.keys.contains { $0.cardId == cardId } }

    func write(_ text: String, in field: InboxField, of cardId: String) {
        let place = Place(cardId: cardId, key: field.key)
        let isSecret = field.type == .secret
        // A secret is not in the state of the card, so even an empty one is news.
        let isNews = isSecret || text != field.text
        drafts[place] = isNews ? Draft(text: text, isSecret: isSecret) : nil
    }

    func commit(_ field: InboxField, of cardId: String) {
        commit(Place(cardId: cardId, key: field.key))
    }

    /// Sends everything that is typed.
    func commit() {
        drafts.keys.forEach(commit)
    }

    /// Forgets what was typed in cards that are gone.
    func keep(cards: Set<String>) {
        let kept = drafts.filter { cards.contains($0.key.cardId) }
        if kept.count != drafts.count { drafts = kept }
    }

    // MARK: - Private
    private func commit(_ place: Place) {
        guard let draft = drafts[place] else { return }
        if draft.isSecret {
            send(.setSecret(cardId: place.cardId, text: draft.text))
        } else {
            send(.setText(cardId: place.cardId, key: place.key, text: draft.text))
        }
        drafts[place] = nil
    }
}
