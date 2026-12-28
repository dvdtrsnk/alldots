import CoreKit
import MacKit
import SwiftUI

/// The fields of a card in the groups the server declares, as the properties of a page: the label and beside it the
/// value, which is edited where it stands.
struct InboxFieldsView: View {

    // MARK: - Dependencies
    let card: InboxCard
    let content: InboxContent
    @ObservedObject var desk: InboxDesk
    let models: any ScreenModelFactory
    let focus: FocusState<String?>.Binding

    /// The key of the field that holds the content a card writes into a page.
    static let pageKey = "markdown"

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(card.groups.enumerated()), id: \.element.id) { index, group in
                if index > 0 { MacColors.separator.frame(height: 1) }
                VStack(alignment: .leading, spacing: 1) {
                    ForEach(group.fields) { field in
                        row(field)
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier(field.identifier)
                            .id(field.key)
                    }
                }
            }
        }
    }
}

// MARK: - Rows
private extension InboxFieldsView {

    @ViewBuilder
    func row(_ field: InboxField) -> some View {
        switch field.type {
        case .text: InboxTextRow(cardId: card.id, field: field, drafts: desk.drafts, focus: focus)
        case .area where field.key == Self.pageKey:
            InboxPageRow(cardId: card.id, field: field, desk: desk, models: models)
        case .area: InboxAreaRow(cardId: card.id, field: field, drafts: desk.drafts, focus: focus)
        case .secret: InboxSecretRow(cardId: card.id, field: field, drafts: desk.drafts, focus: focus)
        case .date, .datetime:
            InboxWhenRow(
                field: field,
                onDate: { send(.setDate(cardId: card.id, key: field.key, date: $0)) },
                onTime: { send(.setTime(cardId: card.id, key: field.key, time: $0)) }
            )
        case .select, .multi:
            InboxPickRow(field: field, picker: picker(of: field), send: send, cardId: card.id)
        case .toggle, .seg, .color, .info: InboxSwitchRow(cardId: card.id, field: field, send: send)
        case .choice: InboxChoiceList(field: field) { send(.pick(cardId: card.id, key: field.key, choiceId: $0)) }
        case .tile: InboxTiles(field: field) { send(.pick(cardId: card.id, key: field.key, choiceId: $0)) }
        }
    }

    func send(_ action: InboxAction) { desk.inbox.sendNow(action) }

    func picker(of field: InboxField) -> InboxPicker? {
        content.picker.flatMap { $0.cardId == card.id && $0.key == field.key ? $0 : nil }
    }
}

// MARK: - Value
extension View {

    /// The value of a field that opens something, or a field to type in: a soft fill under the pointer and a stronger
    /// one while it is used.
    func inboxValue(isActive: Bool = false) -> some View {
        padding(.horizontal, 8)
            .frame(minHeight: 28)
            .macRow(isSelected: isActive)
            .padding(.vertical, 2)
            .padding(.leading, -8)
    }
}
