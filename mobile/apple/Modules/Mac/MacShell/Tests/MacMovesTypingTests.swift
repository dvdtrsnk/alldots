import AppKit
import CoreKit
import DesignSystem
import MacKit
@testable import MacShell
import SwiftUI
import XCTest

/// Where the typed text goes when a page somebody types in moves or is lost, in a window that shows it.
@MainActor
final class MacMovesTypingTests: MacFollowTestCase {

    private var own: [ScriptedNoteEditorScreenModel] = []
    private var ofSpace: [ScriptedNoteEditorScreenModel] = []
    private let window = StubWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1500, height: 800), styleMask: [.titled, .fullSizeContentView],
        backing: .buffered, defer: false
    )

    override var areas: [any MacAreaPages.Type] { [NotePages.self] }

    override func setUp() async throws {
        try await super.setUp()
        models.noteEditor = { [unowned self] _ in
            own.append(ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .content, maxIndent: 5)))
            return own[own.count - 1]
        }
        models.space = { [unowned self] spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.noteEditor = { [unowned self] _ in
                ofSpace.append(ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .content, maxIndent: 5)))
                return ofSpace[ofSpace.count - 1]
            }
            return space
        }
    }

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
        try await super.tearDown()
    }

    func testTheTypedPageStaysUntilItLosesTheKeyboardWhileTheOthersMoveAtOnce() async throws {
        let model = try await show(.note(itemId: "n"))
        let other = makeWindow(.note(itemId: "n"))
        let page = model.current
        let field = try await type("Trip")

        moved("n", nil, "s")
        try await wait { other.current.destination == .note(itemId: "n", spaceId: "s") }
        try await passes()

        XCTAssertIdentical(model.current, page)
        XCTAssertEqual(field.stringValue, "Trip")
        XCTAssertEqual(ofSpace.count, 0)
        window.makeFirstResponder(nil)
        try await wait { model.current.destination == .note(itemId: "n", spaceId: "s") && !ofSpace.isEmpty }
        XCTAssertEqual(own.first?.actions, [.setTitle("Trip")])
        XCTAssertEqual(ofSpace.flatMap(\.actions), [])
    }

    func testAPageThatIsLostWhileTypedInSendsItsTextAsItGoes() async throws {
        let model = try await show(.note(itemId: "n", spaceId: "s"))
        try await type("Trip")

        lost.send("s")
        try await wait { model.current.destination == .start }
        try await passes()

        XCTAssertEqual(ofSpace.first?.actions, [.setTitle("Trip")])
        XCTAssertEqual(own.flatMap(\.actions), [])
    }

    // MARK: - Showing
    private func show(_ destination: MacDestination) async throws -> MacWindowModel {
        let model = makeWindow(destination)
        model.nativeWindow = { [weak window] in window }
        window.isReleasedWhenClosed = false
        let controller = NSHostingController(rootView: MacShellView(window: model, shell: shell))
        controller.sizingOptions = []
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1500, height: 800))
        window.orderFrontRegardless()
        try await passes()
        return model
    }

    @discardableResult
    private func type(_ text: String) async throws -> NSTextField {
        var found: NSTextField?
        try await wait {
            var waiting = window.contentView.map { [$0] } ?? []
            while let view = waiting.popLast(), found == nil {
                if let field = view as? NSTextField, field.placeholderString == NotePages.placeholder { found = field }
                waiting += view.subviews
            }
            return found != nil
        }
        let field = try XCTUnwrap(found)
        window.makeFirstResponder(field)
        try XCTUnwrap(field.currentEditor() as? NSTextView)
            .insertText(text, replacementRange: NSRange(location: NSNotFound, length: 0))
        try await passes()
        return field
    }
}

/// A page of notes as small as it can be: it holds its screen while it is typed in and sends the text to the model of
/// its tenant when it loses the keyboard or goes.
private enum NotePages: MacAreaPages {

    static let placeholder = "typed note"

    static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        if case .note = destination { AnyView(NotePage()) } else { nil }
    }
}

private struct NotePage: View {

    @Environment(\.contentModels)
    private var models

    var body: some View {
        if let models {
            NoteField { models.makeNoteEditor(source: .page(itemId: "n", titleEditable: true)) }
        }
    }
}

private struct NoteField: View {

    @StateObject private var holder: Holder
    @State private var text = ""
    @FocusState private var isFocused: Bool

    init(model: @escaping @MainActor () -> any NoteEditorScreenModel) {
        _holder = StateObject(wrappedValue: Holder(model: model()))
    }

    var body: some View {
        TextField(NotePages.placeholder, text: $text)
            .focused($isFocused)
            .holdsScreen(isFocused)
            .onChange(of: isFocused) { _, isFocused in
                if !isFocused { send() }
            }
            .onDisappear(perform: send)
    }

    private func send() {
        guard !text.isEmpty, text != holder.sent else { return }
        holder.sent = text
        holder.model.send(.setTitle(text))
    }

    @MainActor
    private final class Holder: ObservableObject {

        let model: any NoteEditorScreenModel
        var sent = ""

        init(model: any NoteEditorScreenModel) {
            self.model = model
        }
    }
}
