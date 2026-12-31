import CoreKit
@testable import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacChangesBarTests: XCTestCase {

    /// The pages a window shows, which a test turns to another one.
    private final class Window: ObservableObject {

        @Published var shownItems: Set<String>

        init(_ shownItems: Set<String>) {
            self.shownItems = shownItems
        }
    }

    private struct Page: View {

        @ObservedObject var window: Window
        let isShownElsewhere: Bool
        let model: ScriptedSempReviewScreenModel

        var body: some View {
            MacChangesBar(shownItems: window.shownItems, isShownElsewhere: { _ in isShownElsewhere }, model: { model })
        }
    }

    /// A review that is taken back once asked, until the test ends it, as the Kotlin ViewModel does.
    private final class RevertingModel: ScreenModel {

        private(set) var state = SempReviewState(phase: .ready, itemId: "i", canRevert: true)
        private(set) var actions: [SempReviewAction] = []
        private(set) var observations = 0

        func states() -> AsyncStream<SempReviewState> {
            observations += 1
            let state = state
            return AsyncStream { $0.yield(state) }
        }

        func effects() -> AsyncStream<Never> { AsyncStream { $0.finish() } }

        func send(_ action: SempReviewAction) {
            actions.append(action)
            if action == .revert { state.isReverting = true }
        }

        func finishReverting() { state.isReverting = false }
    }

    func testEveryButtonSendsItsAction() async throws {
        let retry = String(localized: "changes.retry", bundle: .module)
        let ready = SempReviewState(phase: .ready, itemId: "i", canRevert: true)
        let failed = SempReviewState(phase: .failure(nil), itemId: "i")
        let cases: [(SempReviewState, String, SempReviewAction)] = [
            (ready, MacChangesIdentifiers.undo, .revert),
            (failed, retry, .retry),
            (ready, MacChangesIdentifiers.done, .done)
        ]
        for (state, button, action) in cases {
            let model = ScriptedSempReviewScreenModel(state: state)
            let view = ShownView(MacChangesBar(shownItems: ["i"]) { model }, size: CGSize(width: 600, height: 300))
            defer { view.close() }
            await view.until { self.node(button, in: view) != nil }

            _ = node(button, in: view)?.accessibilityPerformPress?()
            await view.until { !model.actions.isEmpty }

            XCTAssertEqual(model.actions, [action], button)
        }
    }

    func testAWindowClosedDuringAnUndoKeepsItsStoreUntilTheUndoIsOver() async throws {
        weak var held: RevertingModel?
        var view: ShownView? = ShownView(
            MacChangesBar(shownItems: ["i"]) {
                let model = RevertingModel()
                held = model
                return model
            },
            size: CGSize(width: 600, height: 300)
        )
        if let shown = view {
            await shown.until { self.node(MacChangesIdentifiers.undo, in: shown) != nil }
            _ = node(MacChangesIdentifiers.undo, in: shown)?.accessibilityPerformPress?()
            await shown.until { held?.actions == [.revert] }
        }
        XCTAssertEqual(held?.actions, [.revert])

        view?.close()
        view = nil
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertNotNil(held)

        held?.finishReverting()
        for _ in 0..<300 where held != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(held)
    }

    /// The element of the bar with the identifier or the words `name`.
    private func node(_ name: String, in view: ShownView) -> AnyObject? {
        func walk(_ element: AnyObject) -> [AnyObject] {
            [element] + (element.accessibilityChildren?() ?? []).flatMap { walk($0 as AnyObject) }
        }
        return walk(view.host).first { node in
            let element = node as? any NSAccessibilityProtocol
            return node.accessibilityIdentifier?() == name || element?.accessibilityLabel() == name
                || element?.accessibilityTitle() == name
        }
    }

    func testTheMarksEndWhenTheirPageIsLeftAndNoOtherWindowShowsIt() async throws {
        for (isShownElsewhere, expected) in [(false, [SempReviewAction.left(itemId: "i")]), (true, [])] {
            let window = Window(["i"])
            let model = ScriptedSempReviewScreenModel(state: SempReviewState(phase: .ready, itemId: "i"))
            let view = ShownView(
                Page(window: window, isShownElsewhere: isShownElsewhere, model: model),
                size: CGSize(width: 600, height: 300)
            )
            defer { view.close() }
            await view.until { model.observations > 0 }

            window.shownItems = ["other"]
            try await Task.sleep(for: .milliseconds(200))

            XCTAssertEqual(model.actions, expected, "shown elsewhere: \(isShownElsewhere)")
        }
    }

    func testTheListSaysHowManyPropertiesItLeavesOutInBothLanguages() throws {
        for (language, more) in [("en", "and 2 more"), ("cs", "a další: 2")] {
            let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
            let bundle = try XCTUnwrap(Bundle(path: path))

            XCTAssertNil(MacChangesBar.moreFields(6, bundle: bundle), language)
            XCTAssertEqual(MacChangesBar.moreFields(8, bundle: bundle), more, language)
        }
    }

    func testTheBarStandsOnlyOverTheMarkedPage() async throws {
        for (shown, stands) in [("i", true), ("other", false)] {
            let state = SempReviewState(phase: .ready, itemId: "i", canRevert: true)
            let model = ScriptedSempReviewScreenModel(state: state)
            let view = ShownView(MacChangesBar(shownItems: [shown]) { model }, size: CGSize(width: 600, height: 300))
            defer { view.close() }
            await view.until { model.observations > 0 }
            try await Task.sleep(for: .milliseconds(400))
            view.host.sizingOptions = .intrinsicContentSize
            view.host.layoutSubtreeIfNeeded()

            XCTAssertEqual(view.host.intrinsicContentSize.height > 0, stands, shown)
        }
    }
}
