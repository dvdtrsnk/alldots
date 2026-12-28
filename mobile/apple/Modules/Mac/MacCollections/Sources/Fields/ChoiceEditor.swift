import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The choices of a select or a multi-select: a search, the choices with the held ones ticked, and for a
/// multi-select a way to make a new choice of the typed name and to rename, recolour or delete one for every
/// item.
struct ChoiceEditor: View {

    // MARK: - Dependencies
    let field: FieldView
    @ObservedObject var store: ItemStore
    /// Where a change of a choice itself goes, which only the item can make.
    let save: (ItemAction.Edit) -> Void
    let commit: (ItemAction.Edit) -> Void
    let close: () -> Void

    // MARK: - State
    @State private var query = ""
    @State private var current = 0
    /// The held keys as clicked, ahead of the write that is under way.
    @State private var selection: [String] = []
    /// The keys there were when a new choice was sent; nil while none is on its way. Until the choice is there, a click
    /// changes what the item holds by then, so that it does not drop the new choice.
    @State private var keysBeforeNew: Set<String>?
    @State private var renamed: FieldOption?
    @State private var deleted: FieldOption?

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            EditorSearchField(
                text: $query,
                prompt: String(
                    localized: canManage ? "editor.choice.searchOrCreate" : "picker.search",
                    bundle: .module
                ),
                move: { current = min(max(current + $0, 0), max(rowCount - 1, 0)) },
                submit: submit
            )
            Divider()
            list
            failure
        }
        .onAppear { selection = heldKeys }
        .onChange(of: heldKeys) { settle() }
        .onChange(of: store.state.saving) { settle() }
        .onChange(of: options) { finishNew() }
        .onChange(of: store.state.choiceFailure) { _, failure in
            guard failure != nil else { return }
            finishNew(failed: true)
            settle()
        }
        .onChange(of: query) { current = exactIndex ?? 0 }
        .alert(Text(verbatim: deletionTitle), isPresented: isDeleting, presenting: deleted) { option in
            Button(role: .cancel) {} label: { Text("delete.cancel", bundle: .module) }
            Button(role: .destructive) {
                save(.removeChoice(propertyKey: field.propertyKey, key: option.key))
            } label: { Text("editor.choice.delete", bundle: .module) }
        } message: { _ in
            Text("editor.choice.delete.message", bundle: .module)
        }
    }
}

// MARK: - Subviews
private extension ChoiceEditor {

    var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 1) {
                ForEach(Array(shown.enumerated()), id: \.element.key) { index, option in
                    ChoiceRow(
                        option: option,
                        isHeld: selection.contains(option.key),
                        isCurrent: index == current,
                        swatches: canManage ? store.state.swatches : nil,
                        take: { take(option) },
                        rename: { renamed = option },
                        recolor: { recolor(option, to: $0) },
                        delete: { deleted = option }
                    )
                    .macPopover(isPresented: isRenaming(option), edge: .trailing, width: 240) {
                        RenameField(name: option.label) { rename(option, to: $0) }
                    }
                }
                if let newName {
                    EditorRow(isCurrent: current == shown.count, action: { create(newName) }, content: {
                        Image(systemName: "plus").foregroundStyle(.secondary)
                        Text(String(
                            format: String(localized: "editor.choice.create", bundle: .module),
                            locale: .current,
                            newName
                        ))
                    })
                    .accessibilityIdentifier(MacCollectionsIdentifiers.editorCreate)
                } else if shown.isEmpty {
                    Text("picker.empty", bundle: .module)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 12)
                        .frame(height: 28)
                }
                if field.kind == .select, !selection.isEmpty, query.isEmpty {
                    EditorRow(isCurrent: false, action: { choose([]) }, content: {
                        Image(systemName: "xmark").font(.system(size: 10)).foregroundStyle(.secondary)
                        Text("field.clear", bundle: .module).foregroundStyle(.secondary)
                    })
                    .accessibilityIdentifier(MacCollectionsIdentifiers.editorClear)
                }
            }
            .padding(.vertical, 5)
        }
        .frame(maxHeight: 300)
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder var failure: some View {
        if let failure = store.state.choiceFailure, failure.propertyKey == field.propertyKey {
            Text(verbatim: failure.kind.macMessage)
                .font(MacTypography.caption)
                .foregroundStyle(Theme.Colors.destructive)
                .padding(10)
        }
    }

    var deletionTitle: String {
        String(
            format: String(localized: "editor.choice.delete.title", bundle: .module),
            locale: .current,
            deleted?.label ?? ""
        )
    }

    var isDeleting: Binding<Bool> {
        Binding(get: { deleted != nil }, set: { if !$0 { deleted = nil } })
    }

    func isRenaming(_ option: FieldOption) -> Binding<Bool> {
        Binding(get: { renamed?.key == option.key }, set: { if !$0 { renamed = nil } })
    }
}

// MARK: - Choices
private extension ChoiceEditor {

    /// A select's choices are the server's own; the tags of a multi-select are the person's.
    var canManage: Bool { field.kind == .multiSelect }

    /// The choices as the item knows them once it is read, which has a choice just made.
    var options: [FieldOption] {
        store.state.fields.first { $0.propertyKey == field.propertyKey }?.options ?? field.options
    }

    var shown: [FieldOption] {
        let text = query.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return options }
        return options.filter { $0.label.localizedStandardContains(text) }
    }

    /// The typed name when it is no choice yet.
    var newName: String? {
        let name = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canManage, !name.isEmpty else { return nil }
        return options.contains { $0.label.compare(name, options: .caseInsensitive) == .orderedSame } ? nil : name
    }

    /// The row of the choice whose name is typed in full, which goes before one that only holds the text.
    var exactIndex: Int? {
        let name = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return shown.firstIndex { $0.label.compare(name, options: .caseInsensitive) == .orderedSame }
    }

    var rowCount: Int { shown.count + (newName == nil ? 0 : 1) }

    var heldKeys: [String] { field.heldKeys }

    func submit() {
        if shown.indices.contains(current) {
            take(shown[current])
            if canManage { query = "" }
        } else if let newName {
            create(newName)
        }
    }

    func take(_ option: FieldOption) {
        guard field.kind == .multiSelect else { return choose([option.key]) }
        var keys = Set(selection)
        if keys.contains(option.key) { keys.remove(option.key) } else { keys.insert(option.key) }
        let ordered = options.map(\.key).filter(keys.contains)
        if keysBeforeNew == nil {
            choose(ordered)
        } else {
            selection = ordered
            save(.toggleChoice(propertyKey: field.propertyKey, key: option.key))
        }
    }

    func settle() {
        selection = ChoiceTicks.settled(
            selection,
            held: heldKeys,
            isWriting: store.state.saving || keysBeforeNew != nil
        )
    }

    func choose(_ keys: [String]) {
        if let edit = ChoiceTicks.edit(of: field.propertyKey, to: keys, over: selection, held: heldKeys) {
            commit(edit)
        }
        selection = keys
        if field.kind == .select { close() }
    }

    /// The new choice is held once the server made it.
    func finishNew(failed: Bool = false) {
        guard let before = keysBeforeNew else { return }
        let added = options.map(\.key).filter { !before.contains($0) }
        guard failed || !added.isEmpty else { return }
        keysBeforeNew = nil
        selection += added
    }

    func create(_ name: String) {
        guard keysBeforeNew == nil else { return }
        keysBeforeNew = Set(options.map(\.key))
        save(.addChoice(propertyKey: field.propertyKey, label: name))
        query = ""
    }

    func rename(_ option: FieldOption, to name: String) {
        renamed = nil
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != option.label else { return }
        save(.renameChoice(propertyKey: field.propertyKey, key: option.key, label: trimmed))
    }

    func recolor(_ option: FieldOption, to swatch: CalendarSwatch) {
        save(.recolorChoice(propertyKey: field.propertyKey, key: option.key, color: swatch.hex))
    }
}

/// What the ticks of a choice editor show and send.
enum ChoiceTicks {

    /// The ticks once something changed: the person's own while a write of them is under way, else what the item holds,
    /// since a refused click is not held.
    static func settled(_ selection: [String], held: [String], isWriting: Bool) -> [String] {
        isWriting ? selection : held
    }

    /// The edit that sets `keys` over the ticks shown, which it names when the item holds others; nil when the item
    /// holds `keys` already.
    static func edit(of propertyKey: String, to keys: [String], over selection: [String], held: [String])
        -> ItemAction.Edit? {
        guard keys != held else { return nil }
        let shown = Set(selection) == Set(held) ? nil : selection
        return .setChoices(propertyKey: propertyKey, keys: keys, shown: shown)
    }
}

/// One choice: its pill, a tick when the item holds it and, under the pointer, the menu that changes the choice
/// itself (`swatches` is nil for a choice that cannot be changed).
private struct ChoiceRow: View {

    // MARK: - Dependencies
    let option: FieldOption
    let isHeld: Bool
    let isCurrent: Bool
    let swatches: [CalendarSwatch]?
    let take: () -> Void
    let rename: () -> Void
    let recolor: (CalendarSwatch) -> Void
    let delete: () -> Void
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        EditorRow(isCurrent: isCurrent, action: take) {
            ValuePill(option: option)
            Spacer(minLength: 4)
            if isHeld {
                Image(systemName: "checkmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
            }
            if swatches != nil { Color.clear.frame(width: 20, height: 1) }
        }
        .accessibilityAddTraits(isHeld ? .isSelected : [])
        .accessibilityIdentifier(MacCollectionsIdentifiers.editorOptionPrefix + option.key)
        .overlay(alignment: .trailing) {
            if let swatches, isHovering {
                Menu { menu(swatches) } label: { Image(systemName: "ellipsis") }
                    .menuStyle(.button)
                    .menuIndicator(.hidden)
                    .macButton(.rowIcon)
                    .fixedSize()
                    .padding(.trailing, 8)
                    .macHelp(Text("editor.choice.more", bundle: .module))
            }
        }
        .contextMenu { if let swatches { menu(swatches) } }
        .onHover { isHovering = $0 }
    }

    @ViewBuilder
    private func menu(_ swatches: [CalendarSwatch]) -> some View {
        Button(action: rename) {
            Label { Text("collection.rename", bundle: .module) } icon: { Image(systemName: "pencil") }
        }
        Menu {
            ForEach(swatches) { swatch in
                Button { recolor(swatch) } label: {
                    Label {
                        Text(verbatim: swatch.colorName)
                    } icon: {
                        Image(systemName: swatch.isColor(option.color) ? "checkmark.circle.fill" : "circle.fill")
                    }
                    .tint(Color(macHex: swatch.hex))
                }
            }
        } label: {
            Label { Text("editor.choice.color", bundle: .module) } icon: { Image(systemName: "paintpalette") }
        }
        Divider()
        Button(role: .destructive, action: delete) {
            Label { Text("editor.choice.delete", bundle: .module) } icon: { Image(systemName: "trash") }
        }
    }
}

/// A small popover with one name to change; Return saves it.
struct RenameField: View {

    // MARK: - Dependencies
    let name: String
    let save: (String) -> Void
    @State private var draft = ""
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        TextField(text: $draft) { Text("item.title.placeholder", bundle: .module) }
            .textFieldStyle(.roundedBorder)
            .focused($isFocused)
            .macInitialFocus($isFocused)
            .onSubmit { save(draft) }
            .onAppear {
                draft = name
            }
            .padding(10)
            .accessibilityIdentifier(MacCollectionsIdentifiers.renameField)
            .popoverContent()
    }
}

// MARK: - Swatches
extension CalendarSwatch {

    /// The localized name of the colour; a key without one shows its hex value.
    var colorName: String {
        let name = Bundle.module.localizedString(forKey: "color.\(key)", value: hex, table: nil)
        return name
    }

    func isColor(_ other: String?) -> Bool {
        other.map { hex.caseInsensitiveCompare($0) == .orderedSame } ?? false
    }
}

// MARK: - Choices
extension FieldView {

    /// The keys of the choices a select or a multi-select holds.
    var heldKeys: [String] {
        if case .choices(let options) = content { options.map(\.key) } else { [] }
    }
}
