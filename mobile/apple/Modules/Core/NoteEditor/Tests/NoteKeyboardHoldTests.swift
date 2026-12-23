#if canImport(UIKit)
import SwiftUI
import XCTest

@testable import NoteEditor

@MainActor
final class NoteKeyboardHoldTests: XCTestCase {

    private var window: UIWindow?
    private var received: [String] = []

    override func tearDown() async throws {
        window?.isHidden = true
        window = nil
    }

    /// The hidden field of `hold` and a field to type in, both on screen.
    private func fields(_ hold: NoteKeyboardHold) throws -> (hidden: UITextField, editor: UITextView) {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let controller = UIHostingController(rootView: NoteKeyboardHoldField(hold: hold))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        self.window = window
        let editor = UITextView(frame: CGRect(x: 0, y: 100, width: 200, height: 40))
        controller.view.addSubview(editor)
        return (try XCTUnwrap(hiddenField(in: controller.view)), editor)
    }

    private func hiddenField(in view: UIView) -> UITextField? {
        view as? UITextField ?? view.subviews.lazy.compactMap { self.hiddenField(in: $0) }.first
    }

    func testKeysPressedBeforeTheNextEditorTookTheFocusReachIt() throws {
        let hold = NoteKeyboardHold()
        let (hidden, editor) = try fields(hold)
        hold.holdForMove()
        XCTAssertTrue(hold.isHolding)

        hidden.insertText("KR")
        XCTAssertFalse(hidden.resignFirstResponder())
        hold.letGo { [unowned self] in received.append($0) }
        hidden.insertText("T")
        XCTAssertEqual(received, [])
        XCTAssertTrue(editor.becomeFirstResponder())

        XCTAssertEqual(received, ["KRT"])
        XCTAssertEqual(hidden.text, "")
    }

    func testReturnPressedMeanwhileIsHandedOnInItsPlace() throws {
        let hold = NoteKeyboardHold()
        let (hidden, editor) = try fields(hold)
        hold.holdForMove()
        hidden.insertText("one")
        XCTAssertEqual(hidden.delegate?.textFieldShouldReturn?(hidden), false)
        hidden.insertText("two")
        hold.letGo { [unowned self] in received.append($0) }
        XCTAssertTrue(editor.becomeFirstResponder())
        XCTAssertEqual(received, ["one\ntwo"])

        hold.keep("two")
        hold.holdForMove()
        hidden.insertText("!")
        hold.letGo { [unowned self] in received.append($0) }
        XCTAssertTrue(editor.becomeFirstResponder())
        XCTAssertEqual(received, ["one\ntwo", "two!"])
    }

    func testKeysKeptAfterAMoveOutliveItsTime() async throws {
        let hold = NoteKeyboardHold(window: .milliseconds(50))
        let (_, editor) = try fields(hold)
        hold.holdForMove()
        hold.letGo { [unowned self] in received.append($0) }
        XCTAssertTrue(editor.becomeFirstResponder())
        hold.keep("kept")
        try await Task.sleep(for: .milliseconds(300))

        hold.letGo { [unowned self] in received.append($0) }
        XCTAssertEqual(received, ["kept"])
    }

    func testKeysNoEditorCameForAreNotTypedIntoALaterOne() async throws {
        let hold = NoteKeyboardHold(window: .milliseconds(50))
        let (hidden, editor) = try fields(hold)
        hold.holdForMove()
        hidden.insertText("lost")
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(hold.isHolding)

        hold.letGo { [unowned self] in received.append($0) }
        XCTAssertTrue(editor.becomeFirstResponder())
        XCTAssertEqual(received, [])
    }
}
#endif
