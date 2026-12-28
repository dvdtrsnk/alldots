import AppKit
import CoreKit
import MacKit
import XCTest

@testable import MacTasks

/// When a typed text reaches the shared model and what becomes of it while the model asks whom it is for.
@MainActor
final class ItemDetailsSessionTests: XCTestCase {

    // MARK: - Properties
    private let model = AskingScreenModel(
        state: ItemDetailsState(phase: .content, kind: .event, title: "Old", place: "Office")
    )

    private func session(answering scope: CalendarChangeScope? = nil) -> ItemDetailsSession {
        ItemDetailsSession(model) { _ in scope }
    }

    private func settle() async {
        for _ in 0..<20 { await Task.yield() }
    }

    // MARK: - Fields
    func testATypedTextIsSentWhenItsFieldIsLeft() {
        let session = session()
        session.type("New", into: .title)
        XCTAssertEqual(session.text(.title), "New")
        XCTAssertEqual(model.actions, [])
        session.leave(.title)
        XCTAssertEqual(model.actions, [.setTitle("New")])
    }

    func testATextTypedWhileTheItemWasChangedElsewhereSaysWhatItsFieldShowed() {
        let model = ScriptedItemDetailsScreenModel(
            state: ItemDetailsState(phase: .content, kind: .event, title: "Old", place: "Office")
        )
        let session = ItemDetailsSession(model) { _ in nil }
        session.type("Ne", into: .title)
        session.type("Home", into: .place)
        model.publish(ItemDetailsState(phase: .content, kind: .event, title: "Elsewhere", place: "Office"))
        session.type("New", into: .title)
        session.leave(.title)
        session.leave(.place)
        XCTAssertEqual(model.actions, [.setTitle("New", shown: "Old"), .setPlace("Home")])
    }

    func testAPrivateNoteIsSentWhenItIsLeft() {
        let session = session()
        session.type("Bring paint", into: .privateNote)
        XCTAssertEqual(model.actions, [])
        session.leave(.privateNote)
        XCTAssertEqual(model.actions, [.setPrivateNote("Bring paint")])
    }

    func testAnUnchangedAndACancelledTextAreNotSent() {
        let session = session()
        session.type("Old", into: .title)
        session.leave(.title)
        session.type("New", into: .title)
        session.cancel(.title)
        session.leave(.title)
        XCTAssertEqual(model.actions, [])
        XCTAssertEqual(session.text(.title), "Old")
    }

    func testAChangeClosesTheNoticeOfAnEarlierOneAndAReadDoesNot() {
        let state = ItemDetailsState(phase: .content, kind: .event, notice: Failed(kind: .rejected))
        let failed = AskingScreenModel(state: state)
        let session = ItemDetailsSession(failed) { _ in nil }
        session.send(.loadChoices)
        session.send(.setFlagged(true))
        XCTAssertEqual(failed.actions, [.loadChoices, .dismissNotice, .setFlagged(true)])
    }

    func testLeavingTheDetailsSendsEveryTypedText() {
        let session = session()
        session.type("New", into: .title)
        session.type("Home", into: .place)
        session.finish()
        XCTAssertEqual(model.actions, [.setTitle("New"), .setPlace("Home")])
    }

    func testNothingIsWrittenToADeletedItem() {
        let session = session()
        session.type("New", into: .title)
        session.discard()
        session.leave(.title)
        session.write(note: "Late")
        session.finish()
        session.save()
        XCTAssertEqual(model.actions, [])
    }

    func testANoteIsSentAsItIsAndLeavesTheNoticeOfAFailedChange() {
        let state = ItemDetailsState(phase: .content, kind: .event, notice: Failed(kind: .rejected))
        let failed = AskingScreenModel(state: state)
        ItemDetailsSession(failed) { _ in nil }.write(note: "Bring the plans")
        XCTAssertEqual(failed.actions, [.setDescription("Bring the plans")])
    }

    func testANoteTypedOverAnotherOneNamesTheOneThatWasShown() {
        let session = session()
        session.write(note: "New", shown: "Old")
        XCTAssertEqual(model.actions, [.setDescription("New", shown: "Old")])
    }

    func testANoteHandedOverAfterTheDetailsClosedKeepsTheStoreUntilItIsWritten() async throws {
        var session: ItemDetailsSession? = session()
        weak let store = session?.store
        session?.finish()
        model.saves = true
        session?.write(note: "Last words")
        session = nil
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertNotNil(store)
        XCTAssertEqual(model.actions, [.setDescription("Last words")])
        model.answer()
        for _ in 0..<100 where store != nil { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertNil(store)
    }

    func testOnlyARefusedSkipIsExplainedInItsOwnWords() {
        let session = session()
        session.send(.skipOccurrence)
        XCTAssertTrue(session.isSkipping)
        session.send(.loadChoices)
        XCTAssertTrue(session.isSkipping)
        session.send(.setFlagged(true))
        XCTAssertFalse(session.isSkipping)
    }

    // MARK: - Scope
    func testAChangeThatIsHeldBackIsAskedAboutAndApplied() async {
        model.asks = true
        let session = session(answering: .futureEvents)
        session.type("New", into: .title)
        session.leave(.title)
        XCTAssertEqual(session.text(.title), "New")
        await settle()
        XCTAssertEqual(model.actions, [.setTitle("New"), .applyScope(.futureEvents)])
        XCTAssertEqual(session.drafts, [:])
    }

    func testTheQuestionIsAskedOverTheWindowOfTheDetails() async {
        model.asks = true
        let window = NSWindow(contentRect: .zero, styleMask: [], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        var asked: NSWindow?
        let session = ItemDetailsSession(model) {
            asked = $0
            return nil
        }
        session.window = window
        session.type("New", into: .title)
        session.leave(.title)
        await settle()
        XCTAssertIdentical(asked, window)
    }

    func testDetailsLeftWithTheQuestionOpenSendTheOtherTextOnceItIsAnswered() async {
        model.asks = true
        let session = session(answering: .thisEvent)
        session.type("New", into: .title)
        session.type("Home", into: .place)
        session.finish()
        XCTAssertEqual(model.actions, [.setTitle("New")])
        await settle()
        XCTAssertEqual(model.actions, [.setTitle("New"), .applyScope(.thisEvent), .setPlace("Home")])
    }

    func testACancelledQuestionDoesNotKeepTheOtherTextFromBeingSent() async {
        for leaves in [true, false] {
            let model = AskingScreenModel(state: ItemDetailsState(phase: .content, kind: .event, title: "Old"))
            model.asks = true
            let session = ItemDetailsSession(model) { _ in nil }
            session.type("New", into: .title)
            session.type("Home", into: .place)
            if leaves { session.finish() } else { session.save() }
            await settle()
            XCTAssertEqual(model.actions, [.setTitle("New"), .cancelScope, .setPlace("Home")])
            XCTAssertEqual(session.drafts, leaves ? [:] : [.title: "New"])
        }
    }

    func testTheEndOfTheAppSendsEveryTypedTextAndWaitsUntilItIsWritten() async throws {
        model.asks = true
        model.saves = true
        let session = session(answering: .thisEvent)
        session.type("New", into: .title)
        session.type("Home", into: .place)
        session.save()
        XCTAssertTrue(MacPageWork.shared.hasWork)
        await settle()
        XCTAssertEqual(model.actions, [.setTitle("New"), .applyScope(.thisEvent), .setPlace("Home")])
        // The person stayed: what is typed next waits for its field to be left again.
        for _ in 0..<100 where MacPageWork.shared.hasWork { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertFalse(MacPageWork.shared.hasWork)
        await settle()
        session.type("Office", into: .place)
        session.type("Newer", into: .title)
        session.leave(.title)
        await settle()
        XCTAssertFalse(model.actions.contains(.setPlace("Office")))
    }

    func testACancelledQuestionKeepsTheTypedText() async {
        model.asks = true
        let session = session(answering: nil)
        session.type("New", into: .title)
        session.leave(.title)
        await settle()
        XCTAssertEqual(model.actions, [.setTitle("New"), .cancelScope])
        XCTAssertEqual(session.text(.title), "New")
    }
}

/// A model that holds back a change of the title, as the shared one does for an occurrence of a repeating event.
@MainActor
private final class AskingScreenModel: ScreenModel {

    // MARK: - Properties
    private(set) var state: ItemDetailsState
    private(set) var actions: [ItemDetailsAction] = []
    var asks = false
    /// Whether a change of the note stays unanswered until `answer()`.
    var saves = false

    // MARK: - Init
    init(state: ItemDetailsState) {
        self.state = state
    }

    // MARK: - ScreenModel
    func states() -> AsyncStream<ItemDetailsState> { AsyncStream { $0.finish() } }

    func effects() -> AsyncStream<ItemDetailsEffect> { AsyncStream { $0.finish() } }

    func send(_ action: ItemDetailsAction) {
        actions.append(action)
        switch action {
        case .setTitle: state.askingScope = asks
        case .setDescription: state.saving = saves
        case .applyScope, .cancelScope: state.askingScope = false
        default: break
        }
    }

    func answer() { state.saving = false }

    func testClosedDetailsKeepTheStoreWhileAMoveIsMade() async throws {
        var state = ItemDetailsState(phase: .content, kind: .event, title: "Old")
        state.move = ItemMoveView(working: true)
        let model = ScriptedItemDetailsScreenModel(state: state)
        let session = ItemDetailsSession(model) { _ in nil }
        session.finish()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(MacPageWork.shared.hasWork)
        state.move = ItemMoveView()
        for _ in 0..<100 where MacPageWork.shared.hasWork {
            model.publish(state)
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertFalse(MacPageWork.shared.hasWork)
    }
}
