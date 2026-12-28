import CoreKit
import MacKit
import SwiftUI

/// A note inside a page: the blocks of `source`, edited in place. The view is as tall as its content, so it belongs
/// into a scroll view of the page around it and never scrolls itself. Its text starts at its leading edge; the handles
/// of the blocks stand in the margin left of it, for which the page leaves `MacNoteView.margin` free.
///
///     MacReadingPage {
///         MacNoteView(source: .page(itemId: id, titleEditable: false), models: models)
///     }
///
/// Another `source` is another note, except for one kept as text (`.text`): there `text` is what its owner holds now,
/// shown in place, and `onTextChanged` gets the Markdown after each pause in typing, for the owner to save. The text of
/// another owner needs a view of another `.id`.
public struct MacNoteView: View {

    /// The free width the handles of the blocks need left of the note.
    public static let margin: CGFloat = 40

    // MARK: - Dependencies
    private let source: NoteEditorSource
    private let models: any ContentScreenModelFactory
    private let text: String?
    private let focus: MacNoteFocus?
    private let readOnly: Bool
    private let configuration: NoteConfiguration
    private let onTextChanged: @MainActor (String, String?) -> Void

    // MARK: - Init
    /// - Parameters:
    ///   - title: What the page around the note is called, in the path of its subpages; nil takes the item's title.
    ///   - trail: The names of the pages above it, outermost first.
    ///   - placeholder: What the empty note says instead of "Start writing…".
    ///   - minHeight: The least height; a click below the last block writes on.
    ///   - bodySize: The size of the text at the actual zoom.
    ///   - showsHandles: Whether a block shows its plus and grip in the margin while the pointer is over it.
    ///   - focus: Tells whether the note is edited, and moves the caret into it.
    ///   - text: What the owner of a note kept as text holds now.
    ///   - readOnly: Lets the note be read and nothing of it changed, whatever the person may do with it elsewhere.
    ///   - onTextChanged: Gets the Markdown of a note kept as text, and the owner's text it was typed over when the
    ///     owner has another one by now.
    public init(
        source: NoteEditorSource,
        models: any ContentScreenModelFactory,
        title: String? = nil,
        trail: [String] = [],
        placeholder: String? = nil,
        minHeight: CGFloat = 0,
        bodySize: CGFloat = MacTypography.readingSize,
        showsHandles: Bool = true,
        focus: MacNoteFocus? = nil,
        text: String? = nil,
        readOnly: Bool = false,
        onTextChanged: @escaping @MainActor (String, String?) -> Void = { _, _ in }
    ) {
        self.readOnly = readOnly
        self.source = source
        self.models = models
        self.text = text
        self.focus = focus
        self.onTextChanged = onTextChanged
        configuration = NoteConfiguration(
            title: title,
            trail: trail,
            placeholder: placeholder,
            minHeight: minHeight,
            bodySize: bodySize,
            showsHandles: showsHandles
        )
    }

    // MARK: - Body
    public var body: some View {
        NoteHost(model: { models.makeNoteEditor(source: source) }, readOnly: readOnly, content: { editor in
            NoteBody(
                editor: editor,
                source: source,
                configuration: configuration,
                focus: focus,
                text: text,
                onTextChanged: onTextChanged
            )
        })
        .id([AnyHashable(NoteIdentity(source)), AnyHashable(readOnly)])
    }
}

/// How a note looks inside its page.
struct NoteConfiguration: Equatable {

    var title: String?
    var trail: [String] = []
    var placeholder: String?
    var minHeight: CGFloat = 0
    var bodySize = MacTypography.readingSize
    var showsHandles = true
}

/// Which note a view shows. A note kept as text stays the same one while its owner's text changes.
enum NoteIdentity: Hashable {

    case item(String)
    case period(JournalPeriodKind, String)
    case text

    init(_ source: NoteEditorSource) {
        self = switch source {
        case .page(let itemId, _): .item(itemId)
        case .journal(let kind, let period): .period(kind, period)
        case .text: .text
        }
    }

    /// The note a copied subpage belongs to; blocks of a note kept as text have none.
    var clipId: String {
        switch self {
        case .item(let id): id
        case .period(let kind, let period): "\(kind)/\(period)"
        case .text: ""
        }
    }
}

/// Lets the page around a note follow and move its caret.
@MainActor
public final class MacNoteFocus: ObservableObject {

    // MARK: - Published Properties
    /// Whether the caret or a selection of blocks is in the note.
    @Published public internal(set) var isEditing = false

    // MARK: - Properties
    /// Runs when the caret leaves the first line upward, for a title above the note.
    public var onLeaveUp: (@MainActor () -> Void)?
    weak var editor: NoteEditor?

    // MARK: - Init
    public init() {}

    // MARK: - Methods
    /// Puts the caret at the start of the note, or at its end.
    public func begin(atEnd: Bool = false) {
        editor?.beginEditing(atEnd: atEnd)
    }

    /// Takes the caret out of the note; what was typed is written.
    public func end() {
        guard isEditing, let view = editor?.textView else { return }
        view.window?.makeFirstResponder(nil)
    }}
