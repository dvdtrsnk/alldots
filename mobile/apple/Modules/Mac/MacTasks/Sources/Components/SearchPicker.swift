import MacKit
import SwiftUI

/// A list to pick from by typing: the field takes the keyboard at once, the arrows move over the rows and Return picks
/// the one they are on. The owner narrows `items` to `search`.
struct SearchPicker<Item: Identifiable, Label: View>: View {

    // MARK: - Dependencies
    @Binding var search: String
    let prompt: String
    let items: [Item]
    /// What the list says when the search leaves nothing.
    let emptyText: Text
    let fieldIdentifier: String
    let rowIdentifier: (Item) -> String
    let isPicked: (Item) -> Bool
    let pick: (Item) -> Void
    @ViewBuilder let label: (Item) -> Label

    // MARK: - State
    @State private var isFocused = true
    @State private var cursor: Item.ID?

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            field
            Divider()
            list
        }
        .onChange(of: search) { cursor = search.isEmpty ? nil : items.first?.id }
        .onChange(of: items.map(\.id)) { _, ids in
            guard !search.isEmpty, cursor.map(ids.contains) != true else { return }
            cursor = ids.first
        }
    }
}

// MARK: - Subviews
private extension SearchPicker {

    var field: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
            WritingField(
                text: $search,
                placeholder: prompt,
                style: .init(isProse: false),
                isFocused: $isFocused,
                keys: .init(onReturn: pickCurrent, onArrow: move),
                identifier: fieldIdentifier
            )
        }
        .padding(.horizontal, 12)
        .frame(height: 36)
    }

    @ViewBuilder var list: some View {
        if items.isEmpty {
            emptyText
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 18)
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 1) {
                        ForEach(items) { item in
                            PopoverRow(
                                isPicked: isPicked(item),
                                isHighlighted: item.id == cursor,
                                identifier: rowIdentifier(item),
                                action: { pick(item) },
                                label: { label(item) }
                            )
                            .id(item.id)
                        }
                    }
                    .padding(6)
                }
                .frame(height: min(CGFloat(items.count) * 27 + 11, 298))
                .onChange(of: cursor) { _, id in if let id { proxy.scrollTo(id) } }
                .onAppear {
                    if let picked = items.first(where: isPicked) { proxy.scrollTo(picked.id, anchor: .center) }
                }
            }
        }
    }
}

// MARK: - Actions
private extension SearchPicker {

    func move(_ step: Int) -> Bool {
        guard !items.isEmpty else { return true }
        let index = items.firstIndex { $0.id == cursor }
        let next = index.map { min(max($0 + step, 0), items.count - 1) } ?? (step > 0 ? 0 : items.count - 1)
        cursor = items[next].id
        return true
    }

    func pickCurrent() {
        if let item = items.first(where: { $0.id == cursor }) { pick(item) }
    }
}
