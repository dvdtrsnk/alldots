import CoreKit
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
    let save: (ItemAction.Edit) -> Void
    let commit: (ItemAction.Edit) -> Void
    var openRecord: (() -> Void)? = nil
    /// The tenant of the item whose field this is.
    var tenant: String? = nil
    let close: () -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if field.editable { editor }
            if let origin = field.origin {
                if field.editable { Divider() }
                OriginPanel(field: field, origin: origin, sourceName: field.sourceName(among: fields)) { edit in
                    save(edit)
                    close()
                }
            }
        }
        .onChange(of: store.state.question) { _, question in
            // The page of the record asks; a question left here would hold back the next one.
            guard question != nil, let openRecord else { return }
            store.send(.dismissTakeOut)
            openRecord()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCollectionsIdentifiers.editorPrefix + field.propertyKey)
        .popoverContent()
    }
}

// MARK: - Width
extension FieldEditor {

    /// How wide the popover is that edits a value of `kind`.
    static func width(for kind: FieldKind) -> CGFloat {
        switch kind {
        case .date: 252
        case .longText: 380
        case .relation: 300
        case .text, .number, .select, .multiSelect, .time, .checkbox, .file, .url, .member: 260
        }
    }
}

// MARK: - Subviews
private extension FieldEditor {

    @ViewBuilder var editor: some View {
        switch field.kind {
        case .select, .multiSelect:
            ChoiceEditor(field: field, store: store, save: save, commit: commit, close: close)
        case .date:
            DateEditor(selected: selectedDay) { day, shown in
                let key = field.propertyKey
                commit(FieldDraft.edit(picking: day, over: shown, propertyKey: key, content: field.content))
                close()
            }
        case .relation:
            RelationEditor(field: field, store: store, save: save, close: close, tenant: tenant)
        case .longText:
            LongTextEditor(field: field, commit: commit, close: close)
        case .text, .number, .time, .url, .checkbox, .file, .member:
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
            .macSavesOnLeaving {
                guard draft != original else { return }
                defer { original = draft }
                let edit = FieldDraft.edit(
                    saving: draft,
                    over: original,
                    propertyKey: field.propertyKey,
                    content: field.content,
                    format: FieldFormat()
                )
                edit.map(commit)
            }
            .accessibilityIdentifier(MacCollectionsIdentifiers.editorText)
    }
}
