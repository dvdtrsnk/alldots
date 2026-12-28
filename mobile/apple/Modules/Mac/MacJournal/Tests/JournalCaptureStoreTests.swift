import CoreKit
@testable import MacJournal
import MacKit
import XCTest

@MainActor
final class JournalCaptureStoreTests: XCTestCase {

    // MARK: - Properties
    private let file = CaptureFile(filename: "a.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files)
    private var attached: InboxCaptureAction {
        .attach(filename: "a.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files)
    }

    // MARK: - Attaching
    func testAFileIsAttachedAtOnceWhenNothingIsBeingSent() {
        let model = ScriptedInboxCaptureScreenModel(state: InboxCaptureState())
        let draft = JournalCaptureDraft()
        JournalCaptureStore(model).attach(file, holdingIn: draft)
        XCTAssertEqual(model.actions, [attached])
        XCTAssertNil(draft.heldFile)
    }

    func testAFilePickedWhileACaptureIsSentIsAttachedOnceItIsNot() {
        let model = ScriptedInboxCaptureScreenModel(state: InboxCaptureState(sending: true))
        let store = JournalCaptureStore(model)
        let draft = JournalCaptureDraft()
        store.attach(file, holdingIn: draft)
        store.attachHeld(in: draft)
        XCTAssertEqual(model.actions, [])
        model.publish(InboxCaptureState())
        store.attachHeld(in: draft)
        store.attachHeld(in: draft)
        XCTAssertEqual(model.actions, [attached])
        XCTAssertNil(draft.heldFile)
    }

    // MARK: - Text
    func testTheTextOfASentCaptureLeavesTheFieldForTheNextOne() {
        let draft = JournalCaptureDraft()
        draft.text = "milk"
        XCTAssertEqual(draft.submit(), "milk")
        XCTAssertEqual(draft.text, "")
        draft.text = "bread"
        draft.captured()
        XCTAssertEqual(draft.text, "bread")
        draft.refused()
        XCTAssertEqual(draft.text, "bread", "Nothing is being sent any more")
    }

    func testTheTextOfARefusedCaptureComesBackBeforeWhatWasTypedSince() {
        let draft = JournalCaptureDraft()
        draft.text = "milk"
        _ = draft.submit()
        draft.text = "bread"
        draft.refused()
        XCTAssertEqual(draft.text, "milk\nbread")
        draft.refused()
        XCTAssertEqual(draft.text, "milk\nbread", "It comes back once")
    }

    // MARK: - Refusal
    func testAChangeOfACapturedItemSaysWhatItsCardDoes() {
        let messages = [nil, InboxItemRefusal.cardInSpace, .cardEnteringSpace].map {
            InboxItemChangeFailure(kind: .rejected, refusal: $0).message
        }
        XCTAssertEqual(messages.first, FailureKind?.some(.rejected).macMessage)
        XCTAssertEqual(Set(messages).count, 3)
        XCTAssertFalse(messages.contains { $0.hasPrefix("journal.") }, "Every text is in the catalog")
    }

    // MARK: - Writing
    func testAChangeKeepsTheStoreOfAClosedPageUntilItIsWritten() async throws {
        for writing in [InboxCaptureState(sending: true), InboxCaptureState(changing: ["1"])] {
            let model = ScriptedInboxCaptureScreenModel(state: writing)
            var store: JournalCaptureStore? = JournalCaptureStore(model)
            weak var kept = store
            store?.write(.deleteItem(itemId: "1"))
            store = nil
            try await Task.sleep(for: .milliseconds(150))
            XCTAssertNotNil(kept)
            model.publish(InboxCaptureState())
            for _ in 0..<300 where kept != nil { try await Task.sleep(for: .milliseconds(10)) }
            XCTAssertNil(kept)
        }
    }
}
