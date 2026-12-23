import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The editor of one property in a popover, made for the kind of its value, with where the value comes from under it
/// when it is another item's. A page and a table show the same editor; `commit` is where each writes.
struct FieldEditor: View {

    // MARK: - Dependencies
    let field: FieldView
    /// The other properties of the item, which name the source of a derived value.
    let fields: [FieldView]
    @ObservedObject var store: ItemStore
    /// Where a change goes that only the item itself can make: of a choice, a relation or a link to a source.
    let edits: ItemEditQueue
    let commit: (ItemAction.Edit) -> Void
    let close: () -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if field.editable { editor }
            if let origin = field.origin {
                if field.editable { Divider() }
                OriginPanel(field: field, origin: origin, sourceName: field.sourceName(among: fields)) { edit in
                    edits.save(edit, in: store)
                    close()
                }
            }
        }
        .frame(width: width, alignment: .leading)
        .font(MacTypography.body)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.editorPrefix + field.propertyKey)
        .popoverContent()
    }

    // MARK: - Presentation
    /// Whether a click on a property of this kind opens the popover; a checkbox and a short text change in place.
    static func opens(for field: FieldView) -> Bool {
        guard field.editable else { return field.origin != nil }
        switch field.kind {
        case .select, .multiSelect, .date, .relation: return true
        case .longText: return true
        case .text, .number, .time, .url, .checkbox, .file: return field.origin != nil
        }
    }
}

// MARK: - Subviews
private extension FieldEditor {

    var width: CGFloat {
        switch field.kind {
        case .date: 252
        case .longText: 380
        case .relation: 300
        case .text, .number, .select, .multiSelect, .time, .checkbox, .file, .url: 260
        }
    }

    @ViewBuilder var editor: some View {
        switch field.kind {
        case .select, .multiSelect:
            ChoiceEditor(field: field, store: store, edits: edits, commit: commit, close: close)
        case .date:
            DateEditor(selected: selectedDay) { iso in
                commit(.setText(propertyKey: field.propertyKey, text: iso ?? ""))
                close()
            }
        case .relation:
            RelationEditor(field: field, store: store, edits: edits, close: close)
        case .longText:
            LongTextEditor(field: field, commit: commit, close: close)
        case .text, .number, .time, .url, .checkbox, .file:
            EmptyView()
        }
    }

    var selectedDay: String? {
        if case .day(let iso) = field.content { iso } else { nil }
    }
}

/// A text of several lines, saved when the popover closes; ⌘Return closes it.
private struct LongTextEditor: View {

    // MARK: - Dependencies
    let field: FieldView
    let commit: (ItemAction.Edit) -> Void
    let close: () -> Void

    // MARK: - State
    @State private var draft = ""
    /// The text when the editing began: one the person did not touch is not written over a newer value.
    @State private var original = ""
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        TextEditor(text: $draft)
            .font(MacTypography.body)
            .scrollContentBackground(.hidden)
            .focused($isFocused)
            .macInitialFocus($isFocused)
            .frame(height: 160)
            .padding(8)
            .onAppear {
                draft = FieldDraft.text(of: field.content, format: FieldFormat())
                original = draft
            }
            .onKeyPress(.return, phases: .down) { press in
                guard press.modifiers.contains(.command) else { return .ignored }
                close()
                return .handled
            }
            .onDisappear {
                guard draft != original else { return }
                let edit = FieldDraft.edit(
                    saving: draft,
                    propertyKey: field.propertyKey,
                    kind: field.kind,
                    content: field.content,
                    format: FieldFormat()
                )
                edit.map(commit)
            }
            .accessibilityIdentifier(MacCollectionsIdentifiers.editorText)
    }
}
