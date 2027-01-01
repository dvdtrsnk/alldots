import AppKit
import CoreKit
import MacKit
@testable import MacNotes
import SwiftUI
import XCTest

/// The editor and the page around it: what the shared model asks for, titles, and the end of both.
@MainActor
final class NoteEditorPageTests: XCTestCase {

    // MARK: - Helpers
    let line = NoteEditorBlock(id: "a", type: .text)

    func model(
        _ blocks: [NoteEditorBlock], change: (inout NoteEditorState) -> Void = { _ in }
    ) -> ScriptedNoteEditorScreenModel {
        var state = NoteEditorState(phase: .content, title: "Plan", blocks: blocks, maxIndent: 5)
        change(&state)
        return ScriptedNoteEditorScreenModel(state: state)
    }

    /// Publishes `change` and has the editor take it.
    private func publish(
        _ model: ScriptedNoteEditorScreenModel, to note: NoteEditorFixture, _ change: (inout NoteEditorState) -> Void
    ) {
        var state = model.state
        change(&state)
        model.publish(state)
        note.editor.store.sendNow(.refresh)
    }

    func testReadOnlyNoteRefusesTypingAndDrops() {
        let model = model([line]) { $0.readOnly = true }
        let note = NoteEditorFixture(model: model)
        XCTAssertFalse(note.view.isEditable)
        let drag = ScriptedDrag(note.view, .copy, at: .zero)
        drag.draggingPasteboard.setString("Dropped", forType: .string)
        XCTAssertFalse(note.editor.drop(drag))
        XCTAssertTrue(model.actions.isEmpty)
    }

    // MARK: - Effects
    func testAnEffectIsDoneByThePageAroundTheNote() {
        let note = NoteEditorFixture("one")
        let shell = RecordingMacNavigator()
        var options = NoteEditorOptions()
        var texts: [[String?]] = []
        options.trail = ["Home"]
        options.onTextChanged = { texts.append([$0, $1]) }
        note.editor.apply(options, navigator: shell.navigator)
        note.editor.handle(.openPage(pageId: "p", title: "Trip", focusTitle: false))
        note.editor.handle(.textChanged("two"))
        note.editor.handle(.textChanged("three", shown: "one"))
        note.editor.handle(.close)
        options.isEmbedded = true
        options.title = "Day"
        note.editor.apply(options, navigator: shell.navigator)
        note.editor.handle(.close)
        note.editor.handle(.openPage(pageId: "q", title: "", focusTitle: true))
        XCTAssertEqual(texts, [["two", nil], ["three", "one"]])
        XCTAssertEqual(shell.calls, [
            .open(.note(itemId: "p", trail: ["Home", ""], focusTitle: false), .current),
            .leave,
            .open(.note(itemId: "q", trail: ["Home", "Day"], focusTitle: true), .current)
        ])
        note.place(0, 3)
        note.editor.handle(.pendingMark(.bold))
        note.type("!")
        XCTAssertEqual(note.editor.state.blocks[0].runs, [NoteEditorRun("one"), NoteEditorRun("!", bold: true)])
    }

    // MARK: - New subpages
    func testWhatIsTypedWhileASubpageIsMadeIsItsTitle() {
        let model = model([line])
        let note = NoteEditorFixture(model: model)
        publish(model, to: note) { $0.working = true }
        note.editor.typedAhead = NoteTypedAhead(blockId: "a")
        note.type("Tript")
        note.press(#selector(NSResponder.deleteBackward(_:)))
        XCTAssertEqual(note.editor.typedAhead?.text, "Trip")
        publish(model, to: note) {
            $0.working = false
            $0.blocks[0].type = .page
        }
        note.editor.handle(.openPage(pageId: "new", title: "", focusTitle: true))
        XCTAssertEqual(NoteTitleStart.typed.removeValue(forKey: "new"), "Trip")
        XCTAssertNil(note.editor.typedAhead)
    }

    func testWhatWasTypedForASubpageThatWasNotMadeGoesIntoTheLine() async throws {
        let model = model([line])
        let note = NoteEditorFixture(model: model)
        publish(model, to: note) { $0.working = true }
        note.editor.typedAhead = NoteTypedAhead(blockId: "a")
        note.type("Trip")
        publish(model, to: note) {
            $0.working = false
            $0.problem = .failed(.unavailable)
        }
        XCTAssertNil(note.editor.typedAhead)
        let start = NoteEditorCaret(blockId: "a", offset: 0)
        let typed = NoteEditorAction.typing(.replaceRange(
            start: start, end: start, blocks: [NoteFragment.block(.text, [NoteEditorRun("Trip")])]
        ))
        for _ in 0..<100 where model.actions.last != typed { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(model.actions.last, typed)
    }

    func testWhatWasTypedForASubpageWhoseLineIsGoneIsForgotten() {
        let model = model([line, NoteEditorBlock(id: "b", type: .text)])
        let note = NoteEditorFixture(model: model)
        publish(model, to: note) { $0.working = true }
        note.editor.typedAhead = NoteTypedAhead(blockId: "a")
        note.type("Trip")
        publish(model, to: note) {
            $0.working = false
            $0.blocks.removeFirst()
        }
        XCTAssertNil(note.editor.typedAhead)
    }

    func testANoteThatMakesNoSubpageWaitsForNoTitle() {
        let model = model([line])
        let note = NoteEditorFixture(model: model)
        note.editor.makeSubpage("a")
        XCTAssertNil(note.editor.typedAhead)
        publish(model, to: note) { $0.working = true }
        let sent = model.actions.count
        note.editor.makeSubpage("a")
        XCTAssertEqual(model.actions.count, sent)
    }

    // MARK: - Titles
    func testOnlyATypedTitleIsADraftAndGivesWayToANewerOneOnceItIsTheSame() {
        var field = NoteTitleField()
        field.show("Plan", isEditing: false)
        XCTAssertNil(field.draft)
        field.show("From the phone", isEditing: true)
        XCTAssertEqual(field.text, "From the phone")
        XCTAssertNil(field.draft)
        field.text = "Typed\nhere"
        XCTAssertEqual(field.draft, "Typed here")
        field.show("Newer", isEditing: true)
        XCTAssertEqual(field.draft, "Typed here")
        field.show("Typed here", isEditing: true)
        XCTAssertNil(field.draft)
    }

    func testARenameIsWaitedForUntilThePageHasAnyOtherTitle() {
        let path = [NoteEditorPathStep(itemId: "p", title: "Plan", databaseKey: "pages")]
        let model = model([line]) { $0.path = path }
        let note = NoteEditorFixture(model: model)
        note.editor.titleDraft = "Trip"
        note.editor.rename()
        XCTAssertEqual(model.actions.last, .setTitle("Trip"))
        XCTAssertTrue(note.editor.isRenaming)
        publish(model, to: note) { $0.path[0].title = "Trip" }
        XCTAssertFalse(note.editor.isRenaming)
        publish(model, to: note) { $0.path[0].title = "Plan" }
        XCTAssertFalse(note.editor.isRenaming, "Named elsewhere since")
    }

    func testATitleTypedWhileThePageIsRenamedElsewhereNamesTheOneItWasTypedOver() {
        let model = model([line]) {
            $0.path = [NoteEditorPathStep(itemId: "p", title: "Plan", databaseKey: "pages")]
        }
        let note = NoteEditorFixture(model: model)
        note.editor.titleDraft = "Tr"
        publish(model, to: note) { $0.path[0].title = "Eva's" }
        note.editor.titleDraft = "Trip"
        note.editor.rename()
        XCTAssertEqual(model.actions.last, .setTitle("Trip", shown: "Plan"))

        // The next one is typed over the title just sent, which the page does not have yet.
        note.editor.titleDraft = "Trip to Brno"
        publish(model, to: note) { $0.path[0].title = "Trip" }
        note.editor.rename()
        XCTAssertEqual(model.actions.last, .setTitle("Trip to Brno"))
    }

    // MARK: - Ending
    /// Not `async`: as when the app ends, the main queue is free to run while the editor waits.
    func testTheOwnerOfANoteGetsTheLastTextBeforeTheAppEnds() {
        let note = NoteEditorFixture("one")
        var texts: [String] = []
        var options = NoteEditorOptions()
        options.keepsText = true
        options.onTextChanged = { text, _ in texts.append(text) }
        note.editor.apply(options, navigator: note.editor.navigator)
        let observing = Task { [editor = note.editor] in await editor.store.observe { editor.handle($0) } }
        defer { observing.cancel() }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
        note.place(0, 3)
        note.type(" two")
        note.editor.finishWriting()
        XCTAssertEqual(texts, ["one two"])
    }

    func testAClosedPageLetsItsEditorGo() async throws {
        weak var released: ScriptedNoteEditorScreenModel?
        let models = ScriptedScreenModelFactory()
        models.noteEditor = { [line] _ in
            let state = NoteEditorState(
                phase: .content,
                blocks: [line],
                maxIndent: 5,
                path: [NoteEditorPathStep(itemId: "p", title: "Plan", databaseKey: "pages")]
            )
            let model = ScriptedNoteEditorScreenModel(state: state)
            released = model
            return model
        }
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 500),
            styleMask: .titled,
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: MacNotePage(itemId: "p", focusTitle: false, models: models))
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertNotNil(released)
        window.contentView = nil
        for _ in 0..<200 where released != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(released)
    }

    // MARK: - Empty notes
    func testPastingIntoANoteThatShowsNoBlocksDoesNothing() {
        let model = ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .loading, maxIndent: 5))
        let note = NoteEditorFixture(model: model)
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.setString("text", forType: .string)
        for isPlain in [true, false] { note.editor.paste(from: pasteboard, isPlain: isPlain) }
        XCTAssertEqual(model.actions, [])
    }

    // MARK: - Reading again
    func testAPageThatChangedElsewhereEndsEditingAndAnEditOfItsOwnDoesNot() async throws {
        let model = model([line])
        let note = NoteEditorFixture(model: model)
        let window = try XCTUnwrap(note.view.window)
        note.editor.blockSelection = NoteBlockSelection("a")
        publish(model, to: note) {
            $0.problem = .reloaded
            $0.caretRequest += 1
        }
        for _ in 0..<100 where note.editor.isFocused { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(note.editor.isFocused)
        XCTAssertNil(note.editor.blockSelection)
        XCTAssertFalse(window.firstResponder === note.view)

        let edited = NoteEditorFixture("one\ntwo")
        edited.place(1, 0)
        edited.editor.delete([edited.editor.state.blocks[1].id])
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(edited.editor.isFocused)
    }

    // MARK: - Under the title
    func testTheLineUnderTheTitleSaysWhenThePageWasEdited() {
        let now = Date.now
        let instant = { (ago: TimeInterval, fraction: Bool) in
            (now - ago).formatted(.iso8601.year().month().day().time(includingFractionalSeconds: fraction))
        }
        let words = NoteMeta.line(wordCount: 3, lastEditedAt: nil)
        XCTAssertEqual(words, "3 words")
        XCTAssertEqual(NoteMeta.line(wordCount: 3, lastEditedAt: "yesterday"), words)
        for fraction in [true, false] {
            XCTAssertEqual(
                NoteMeta.line(wordCount: 3, lastEditedAt: instant(5, fraction)), "Edited just now · 3 words"
            )
            XCTAssertEqual(
                NoteMeta.line(wordCount: 3, lastEditedAt: instant(7_260, fraction)), "Edited 2 hours ago · 3 words"
            )
        }
    }
}

// MARK: - Subpages of a shared note
extension NoteEditorPageTests {

    func testASubpageOfASharedNoteCarriesNoNamesOfThePagesAboveIt() {
        let note = NoteEditorFixture("one")
        let shell = RecordingMacNavigator()
        var options = NoteEditorOptions()
        options.trail = ["Home"]
        options.title = "Day"
        for spaceId in ["s", nil] {
            options.spaceId = spaceId
            note.editor.apply(options, navigator: shell.navigator)
            note.editor.handle(.openPage(pageId: "p", title: "Trip", focusTitle: false))
        }
        XCTAssertEqual(shell.calls, [
            .open(.note(itemId: "p", spaceId: "s"), .current),
            .open(.note(itemId: "p", trail: ["Home", "Day"]), .current)
        ])
    }
}

// MARK: - New subpages of a page read anew
extension NoteEditorPageTests {

    func testWhatIsTypedIsTheTitleWhenThePageReadAnewShowsBeforeTheSubpageOpens() {
        let old = NoteEditorBlock(id: "p", type: .page, pageId: "old")
        let model = model([old, line])
        let note = NoteEditorFixture(model: model)
        publish(model, to: note) { $0.working = true }
        note.editor.typedAhead = NoteTypedAhead(blockId: "a", pageIds: ["old"])
        note.type("Trip")
        publish(model, to: note) {
            $0.working = false
            // The page also got a line from another device, so the place of the subpage tells nothing.
            $0.blocks = [
                NoteEditorBlock(id: "n0", type: .page, pageId: "old"), NoteEditorBlock(id: "n1", type: .text),
                NoteEditorBlock(id: "n2", type: .page, pageId: "new")
            ]
        }
        note.editor.handle(.openPage(pageId: "new", title: "", focusTitle: true))
        XCTAssertEqual(NoteTitleStart.typed.removeValue(forKey: "new"), "Trip")
    }

    func testWhatWasTypedGoesIntoTheLineOfAPageReadAnewWithoutTheSubpage() async throws {
        let old = NoteEditorBlock(id: "p", type: .page, pageId: "old")
        let model = model([old, line])
        let note = NoteEditorFixture(model: model)
        publish(model, to: note) { $0.working = true }
        note.editor.typedAhead = NoteTypedAhead(blockId: "a", pageIds: ["old"])
        note.type("Trip")
        // The page is read anew first, and the making ends after it.
        publish(model, to: note) {
            $0.blocks = [
                NoteEditorBlock(id: "n0", type: .page, pageId: "old"), NoteEditorBlock(id: "n1", type: .text)
            ]
        }
        publish(model, to: note) {
            $0.working = false
            $0.problem = .reloaded
        }
        XCTAssertNil(note.editor.typedAhead)
        let start = NoteEditorCaret(blockId: "n1", offset: 0)
        let typed = NoteEditorAction.typing(.replaceRange(
            start: start, end: start, blocks: [NoteFragment.block(.text, [NoteEditorRun("Trip")])]
        ))
        for _ in 0..<100 where model.actions.last != typed { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(model.actions.last, typed)
    }
}
