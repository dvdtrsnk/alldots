import CoreKit
import XCTest

@testable import Alldots

/// A pause on the real scenes: the one scene that claims it opens on the landing page the person chose, and a second
/// scene of the process stays where it was.
final class PauseChipSceneTests: XCTestCase {

    @MainActor
    func testTheLandingPagesMapToTheirTabs() {
        XCTAssertEqual(AppBlockingLandingPage.allCases.map(\.tab), [.overview, .calendar, .journal])
    }

    @MainActor
    func testExactlyOneOfTwoScenesOpensOnTheLandingPageOfThePause() async throws {
        let backend = PauseBackendDouble()
        backend.settings = AppBlockingSettings(landingPage: .journal, waitSeconds: 15)
        let presenter = AppPausePresenter(
            backend: backend,
            grace: PauseGrace(now: ManualClock().now),
            sleep: { _ in try await Task.sleep(for: .seconds(3600)) },
            keepRunning: { _ in }
        )
        let firstWindow = try SceneWindow(closedAfter: self)
        let first = AppComposition(models: SignedInModels(), pause: presenter)
        try await firstWindow.show(AppScene(composition: first).environment(\.scenePhase, .active))
        let secondWindow = try SceneWindow(closedAfter: self)
        let second = AppComposition(models: SignedInModels(), pause: presenter)
        try await secondWindow.show(AppScene(composition: second).environment(\.scenePhase, .active))
        try await eventually {
            first.navigation.stack(for: .overview) != nil && second.navigation.stack(for: .overview) != nil
        }

        await presenter.begin(appName: "Instagram", appKey: "key.instagram", opening: .nextAction)

        try await eventually { first.currentTab == .journal || second.currentTab == .journal }
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertNotNil(presenter.scene, "A scene must have claimed the pause")
        XCTAssertEqual(
            [first.currentTab, second.currentTab].filter { $0 == .journal }.count,
            1,
            "Only the scene that claimed the pause opens on its landing page"
        )
        XCTAssertNotNil(presenter.session?.timer, "The countdown runs once a scene shows the strip")
        presenter.stay()
        firstWindow.close()
        secondWindow.close()
    }

    // MARK: - Line
    func testTheLineIsEnabledDuringTheWaitOnlyWhenSkippingIsAllowedAndTheAppCanBeOpened() {
        let link = AppPausePresenter.Opening.links([URL(fileURLWithPath: "/")])
        let cases: [(PauseStrip.Line, enabled: Bool, done: Bool)] = [
            (.init(opening: link, phase: .counting, allowSkip: true), true, false),
            (.init(opening: link, phase: .counting, allowSkip: false), false, false),
            (.init(opening: .nextAction, phase: .counting, allowSkip: true), true, false),
            (.init(opening: .nextAction, phase: .counting, allowSkip: false), false, false),
            (.init(opening: .nothing, phase: .counting, allowSkip: true), false, false),
            (.init(opening: .nothing, phase: .counting, allowSkip: false), false, false),
            (.init(opening: link, phase: .ready, allowSkip: false), true, false),
            (.init(opening: .nextAction, phase: .ready, allowSkip: false), true, false),
            (.init(opening: .nothing, phase: .ready, allowSkip: true), true, true),
            (.init(opening: .nothing, phase: .ready, allowSkip: false), true, true)
        ]
        for (line, enabled, done) in cases {
            XCTAssertEqual(line.isEnabled, enabled, "\(line)")
            XCTAssertEqual(line.isDone, done, "\(line)")
        }
    }

    // macOS only, because only macOS lets a test find a SwiftUI element by its identifier.
    #if os(macOS)
    @MainActor
    func testTheLineIsDisabledDuringTheWaitOfAnAppNothingCanOpenAndOfASkipThatIsNotAllowed() async throws {
        let presenter = AppPausePresenter(
            backend: PauseBackendDouble(),
            grace: PauseGrace(now: ManualClock().now),
            sleep: { _ in try await Task.sleep(for: .seconds(3600)) },
            keepRunning: { _ in }
        )
        let window = try SceneWindow(closedAfter: self)
        let composition = AppComposition(models: SignedInModels(), pause: presenter)
        try await window.show(AppScene(composition: composition).environment(\.scenePhase, .active))
        await presenter.begin(appName: "Wallet", appKey: "key.wallet", opening: .nothing)
        try await eventually { presenter.session?.timer != nil }
        try await Task.sleep(for: .milliseconds(300))

        let counting = window.accessibilityIdentifiers
        XCTAssertTrue(counting.contains(AppIdentifiers.pauseChip), "\(counting.sorted())")
        XCTAssertTrue(counting.contains(AppIdentifiers.pauseOpen))
        XCTAssertFalse(counting.contains(AppIdentifiers.pauseDone), "The wait is not over yet")
        window.press(AppIdentifiers.pauseOpen)
        XCTAssertNotNil(presenter.session, "A disabled line goes nowhere")

        presenter.stay()
        window.close()
    }
    #endif
}
