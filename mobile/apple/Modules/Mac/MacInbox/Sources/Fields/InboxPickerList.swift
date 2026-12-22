import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What a field offers, to be found by typing: the arrows move, Return picks. A field with several values stays open
/// until Escape or a click beside it. A list that could not be read says so and can be asked for again.
struct InboxPickerList: View {

    // MARK: - Dependencies
    let picker: InboxPicker
    let send: (InboxAction) -> Void

    // MARK: - State
    @State private var search = ""
    @State private var cursor: String?
    @FocusState private var isSearching: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.tertiary).accessibilityHidden(true)
                TextField(text: $search) { Text("inbox.picker.search", bundle: .module) }
                    .textFieldStyle(.plain)
                    .focused($isSearching)
                    .macInitialFocus($isSearching)
                    .accessibilityIdentifier(MacInboxIdentifiers.pickerSearch)
            }
            .font(MacTypography.body)
            .padding(.horizontal, 12)
            .frame(height: 36)
            Divider()
            content
        }
        .background { InboxPopoverKeys { take($0) } }
        .onChange(of: search) { cursor = search.isEmpty ? nil : options.first { !$0.disabled }?.identity }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.picker)
    }
}

// MARK: - Subviews
private extension InboxPickerList {

    @ViewBuilder var content: some View {
        switch picker.phase {
        case .loading: ProgressView().controlSize(.small).frame(maxWidth: .infinity).frame(height: 96)
        case .error:
            VStack(spacing: 8) {
                Text("inbox.picker.failed", bundle: .module).foregroundStyle(.secondary)
                Button { send(.openPicker(cardId: picker.cardId, key: picker.key)) } label: {
                    Text("inbox.picker.retry", bundle: .module)
                }
            }
            .font(MacTypography.body)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 20)
        case .ready where options.isEmpty:
            Text(search.isEmpty ? "inbox.choice.none" : "inbox.picker.none", bundle: .module)
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 20)
        case .ready: list
        }
    }

    var list: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 1) {
                    ForEach(options, id: \.identity) { option in row(option).id(option.identity) }
                }
                .padding(6)
            }
            .frame(height: min(options.reduce(12) { $0 + ($1.hint == nil ? 29 : 41) }, 300))
            .onChange(of: cursor) { _, id in if let id { proxy.scrollTo(id) } }
            .onAppear {
                if let picked = options.first(where: \.selected) { proxy.scrollTo(picked.identity, anchor: .center) }
            }
        }
    }

    func row(_ option: InboxChoice) -> some View {
        Button { choose(option) } label: {
            HStack(spacing: 8) {
                if option.initials != nil {
                    InboxAvatar(choice: option, size: 18)
                } else if let color = Color(macHex: option.color) {
                    Circle().fill(color).frame(width: 9, height: 9).accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: option.title(in: picker.key))
                        .foregroundStyle(option.disabled ? Color.secondary : Color.primary)
                        .lineLimit(1)
                    if let hint = option.hint {
                        Text(verbatim: hint).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 4)
                if option.suggested {
                    Image(systemName: "sparkles")
                        .font(.system(size: 11))
                        .foregroundStyle(.tertiary)
                        .help(Text("inbox.suggested", bundle: .module))
                        .accessibilityLabel(Text("inbox.suggested", bundle: .module))
                }
                if option.selected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Theme.Colors.appAccent)
                        .accessibilityHidden(true)
                }
            }
            .font(MacTypography.body)
            .padding(.horizontal, 8)
            .frame(height: option.hint == nil ? 28 : 40)
            .macRow(isSelected: option.identity == cursor)
        }
        .buttonStyle(.plain)
        .disabled(option.disabled)
        .help(option.title(in: picker.key))
        .accessibilityAddTraits(option.selected ? .isSelected : [])
        .accessibilityIdentifier(MacInboxIdentifiers.optionPrefix + option.identity)
    }
}

// MARK: - Actions
private extension InboxPickerList {

    /// The options whose words hold the search, whatever its accents and case.
    var options: [InboxChoice] {
        let search = search.trimmingCharacters(in: .whitespaces)
        guard !search.isEmpty else { return picker.options }
        return picker.options.filter { option in
            [option.title(in: picker.key), option.hint ?? ""].contains { $0.localizedStandardContains(search) }
        }
    }

    func take(_ key: InboxPopoverKeys.Key) -> Bool {
        switch key {
        case .previous: move(-1)
        case .next: move(1)
        case .submit: if let option = options.first(where: { $0.identity == cursor }) { choose(option) }
        case .left, .right: return false
        case .escape: send(.closePicker)
        }
        return true
    }

    func move(_ step: Int) {
        let ids = options.filter { !$0.disabled }.map(\.identity)
        guard !ids.isEmpty else { return }
        let index = cursor.flatMap(ids.firstIndex)
        cursor = ids[index.map { min(max($0 + step, 0), ids.count - 1) } ?? (step > 0 ? 0 : ids.count - 1)]
    }

    func choose(_ option: InboxChoice) {
        guard !option.disabled else { return }
        if picker.multi, let id = option.id {
            send(.toggle(cardId: picker.cardId, key: picker.key, choiceId: id))
        } else {
            send(.pick(cardId: picker.cardId, key: picker.key, choiceId: option.id))
        }
    }
}
