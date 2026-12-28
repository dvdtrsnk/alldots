import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The title of an item with the mark of a shared project behind it; text for one who can only read, who is told so.
struct ItemTitle: View {

    let header: ItemHeader
    let isNarrow: Bool
    /// False where something else says why the item is only read.
    var saysReadOnly = true
    let commit: (ItemAction.Edit) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if header.readOnly {
                    Text(verbatim: header.title)
                        .font(font)
                        .textSelection(.enabled)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier(MacCollectionsIdentifiers.itemTitle)
                } else {
                    ItemTitleField(title: header.title, isNarrow: isNarrow, isShared: header.isShared, commit: commit)
                }
                if header.readOnly && header.isShared { SharedProjectMark() }
            }
            if header.readOnly, saysReadOnly {
                Text("item.readOnly", bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var font: Font { isNarrow ? MacTypography.panelTitle : MacTypography.pageTitle }
}

/// The title of an item, written in place over as many lines as it takes. Return and leaving the field save it,
/// Escape puts the old one back; a title is never empty.
struct ItemTitleField: View {

    // MARK: - Dependencies
    let title: String
    let isNarrow: Bool
    /// The mark of a shared project stands behind the text.
    var isShared = false
    let commit: (ItemAction.Edit) -> Void

    // MARK: - State
    @State private var draft = ""
    /// The text when the field took the focus. One the person did not touch is not saved over a newer one.
    @State private var original = ""
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        if isShared {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                // As wide as what is typed, so that the mark stands behind it.
                sizing
                    .font(isNarrow ? MacTypography.panelTitle : MacTypography.pageTitle)
                    .hidden()
                    .accessibilityHidden(true)
                    .overlay(alignment: .topLeading) { field }
                SharedProjectMark()
            }
        } else {
            field
        }
    }

    private var sizing: Text {
        draft.isEmpty ? Text("item.title.placeholder", bundle: .module) : Text(verbatim: draft + " ")
    }

    private var field: some View {
        TextField(text: $draft, axis: .vertical) { Text("item.title.placeholder", bundle: .module) }
            .textFieldStyle(.plain)
            .font(isNarrow ? MacTypography.panelTitle : MacTypography.pageTitle)
            .focused($isFocused)
            .holdsScreen(isFocused)
            .singleLineTitle($draft) { isFocused = false }
            .onEscape(isEnabled: isFocused) {
                draft = title
                isFocused = false
            }
            .onChange(of: title, initial: true) { _, title in if !isFocused { draft = title } }
            .onChange(of: isFocused) { _, isFocused in if isFocused { original = draft } else { save() } }
            .macSavesOnLeaving { if draft != title { save() } }
            .accessibilityIdentifier(MacCollectionsIdentifiers.itemTitle)
    }

    private func save() {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || draft == original {
            draft = title
        } else if trimmed != title {
            commit(.rename(trimmed, shown: original == title ? nil : original))
        }
    }
}

/// A long text property written in place, such as the notes of a film; it is saved when the person leaves the field.
struct NotesField: View {

    // MARK: - Dependencies
    let field: FieldView
    let commit: (ItemAction.Edit) -> Void
    @Environment(\.macTextScale)
    private var scale

    // MARK: - State
    @State private var draft = ""
    /// The text when the field took the focus. One the person did not touch is not saved over a newer one.
    @State private var original = ""
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        TextField(text: $draft, axis: .vertical) { Text("item.media.notes.placeholder", bundle: .module) }
            .textFieldStyle(.plain)
            .font(MacTypography.reading(scale: scale))
            .lineSpacing(4)
            .focused($isFocused)
            .holdsScreen(isFocused)
            .disabled(!field.editable)
            .frame(maxWidth: .infinity, minHeight: 120, alignment: .topLeading)
            .contentShape(.rect)
            .onTapGesture { isFocused = true }
            .onChange(of: saved, initial: true) { _, saved in if !isFocused { draft = saved } }
            .onChange(of: isFocused) { _, isFocused in if isFocused { original = draft } else { save() } }
            .macSavesOnLeaving { if draft != saved { save() } }
            .accessibilityIdentifier(MacCollectionsIdentifiers.itemNotes)
    }

    private var saved: String { if case .text(let text) = field.content { text } else { "" } }

    private func save() {
        if draft == original {
            draft = saved
        } else if draft != saved {
            let shown = original == saved ? nil : original
            commit(.setText(propertyKey: field.propertyKey, text: draft, shown: shown))
        }
    }
}
