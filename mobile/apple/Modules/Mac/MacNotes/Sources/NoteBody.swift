import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Keeps the editor of a note for as long as SwiftUI keeps the view.
struct NoteHost<Content: View>: View {

    // MARK: - Dependencies
    @StateObject private var editor: NoteEditor
    private let content: (NoteEditor) -> Content

    // MARK: - Init
    init(
        model: @escaping @MainActor () -> any NoteEditorScreenModel,
        readOnly: Bool = false,
        @ViewBuilder content: @escaping (NoteEditor) -> Content
    ) {
        _editor = StateObject(wrappedValue: NoteEditor(model: model(), readOnly: readOnly))
        self.content = content
    }

    // MARK: - Body
    var body: some View { content(editor) }
}

/// The blocks of one note, or what stands for them while they load and when they failed to.
struct NoteBody: View {

    // MARK: - Dependencies
    @ObservedObject private var editor: NoteEditor
    private let source: NoteEditorSource
    private let configuration: NoteConfiguration
    private let focus: MacNoteFocus?
    private let text: String?
    private let onTextChanged: @MainActor (String, String?) -> Void
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macTextScale)
    private var scale
    @Environment(\.macPageIsActive)
    private var isActive
    @Environment(\.macPagePlacement)
    private var placement
    @Environment(\.macPageContext)
    private var context

    // MARK: - Init
    init(
        editor: NoteEditor,
        source: NoteEditorSource,
        configuration: NoteConfiguration,
        focus: MacNoteFocus?,
        text: String? = nil,
        onTextChanged: @escaping @MainActor (String, String?) -> Void = { _, _ in }
    ) {
        self.editor = editor
        self.source = source
        self.configuration = configuration
        self.focus = focus
        self.text = text
        self.onTextChanged = onTextChanged
    }

    // MARK: - Body
    var body: some View {
        content
            .modifier(NoteHold(editor: editor, store: editor.store))
            .observing(editor.store) { effect in
                // An effect can come before the text shows, as when the page is gone. Once it shows, it takes every
                // change of the options itself; the ones here are of the first time this view was made.
                if !editor.hasOptions { editor.apply(options, navigator: navigator) }
                editor.handle(effect)
            }
            .onAppear {
                focus?.editor = editor
                // A link to an item opens its page in the window; any other one is the system's.
                editor.openURL = { [navigator] url in
                    if let itemId = ItemLink.itemId(of: url) {
                        navigator.visit(.item(id: itemId, databaseKey: nil))
                    } else {
                        NSWorkspace.shared.open(url)
                    }
                }
            }
            .onDisappear { finish() }
            .onChange(of: text) { _, text in
                if let text { editor.send(.showText(text)) }
            }
            // A page behind another tab stays mounted: it reads what changed meanwhile, and what was typed is written
            // before another page is read.
            .onChange(of: isActive) { _, isActive in editor.send(isActive ? .refresh : .flush) }
    }
}

// MARK: - Subviews
private extension NoteBody {

    @ViewBuilder var content: some View {
        switch editor.face.phase {
        case .loading:
            MacStatusView(.loading).frame(height: max(configuration.minHeight, 60))
        case .failure(let failure) where Self.isGone(failure, on: context?.destination):
            MacStatusView(.empty(
                title: Text("notes.gone.title", bundle: .module),
                message: Text("notes.gone.message", bundle: .module),
                symbol: "person.2.slash"
            ))
            .frame(height: max(configuration.minHeight, 170))
        case .failure(let failure):
            MacStatusView(.failure(failure, retry: { editor.send(.retry) }))
                .frame(height: max(configuration.minHeight, 170))
        case .content:
            VStack(alignment: .leading, spacing: 8) {
                if let problem = editor.face.problem {
                    NoteProblemBanner(problem: problem) { editor.send(.dismissProblem) }
                }
                NoteTextArea(
                    editor: editor,
                    options: options,
                    navigator: navigator,
                    minHeight: configuration.minHeight,
                    layoutChanges: editor.layoutChanges
                )
                .padding(.leading, -options.gutter)
            }
        }
    }

    var options: NoteEditorOptions {
        var options = NoteEditorOptions()
        options.bodySize = configuration.bodySize
        options.scale = scale
        options.gutter = configuration.showsHandles ? NoteBlockHandle.width : 0
        options.placeholder = configuration.placeholder
        options.noteId = NoteIdentity(source).clipId
        options.spaceId = context?.destination.spaceId
        if case .text = source { options.keepsText = true } else { options.offersSubpages = true }
        options.isEmbedded = placement == .embedded
        options.title = configuration.title
        options.trail = configuration.trail
        options.onFocus = { [weak focus] isEditing in
            if focus?.isEditing != isEditing { focus?.isEditing = isEditing }
        }
        options.onTextChanged = onTextChanged
        options.onLeaveUp = { [weak focus] in
            guard let leave = focus?.onLeaveUp else { return false }
            leave()
            return true
        }
        return options
    }

    /// Writes what is still being typed. A note kept as text hands it to its owner, for which the editor is listened to
    /// a moment longer: the observation of the view ended with the view.
    func finish() {
        editor.send(.flush)
        guard case .text = source else { return }
        Task { [editor] in
            let listening = Task {
                await editor.store.observe { if case .textChanged = $0 { editor.handle($0) } }
            }
            try? await Task.sleep(for: .seconds(1))
            listening.cancel()
        }
    }
}

/// Keeps the page of a note as it is while the note has the caret or its text is not saved yet.
private struct NoteHold: ViewModifier {

    // MARK: - Dependencies
    @ObservedObject var editor: NoteEditor
    /// Observed here for `saving`, which the editor does not publish.
    @ObservedObject var store: ScreenStore<NoteEditorState, NoteEditorAction, NoteEditorEffect>

    // MARK: - Body
    func body(content: Content) -> some View {
        content.holdsScreen(editor.isFocused || store.state.saving || editor.isRenaming)
    }
}

/// The text view of an editor in SwiftUI's layout: as wide as it is offered and as tall as the note.
struct NoteTextArea: NSViewRepresentable {

    // MARK: - Dependencies
    let editor: NoteEditor
    let options: NoteEditorOptions
    let navigator: MacNavigator
    let minHeight: CGFloat
    /// Changes with the height of the content, so that SwiftUI measures the view again.
    let layoutChanges: Int

    /// The space under the last block, where a click writes on.
    private static let space: CGFloat = 24

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> NoteTextView {
        editor.apply(options, navigator: navigator)
        return editor.textView
    }

    func updateNSView(_ view: NoteTextView, context: Context) {
        editor.apply(options, navigator: navigator)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NoteTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > options.gutter else { return nil }
        return CGSize(width: width, height: max(nsView.height(forWidth: width) + Self.space, minHeight))
    }
}

/// A notice above the blocks: the page changed elsewhere and was read again, or a write failed.
struct NoteProblemBanner: View {

    // MARK: - Dependencies
    let problem: NoteEditorProblem
    let onDismiss: () -> Void

    // MARK: - Body
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: symbol).foregroundStyle(.secondary).accessibilityHidden(true)
            Text(verbatim: message).frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onDismiss) { Image(systemName: "xmark") }
                .macButton(.icon)
                .macHelp(Text("notes.problem.dismiss", bundle: .module))
                .accessibilityIdentifier(MacNotesIdentifiers.problemDismiss)
        }
        .font(MacTypography.body)
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .padding(.vertical, 5)
        .background(Color.primary.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.medium))
    }

    private var symbol: String {
        switch problem {
        case .reloaded: "arrow.triangle.2.circlepath"
        case .failed: "exclamationmark.triangle"
        }
    }

    private var message: String {
        switch problem {
        case .reloaded: String(localized: "notes.problem.reloaded", bundle: .module)
        case .failed(let kind): kind.macMessage
        }
    }
}

// MARK: - Gone
extension NoteBody {

    /// Whether the page of a note of a shared project is not there: it was deleted, or the project is no longer
    /// shared with the person.
    static func isGone(_ failure: FailureKind?, on destination: MacDestination?) -> Bool {
        guard case .note(_, _, _, .some) = destination else { return false }
        return failure == .notFound
    }
}
