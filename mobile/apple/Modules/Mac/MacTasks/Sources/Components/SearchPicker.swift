import MacKit
import SwiftUI

/// A list to pick from by typing: the field takes the keyboard at once, the arrows move over the rows and Return picks
/// the one they are on. The owner narrows `items` to `search`.
struct SearchPicker<Item: Identifiable, Label: View>: View {

    // MARK: - Dependencies
    @Binding var search: String
    /// The text that `items` answer, where a store narrows them a moment after it was typed.
    var answered: String?
    let prompt: String
    let items: [Item]
    /// Listed after `items` under `ownHeading`, such as the person's own entries in a shared project.
    var own: [Item] = []
    var ownHeading = ""
    /// What the list says when the search leaves nothing.
    let emptyText: Text
    let fieldIdentifier: String
    let rowIdentifier: (Item) -> String
    let isPicked: (Item) -> Bool
    let pick: (Item) -> Void
    @ViewBuilder let label: (Item) -> Label

    // MARK: - State
    @FocusState private var isFocused: Bool
    @State private var cursor: Item.ID?

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            field
            Divider()
            list
        }
        .onChange(of: answered ?? search) { cursor = search.isEmpty ? nil : rows.first?.id }
        .onChange(of: rows.map(\.id)) { _, ids in
            guard !search.isEmpty, cursor.map(ids.contains) != true else { return }
            cursor = ids.first
        }
    }
}

// MARK: - Subviews
private extension SearchPicker {

    var field: some View {
        MacSearchField(text: $search, prompt: prompt) {
            pickCurrent()
            isFocused = true
        }
        .pickerKeys($isFocused, move: move)
        .accessibilityIdentifier(fieldIdentifier)
        .padding(MacMetrics.Spacing.small)
    }

    var rows: [Item] { items + own }

    var heading: some View {
        Text(verbatim: ownHeading)
            .font(MacTypography.groupHeader)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 8)
            .frame(height: 23)
            .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder var list: some View {
        if rows.isEmpty {
            emptyText
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 18)
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 1) {
                        ForEach(rows) { item in
                            if item.id == own.first?.id { heading }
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
                .frame(height: min(CGFloat(rows.count) * 27 + (own.isEmpty ? 11 : 35), 298))
                .onChange(of: cursor) { _, id in if let id { proxy.scrollTo(id) } }
                .onAppear {
                    if let picked = rows.first(where: isPicked) { proxy.scrollTo(picked.id, anchor: .center) }
                }
            }
        }
    }
}

// MARK: - Actions
private extension SearchPicker {

    func move(_ step: Int) {
        guard !rows.isEmpty else { return }
        let index = rows.firstIndex { $0.id == cursor }
        let next = index.map { min(max($0 + step, 0), rows.count - 1) } ?? (step > 0 ? 0 : rows.count - 1)
        cursor = rows[next].id
    }

    /// Nothing while the rows are still those of an earlier text.
    func pickCurrent() {
        guard answered ?? search == search else { return }
        if let item = rows.first(where: { $0.id == cursor }) { pick(item) }
    }
}

// MARK: - Keys
extension View {

    /// The keys of a field over a list to pick from: it has the keyboard from the start, and the arrows `move` over the
    /// rows by one.
    func pickerKeys(_ isFocused: FocusState<Bool>.Binding, move: @escaping (Int) -> Void) -> some View {
        focused(isFocused)
            .macInitialFocus(isFocused)
            .onKeyPress(.upArrow) {
                move(-1)
                return .handled
            }
            .onKeyPress(.downArrow) {
                move(1)
                return .handled
            }
    }
}
