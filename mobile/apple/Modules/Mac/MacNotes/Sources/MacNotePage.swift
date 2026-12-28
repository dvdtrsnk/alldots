import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The page of notes of an item or a subpage: its title, when it was edited and how long it is, and its blocks.
struct MacNotePage: View {

    // MARK: - Dependencies
    let itemId: String
    let focusTitle: Bool
    let models: any ContentScreenModelFactory

    // MARK: - Body
    var body: some View {
        // Only a subpage is renamed here, which its path tells once it is read.
        let source = NoteEditorSource.page(itemId: itemId, titleEditable: true)
        NoteHost(model: { models.makeNoteEditor(source: source) }, content: { editor in
            NotePageContent(editor: editor, itemId: itemId, source: source, focusTitle: focusTitle)
        })
    }
}

private struct NotePageContent: View {

    // MARK: - Dependencies
    @ObservedObject var editor: NoteEditor
    let itemId: String
    let source: NoteEditorSource
    let focusTitle: Bool
    @StateObject private var focus = MacNoteFocus()
    @Environment(\.macPageContext)
    private var context

    // MARK: - Body
    var body: some View {
        MacReadingPage {
            VStack(alignment: .leading, spacing: 0) {
                if editor.face.phase == .content {
                    NotePageHeader(
                        itemId: itemId,
                        face: editor.face,
                        focusTitle: focusTitle,
                        focus: focus,
                        onEdit: { editor.titleDraft = $0 },
                        onLeave: { editor.rename() },
                        window: { editor.textView.window }
                    )
                }
                NoteBody(
                    editor: editor,
                    source: source,
                    configuration: NoteConfiguration(minHeight: 280),
                    focus: focus
                )
            }
        }
        .macPage(title: title, icon: MacPageIcon(symbol: "doc.text"), breadcrumb: breadcrumb)
        .macSempSubject(title.map {
            SempTarget(kind: .note, title: $0, itemId: itemId, spaceId: context?.destination.spaceId)
        })
        .macCommands(NoteCommands.all(editor))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacNotesIdentifiers.page)
    }

    /// nil while the page loads, so that the tab keeps the name it had.
    private var title: String? {
        editor.face.phase == .content ? editor.face.title : nil
    }

    private var breadcrumb: [MacCrumb] {
        let spaceId = context?.destination.spaceId
        return editor.face.path.dropLast().map { step in
            let destination = NoteLink.destination(step, in: spaceId)
            let name = step.title.isEmpty ? String(localized: "notes.page.untitled", bundle: .module) : step.title
            return MacCrumb(step.journalPage == nil ? name : destination.kindTitle, destination: destination)
        }
    }
}

/// The title of a page of notes, editable when it is a subpage's, and the line under it.
private struct NotePageHeader: View {

    // MARK: - Dependencies
    let itemId: String
    let face: NoteFace
    let focusTitle: Bool
    let focus: MacNoteFocus
    /// The title the person typed, nil when it is the page's again, and that the person left it.
    let onEdit: (String?) -> Void
    let onLeave: () -> Void
    /// The window the page is in, which need not be the one with the keyboard.
    let window: () -> NSWindow?

    // MARK: - State
    @State private var field = NoteTitleField()
    @FocusState private var isTitleFocused: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if isSubpage, !face.readOnly {
                TextField(text: $field.text, axis: .vertical) { Text("notes.title.placeholder", bundle: .module) }
                    .textFieldStyle(.plain)
                    .font(MacTypography.pageTitle)
                    .focused($isTitleFocused)
                    .holdsScreen(isTitleFocused)
                    .onKeyPress(.return) { leaveTitle() }
                    .onKeyPress(.downArrow) { leaveTitle() }
                    .onKeyPress(.tab) { leaveTitle() }
                    .onChange(of: isTitleFocused) { _, isFocused in if !isFocused { onLeave() } }
                    .onChange(of: field.draft) { _, draft in onEdit(draft) }
                    .accessibilityIdentifier(MacNotesIdentifiers.title)
            } else if !face.title.isEmpty {
                Text(verbatim: face.title)
                    .font(MacTypography.pageTitle)
                    .textSelection(.enabled)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier(MacNotesIdentifiers.title)
            }
            Text(verbatim: NoteMeta.line(wordCount: face.wordCount, lastEditedAt: face.lastEditedAt))
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier(MacNotesIdentifiers.meta)
        }
        .padding(.bottom, 18)
        .onAppear {
            field.show(face.title, isEditing: false)
            guard focusTitle, isSubpage, face.title.isEmpty else { return }
            field.text = NoteTitleStart.typed.removeValue(forKey: itemId) ?? ""
            isTitleFocused = true
            guard !field.text.isEmpty else { return }
            // A field selects its text as it takes the focus; typing goes on behind what is there.
            DispatchQueue.main.async {
                (window()?.firstResponder as? NSTextView)?.moveToEndOfDocument(nil)
            }
        }
        .onDisappear {
            onLeave()
            focus.onLeaveUp = nil
        }
        .onChange(of: isSubpage && !face.readOnly, initial: true) { takeCaretFromNote() }
        .onChange(of: face.title) { _, next in field.show(next, isEditing: isTitleFocused) }
    }

    private var isSubpage: Bool { !face.path.isEmpty }

    /// Lets the caret go from the first line of the note up to the field, which only a subpage has.
    private func takeCaretFromNote() {
        guard isSubpage, !face.readOnly else { return focus.onLeaveUp = nil }
        // Only the focus of the field: the header itself holds `focus` and the editor.
        let titleFocus = $isTitleFocused
        focus.onLeaveUp = { titleFocus.wrappedValue = true }
    }

    private func leaveTitle() -> KeyPress.Result {
        onLeave()
        focus.begin()
        return .handled
    }
}

/// "Edited 5 minutes ago · 120 words".
enum NoteMeta {

    static func line(wordCount: Int, lastEditedAt: String?) -> String {
        let words = String(format: String(localized: "notes.meta.words", bundle: .module), locale: .current, wordCount)
        guard let edited = lastEditedAt.flatMap(date) else { return words }
        let format = String(localized: "notes.meta.edited", bundle: .module)
        return String(format: format, locale: .current, relative(edited), words)
    }

    private static func date(_ iso: String) -> Date? {
        (try? Date(iso, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)))
            ?? (try? Date(iso, strategy: .iso8601))
    }

    /// "just now" within a minute, otherwise as the system says how long ago something was.
    private static func relative(_ date: Date) -> String {
        if abs(date.timeIntervalSinceNow) < 60 { return String(localized: "notes.meta.justNow", bundle: .module) }
        let style = Date.RelativeFormatStyle(presentation: .named)
        return date.formatted(style)
    }
}
