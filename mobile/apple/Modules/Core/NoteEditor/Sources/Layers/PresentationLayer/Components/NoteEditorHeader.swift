import CoreKit
import DesignSystem
import SwiftUI

/// A full page's title, editable when the page allows it, and the meta line under it: when the page was last edited
/// and how many words it has.
struct NoteEditorHeader: View {

    // MARK: - Dependencies
    let state: NoteEditorState
    /// Whether the title can be changed, which also needs the page to allow it.
    var isEditable = true
    /// The titles of the pages above this one, outermost first.
    let trail: [String]
    /// What the meta line says instead while blocks are edited or selected.
    let hint: LocalizedStringKey?
    let focusTitle: Bool
    /// Gets the typed title, and the one it was typed over when the page has another one by now.
    let onRename: (String, String?) -> Void
    /// Return in the title goes to the first block.
    let onFirstBlock: () -> Void

    // MARK: - State
    @State private var title = ""
    @State private var typing = NoteTitleTyping()
    @FocusState private var isTitleFocused: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !trail.isEmpty { breadcrumb }
            if state.titleEditable && isEditable {
                TextField(text: $title) { Text("noteEditor.title.placeholder", bundle: .module) }
                    .font(.largeTitle.bold())
                    .focused($isTitleFocused)
                    .submitLabel(.next)
                    .onSubmit {
                        rename()
                        onFirstBlock()
                    }
                    .onChange(of: isTitleFocused) { _, focused in
                        if focused { typing.begin(title: state.ownTitle) } else { rename() }
                    }
                    .accessibilityIdentifier(NoteEditorIdentifiers.title)
            } else if !state.ownTitle.isEmpty {
                Text(verbatim: state.ownTitle)
                    .font(.largeTitle.bold())
                    .accessibilityAddTraits(.isHeader)
            }
            meta
        }
        .padding(.horizontal, NoteEditorMetrics.editorInset.width)
        .padding(.bottom, Theme.Spacing.small)
        .onAppear {
            title = state.ownTitle
            if focusTitle { isTitleFocused = true }
        }
        // A title that is being typed is not sent yet: the page is not exchanged under it.
        .holdsScreen(isTitleFocused)
        .onChange(of: state.ownTitle) { shown, next in
            title = Self.fieldTitle(title, shown: shown, next: next, isTyping: isTitleFocused)
            typing.pageRenamed(to: next, taken: title == next)
        }
    }
}

// MARK: - Title field
extension NoteEditorHeader {

    /// What the title field holds once the page's title went from `shown` to `next`: a title being typed stays, and
    /// everything else gives way to the page's title, a rename that was refused included.
    static func fieldTitle(_ field: String, shown: String, next: String, isTyping: Bool) -> String {
        isTyping && field != shown ? field : next
    }

    private func rename() {
        let shown = typing.send(title, title: state.ownTitle)
        onRename(title, shown)
    }
}

// MARK: - Subviews
private extension NoteEditorHeader {

    @ViewBuilder var meta: some View {
        Group {
            if let hint { Text(hint, bundle: .module) } else { Text(metaLine) }
        }
        .font(.footnote)
        .foregroundStyle(Theme.Colors.secondaryText)
    }

    /// The pages above this one and this one, as "Notes › Release checklist › …".
    var breadcrumb: some View {
        Text(verbatim: (trail + [title]).map { $0.isEmpty ? "…" : $0 }.joined(separator: " › "))
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
            .lineLimit(1)
            .truncationMode(.head)
            .accessibilityIdentifier(NoteEditorIdentifiers.breadcrumb)
    }

    var metaLine: String {
        let words = String(format: String(localized: "noteEditor.meta.words", bundle: .module), state.wordCount)
        guard let edited = state.lastEditedAt.flatMap(Self.date) else { return words }
        let format = String(localized: "noteEditor.meta.edited", bundle: .module)
        return String(format: format, Self.relative(edited), words)
    }

    static func date(_ iso: String) -> Date? {
        (try? Date(iso, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)))
            ?? (try? Date(iso, strategy: .iso8601))
    }

    /// "just now" within a minute, otherwise as the system says how long ago something was.
    static func relative(_ date: Date) -> String {
        if abs(date.timeIntervalSinceNow) < 60 { return String(localized: "noteEditor.meta.justNow", bundle: .module) }
        return date.formatted(.relative(presentation: .named))
    }
}

/// A notice above the blocks: the page changed elsewhere and was read again, or a write failed.
struct NoteProblemBanner: View {

    // MARK: - Dependencies
    let problem: NoteEditorProblem
    let onDismiss: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.small) {
            Image(systemName: icon).foregroundStyle(Theme.Colors.secondaryText)
            Text(message).font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onDismiss) { Image(systemName: "xmark").font(.footnote.weight(.semibold)) }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("noteEditor.dismiss", bundle: .module))
        }
        .padding(Theme.Spacing.small)
        .background(Theme.Colors.card, in: .rect(cornerRadius: 10))
        .padding(.vertical, 4)
    }
}

// MARK: - Subviews
private extension NoteProblemBanner {

    var icon: String {
        switch problem {
        case .reloaded: "arrow.triangle.2.circlepath"
        case .failed: "exclamationmark.triangle"
        }
    }

    var message: String {
        switch problem {
        case .reloaded: String(localized: "noteEditor.problem.reloaded", bundle: .module)
        case .failed(let kind): FailureKind.message(for: kind)
        }
    }
}

/// The line above the blocks of a page of a shared space that the member can only read.
struct NoteReadOnlyNotice: View {

    // MARK: - Body
    var body: some View {
        Label { Text("noteEditor.readOnly", bundle: .module) } icon: { Image(systemName: "eye") }
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Theme.Spacing.small)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(NoteEditorIdentifiers.readOnlyNotice)
    }
}
