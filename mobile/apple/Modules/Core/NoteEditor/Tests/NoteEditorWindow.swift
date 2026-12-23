#if canImport(UIKit)
import SwiftUI
import XCTest

/// A window of the test host with a view of the editor in it, and the system fields SwiftUI made for that view.
@MainActor
struct NoteEditorWindow {

    private let window: UIWindow

    init(_ view: some View) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
    }

    /// The text view of the edited block once it has the keyboard.
    var editor: UITextView? { views(of: UITextView.self).first { $0.isFirstResponder } }

    /// The hidden field that keeps the keyboard up between two blocks, while it does.
    var hiddenField: UITextField? { views(of: UITextField.self).first { $0.isFirstResponder } }

    /// What the edited block shows, without the sentinel.
    var editedText: String? { editor.map { String($0.text.dropFirst()) } }

    /// Takes the view off the screen, as leaving the note does.
    func leave() {
        window.rootViewController = UIViewController()
        window.layoutIfNeeded()
    }

    func close() {
        leave()
        window.isHidden = true
    }

    private func views<Found: UIView>(of type: Found.Type) -> [Found] {
        var waiting: [UIView] = [window]
        var found: [Found] = []
        while let view = waiting.popLast() {
            if let match = view as? Found { found.append(match) }
            waiting += view.subviews
        }
        return found
    }
}

// MARK: - Waiting
extension XCTestCase {

    /// Waits until `condition` holds; the test fails when it does not in time.
    @MainActor
    func eventually(
        _ what: String,
        file: StaticString = #filePath,
        line: UInt = #line,
        _ condition: @MainActor () -> Bool
    ) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while ContinuousClock.now < deadline {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTFail("Did not happen in time: \(what)", file: file, line: line)
        throw CancellationError()
    }
}
#endif
