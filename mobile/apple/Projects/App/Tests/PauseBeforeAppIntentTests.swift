import CoreKit
import Foundation
import XCTest

@testable import Alldots

/// What `PauseBeforeAppIntent` answers with, and how `ShowAppPauseIntent` ends for a link and for a Shortcut that opens
/// the app itself.
@MainActor
final class PauseBeforeAppIntentTests: XCTestCase {

    private let link = URL(string: "instagram://app")

    private let catalog: AppBlockingCatalog = {
        let json = """
        {"version":1,"apps":[
          {"id":"com.burbn.instagram","names":["Instagram"],"scheme":"instagram://","link":null}
        ]}
        """
        guard let catalog = try? AppBlockingCatalog(data: Data(json.utf8)) else { preconditionFailure("fixture") }
        return catalog
    }()

    // MARK: - Pause before app
    func testItAnswersWithTheSecondIntentCarryingTheNameAndTheLink() async throws {
        let backend = PauseBackendDouble()
        let show = await PauseBeforeAppIntent.pause(
            appName: "Instagram",
            appLink: link,
            backend: backend,
            grace: PauseGrace(now: ManualClock().now)
        )
        let intent = try XCTUnwrap(show)
        XCTAssertEqual(intent.appName, "Instagram")
        XCTAssertEqual(intent.appLinks, link.map { [$0] })
        XCTAssertFalse(intent.opensNothing)
    }

    func testItOpensNothingWhileTheAppModuleIsOff() async {
        let backend = PauseBackendDouble()
        backend.enabled = false
        let show = await PauseBeforeAppIntent.pause(
            appName: "Instagram",
            appLink: link,
            backend: backend,
            grace: PauseGrace(now: ManualClock().now)
        )
        XCTAssertNil(show)
        XCTAssertEqual(backend.enabledChecks, 1)
    }

    func testItOpensNothingInsideTheWindowOfGraceOfThatAppAndAsksNoOneForIt() async {
        let clock = ManualClock()
        let grace = PauseGrace(window: 8, now: clock.now)
        let backend = PauseBackendDouble()
        grace.open(for: "Instagram")
        clock.advance(by: 7)

        let inside = await PauseBeforeAppIntent.pause(
            appName: "Instagram",
            appLink: link,
            backend: backend,
            grace: grace
        )
        XCTAssertNil(inside)
        XCTAssertEqual(backend.enabledChecks, 0, "A run inside the window costs no request")

        grace.open(for: "Instagram")
        clock.advance(by: 9)
        let after = await PauseBeforeAppIntent.pause(
            appName: "Instagram",
            appLink: link,
            backend: backend,
            grace: grace
        )
        XCTAssertNotNil(after, "Once the window is over the next opening pauses again")
    }

    func testTheWindowOfOneAppIsUsedUpByTheFirstRunAndDoesNotCoverAnotherApp() async {
        let clock = ManualClock()
        let grace = PauseGrace(window: 8, now: clock.now)
        grace.open(for: "Instagram")

        let other = await PauseBeforeAppIntent.pause(
            appName: "TikTok", appLink: link, backend: PauseBackendDouble(), grace: grace
        )
        XCTAssertNotNil(other, "Letting the person through to one app does not skip the pause before another")

        let first = await PauseBeforeAppIntent.pause(
            appName: " instagram ", appLink: link, backend: PauseBackendDouble(), grace: grace
        )
        XCTAssertNil(first, "The run the opening started again is skipped")
        let second = await PauseBeforeAppIntent.pause(
            appName: "Instagram", appLink: link, backend: PauseBackendDouble(), grace: grace
        )
        XCTAssertNotNil(second, "The window is used up, so opening the app again pauses again")
    }

    // MARK: - Return window
    func testInsideTheReturnWindowOfTheAppItOpensNothingForACatalogAppAndForAManualOne() async {
        let backend = PauseBackendDouble()
        backend.recentlyOpened = ["com.burbn.instagram", "myapp"]
        for name in ["Instagram", "My App"] {
            let show = await PauseBeforeAppIntent.pause(
                appName: name, appLink: link, catalog: catalog, backend: backend
            )
            XCTAssertNil(show, name)
        }
        XCTAssertEqual(backend.recentChecks, ["com.burbn.instagram", "myapp"])
    }

    func testWithoutAReturnWindowOrWhenItCannotBeCheckedThePauseIsShown() async {
        let backend = PauseBackendDouble()
        let show = await PauseBeforeAppIntent.pause(
            appName: "Instagram", appLink: link, catalog: catalog, backend: backend, grace: PauseGrace()
        )
        XCTAssertNotNil(show)
        XCTAssertEqual(backend.recentChecks, ["com.burbn.instagram"], "One request")
    }

    func testTheReturnWindowOfOneAppDoesNotSkipAnother() async {
        let backend = PauseBackendDouble()
        backend.recentlyOpened = ["com.burbn.instagram"]
        let show = await PauseBeforeAppIntent.pause(
            appName: "TikTok", appLink: link, catalog: catalog, backend: backend, grace: PauseGrace()
        )
        XCTAssertNotNil(show)
        XCTAssertEqual(backend.recentChecks, ["tiktok"])
    }

    func testTheGraceAndTheModuleComeBeforeTheReturnWindow() async {
        let grace = PauseGrace(window: 8, now: ManualClock().now)
        grace.open(for: "Instagram")
        let backend = PauseBackendDouble()
        let inside = await PauseBeforeAppIntent.pause(
            appName: "Instagram", appLink: link, catalog: catalog, backend: backend, grace: grace
        )
        XCTAssertNil(inside)
        XCTAssertTrue(backend.recentChecks.isEmpty, "A run inside the grace costs no request")

        backend.enabled = false
        _ = await PauseBeforeAppIntent.pause(
            appName: "Instagram", appLink: link, catalog: catalog, backend: backend, grace: PauseGrace()
        )
        XCTAssertTrue(backend.recentChecks.isEmpty, "A module that is off asks nothing more")
    }

    // MARK: - Show the pause
    func testWithALinkTheRunEndsAtOnceAndLeavesTheSessionToTheScene() async throws {
        let presenter = AppPausePresenter(
            backend: PauseBackendDouble(),
            grace: PauseGrace(now: ManualClock().now),
            sleep: { _ in try await Task.sleep(for: .seconds(3600)) },
            keepRunning: { _ in }
        )
        try await ShowAppPauseIntent.run(
            appName: "Instagram",
            appKey: "key.instagram",
            opening: .init(link: link),
            presenter: presenter
        )
        XCTAssertEqual(presenter.session?.appName, "Instagram")
    }

    func testWithoutALinkTheRunWaitsUntilThePersonGoesOn() async throws {
        let presenter = AppPausePresenter(
            backend: PauseBackendDouble(),
            grace: PauseGrace(now: ManualClock().now),
            sleep: { _ in try await Task.sleep(for: .seconds(3600)) },
            keepRunning: { _ in }
        )
        var finished = false
        let run = Task {
            try await ShowAppPauseIntent.run(
                appName: "Instagram",
                appKey: "key.instagram",
                opening: .nextAction,
                presenter: presenter
            )
            finished = true
        }
        try await eventually { presenter.session != nil }
        await Task.yield()
        XCTAssertFalse(finished, "The Shortcut's next action must not run before the person goes on")

        _ = presenter.claim(scene: UUID())
        _ = presenter.open()
        try await run.value
        XCTAssertTrue(finished)
    }

    func testWithoutALinkTheRunStopsTheShortcutWhenThePersonStays() async throws {
        let presenter = AppPausePresenter(
            backend: PauseBackendDouble(),
            grace: PauseGrace(now: ManualClock().now),
            sleep: { _ in try await Task.sleep(for: .seconds(3600)) },
            keepRunning: { _ in }
        )
        let run = Task {
            try await ShowAppPauseIntent.run(
                appName: "Instagram",
                appKey: "key.instagram",
                opening: .nextAction,
                presenter: presenter
            )
        }
        try await eventually { presenter.session != nil }
        await Task.yield()

        presenter.stay()

        do {
            try await run.value
            XCTFail("The run must throw when the person stayed")
        } catch {
            XCTAssertTrue(error is PauseStayed)
        }
    }
}
