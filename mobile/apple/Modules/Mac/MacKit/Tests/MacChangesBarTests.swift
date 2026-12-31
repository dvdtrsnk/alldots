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
