import AppKit
import CoreKit
import MacKit
import SwiftUI
import XCTest

@testable import MacTasks

/// The page of a task under the description in its details.
@MainActor
final class TaskPageSectionTests: XCTestCase {

    // MARK: - Properties
    private static let description = "The description"
    private static let page = "Created from Inbox"

    private var windows: [NSWindow] = []
    /// The pages asked for, each with the tenant whose models were asked.
    private var asked: [Asked] = []
    /// Whether the editor of a page is told that the person only reads the space.
    private var isReader = false
    /// The note editor made last for a page.
    private var pageModel = TaskPageSectionTests.note(page)

    private struct Asked: Equatable {

        let itemId: String
        let spaceId: String?
    }

    override func tearDown() async throws {
        for window in windows {
            window.contentView = nil
            window.close()
        }
        windows = []
    }

    // MARK: - Where it is
    func testTheDetailsOfATaskShowItsPageInEveryPlace() async throws {
        for placement in [MacPagePlacement.tab, .peek, .embedded] {
            asked = []
            let window = try show(details(storedId: "t1"), placement: placement)
            let page = try await text(Self.page, in: window)
            let description = try await text(Self.description, in: window)
            XCTAssertEqual(asked, [Asked(itemId: "t1", spaceId: nil)], "\(placement)")
            // A window counts its height from the bottom.
            let top = page.convert(page.bounds, to: nil).maxY
            let bottom = description.convert(description.bounds, to: nil).minY
            XCTAssertLessThanOrEqual(top, bottom, "\(placement)")
        }
    }

    func testAnEventAndAnOccurrenceThatIsNotStoredShowNone() async throws {
        let cases: [(ItemKind, String?)] = [(.event, "e1"), (.task, nil)]
        for (kind, storedId) in cases {
            let window = try show(details(kind: kind, storedId: storedId), kind: kind)
            _ = try await text(Self.description, in: window)
            XCTAssertEqual(asked, [], "\(kind)")
            XCTAssertFalse(texts(in: window).contains { $0.string.contains(Self.page) }, "\(kind)")
        }
    }

    func testAnOccurrenceShowsThePageOfTheStoredTaskOnceItIsStored() async throws {
        let model = details(storedId: nil)
        let window = try show(model, itemId: "s1@2026-10-16")
        _ = try await text(Self.description, in: window)
        XCTAssertEqual(asked, [])

        var state = model.state
        state.storedId = "t9"
        model.publish(state)
        _ = try await text(Self.page, in: window)
        XCTAssertEqual(asked, [Asked(itemId: "t9", spaceId: nil)])
    }

    // MARK: - Shared project
    func testThePageOfASharedTaskIsOfItsSpaceAndTakesTypingOnlyFromOneWhoMayWrite() async throws {
        for readOnly in [false, true] {
            asked = []
            isReader = readOnly
            let window = try show(details(storedId: "t1", readOnly: readOnly), spaceId: "s")
            let page = try await text(Self.page, in: window)
            XCTAssertEqual(asked, [Asked(itemId: "t1", spaceId: "s")])
            XCTAssertEqual(page.isEditable, !readOnly)
            XCTAssertEqual(type(into: page), !readOnly)
        }
    }

    func testAPersonWhoBecomesAReaderKeepsTheNoticeOnThePageAndWritesNoMore() async throws {
        let model = details(storedId: "t1")
        let window = try show(model, spaceId: "s")
        let page = try await text(Self.page, in: window)

        var note = pageModel.state
        note.readOnly = true
        note.problem = .failed(.rejected)
        pageModel.publish(note)
        var state = model.state
        state.readOnly = true
        model.publish(state)
        for _ in 0..<300 where page.isEditable { try await Task.sleep(for: .milliseconds(10)) }
        try await Task.sleep(for: .milliseconds(100))

        XCTAssertEqual(asked, [Asked(itemId: "t1", spaceId: "s")], "The editor was made anew")
        let shown = try await text(Self.page, in: window)
        XCTAssertTrue(shown === page)
        XCTAssertFalse(type(into: page))
    }

    /// Types into `page` and tells whether its model got it.
    private func type(into page: NSTextView) -> Bool {
        let before = pageModel.actions.count
        page.window?.makeFirstResponder(page)
        page.insertText("x", replacementRange: NSRange(location: 0, length: 0))
        return pageModel.actions.dropFirst(before).contains { if case .typing = $0 { true } else { false } }
    }
}

// MARK: - Fixtures
private extension TaskPageSectionTests {

    static func note(_ text: String, readOnly: Bool = false) -> ScriptedNoteEditorScreenModel {
        ScriptedNoteEditorScreenModel(state: NoteEditorState(
            phase: .content, blocks: [NoteEditorBlock(id: "a", type: .text, runs: [NoteEditorRun(text)])], maxIndent: 5,
            readOnly: readOnly
        ))
    }

    func details(
        kind: ItemKind = .task, storedId: String?, readOnly: Bool = false
    ) -> ScriptedItemDetailsScreenModel {
        var state = ItemDetailsState(phase: .content, kind: kind, title: "Task", description: Self.description)
        state.storedId = storedId
        state.readOnly = readOnly
        return ScriptedItemDetailsScreenModel(state: state)
    }

    /// The details over `model` in a window.
    func show(
        _ model: ScriptedItemDetailsScreenModel,
        kind: ItemKind = .task,
        itemId: String = "t1",
        spaceId: String? = nil,
        placement: MacPagePlacement = .tab
    ) throws -> NSWindow {
        let models = ScriptedScreenModelFactory()
        models.itemDetails = { _, _ in model }
        models.noteEditor = { [unowned self] in editor($0, spaceId: nil) }
        models.space = { [unowned self] id in
            let space = ScriptedSpaceScreenModelFactory(id)
            space.itemDetails = { _, _ in model }
            space.noteEditor = { [unowned self] in editor($0, spaceId: id) }
            return space
        }
        let view = try XCTUnwrap(
            MacTasksPages.view(for: .item(kind: kind, id: itemId, spaceId: spaceId), models: models)
        )
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 900, height: 900), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: view.environment(\.macPagePlacement, placement))
        window.orderFrontRegardless()
        windows.append(window)
        return window
    }

    func editor(_ source: NoteEditorSource, spaceId: String?) -> any NoteEditorScreenModel {
        guard case .page(let itemId, let titleEditable) = source else { return Self.note(Self.description) }
        XCTAssertFalse(titleEditable)
        asked.append(Asked(itemId: itemId, spaceId: spaceId))
        pageModel = Self.note(Self.page, readOnly: isReader)
        return pageModel
    }

    func texts(in window: NSWindow) -> [NSTextView] {
        var found: [NSTextView] = []
        var waiting = window.contentView.map { [$0] } ?? []
        while let next = waiting.popLast() {
            if let text = next as? NSTextView { found.append(text) }
            waiting += next.subviews
        }
        return found
    }

    /// The note that shows `words`, once it is there.
    func text(_ words: String, in window: NSWindow) async throws -> NSTextView {
        for _ in 0..<300 {
            if let found = texts(in: window).first(where: { $0.string.contains(words) }) { return found }
            try await Task.sleep(for: .milliseconds(10))
        }
        return try XCTUnwrap(nil as NSTextView?, "No note shows \(words)")
    }
}
