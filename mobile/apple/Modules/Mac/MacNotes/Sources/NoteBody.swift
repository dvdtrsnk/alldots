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
        @ViewBuilder content: @escaping (NoteEditor) -> Content
    ) {
        _editor = StateObject(wrappedValue: NoteEditor(model: model()))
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
    private let onTextChanged: @MainActor (String) -> Void
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macTextScale)
    private var scale
    @Environment(\.macPageIsActive)
    private var isActive
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - Init
    init(
        editor: NoteEditor,
        source: NoteEditorSource,
        configuration: NoteConfiguration,
        focus: MacNoteFocus?,
        text: String? = nil,
        onTextChanged: @escaping @MainActor (String) -> Void = { _ in }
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
            .observing(editor.store, onEffect: { handle($0) })
            .onAppear { focus?.editor = editor }
            .onDisappear {
                editor.send(.flush)
                handOver()
            }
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
        if case .text = source {} else { options.offersSubpages = true }
        options.onFocus = { [weak focus] isEditing in
            if focus?.isEditing != isEditing { focus?.isEditing = isEditing }
        }
        options.onLeaveUp = focus?.onLeaveUp
        return options
    }

    /// The view's own observation ends with it; the text its owner has to save last is handed over all the same.
    func handOver() {
        guard case .text = source else { return }
        let observing = Task { [store = editor.store, onTextChanged] in
            await store.observe { effect in
                if case .textChanged(let markdown) = effect { onTextChanged(markdown) }
            }
        }
        Task {
            try? await Task.sleep(for: .seconds(1))
            observing.cancel()
        }
    }

    func handle(_ effect: NoteEditorEffect) {
        switch effect {
        case .openPage(let pageId, _, let focusTitle):
            let name = configuration.title ?? editor.face.title
            navigator.follow(
                .note(itemId: pageId, trail: configuration.trail + [name], focusTitle: focusTitle),
                plain: focusTitle ? .current : nil
            )
        case .pendingMark(let mark): editor.pend(mark)
        case .textChanged(let markdown): onTextChanged(markdown)
        case .close:
            if placement != .embedded { navigator.leave() }
        }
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
    func makeNSView(context: Context) -> NoteContainerView {
        editor.apply(options, navigator: navigator)
        return editor.container
    }

    func updateNSView(_ view: NoteContainerView, context: Context) {
        editor.apply(options, navigator: navigator)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NoteContainerView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > options.gutter else { return nil }
        return CGSize(width: width, height: max(nsView.textView.height(forWidth: width) + Self.space, minHeight))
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
                .buttonStyle(.macIcon)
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
