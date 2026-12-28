import CoreKit
import Foundation
import XCTest

@testable import Alldots

/// What `PauseCurrentAppIntent` answers with for the name Get Current App passes, over a small catalog.
@MainActor
final class PauseCurrentAppIntentTests: XCTestCase {

    private let catalog: AppBlockingCatalog = {
        let json = """
        {"version":1,"apps":[
          {"id":"com.burbn.instagram","names":["Instagram"],"scheme":"instagram://",
           "link":"https://www.instagram.com/"},
          {"id":"com.apple.Passbook","names":["Wallet","Peněženka"],"scheme":null,"link":null},
          {"id":"com.zhiliaoapp.musically","names":["TikTok"],"scheme":"snssdk1233://","link":null}
        ]}
        """
        guard let catalog = try? AppBlockingCatalog(data: Data(json.utf8)) else { preconditionFailure("fixture") }
        return catalog
    }()

    private func answer(
        _ name: String?,
        backend: PauseBackendDouble = PauseBackendDouble(),
        grace: PauseGrace = PauseGrace(now: ManualClock().now)
    ) async -> PauseCurrentAppIntent.Answer {
        await PauseCurrentAppIntent.answer(appName: name, catalog: catalog, backend: backend, grace: grace)
    }

    // MARK: - No name
    func testNoNameEndsTheShortcutWithoutAskingTheServerOrTheGrace() async {
        for name in [nil, "", "  \n "] {
            let backend = PauseBackendDouble()
            let result = await answer(name, backend: backend)
            guard case .nothing = result else { return XCTFail("Expected nothing for \(String(describing: name))") }
            XCTAssertEqual(backend.enabledChecks, 0)
            XCTAssertTrue(backend.started.isEmpty, "Nothing is recorded")
        }
    }

    // MARK: - Known app
    func testAKnownAppAnswersThePauseWithItsLinksInOrder() async throws {
        let result = await answer(" instagram ")
        guard case .pause(let show) = result else { return XCTFail("Expected a pause") }
        XCTAssertEqual(show.appName, "instagram", "The name the phone reported, trimmed")
        XCTAssertEqual(show.appLinks.map(\.absoluteString), ["instagram://", "https://www.instagram.com/"])
        XCTAssertFalse(show.opensNothing)
    }

    func testAKnownAppWithNoLinkAnswersAPauseThatOnlyCloses() async throws {
        let result = await answer("Peněženka")
        guard case .pause(let show) = result else { return XCTFail("Expected a pause") }
        XCTAssertEqual(show.appLinks, [])
        XCTAssertTrue(show.opensNothing)
    }

    // MARK: - Unknown app
    func testAnUnknownAppAnswersTheUnknownAppScreenWithTheNameThePhoneReported() async throws {
        let result = await answer("  Stocks Pro ")
        guard case .unknown(let show) = result else { return XCTFail("Expected the unknown app screen") }
        XCTAssertEqual(show.appName, "Stocks Pro")
    }

    // MARK: - Module and grace
    func testWhileTheModuleIsOffNothingIsShownForAKnownOrAnUnknownApp() async {
        let backend = PauseBackendDouble()
        backend.enabled = false
        for name in ["Instagram", "Stocks Pro"] {
            let result = await answer(name, backend: backend)
            guard case .skipped = result else { return XCTFail("Expected skipped for \(name)") }
        }
    }

    func testInsideTheWindowOfGraceOfAnAppNothingIsShownAndNoOneIsAsked() async {
        let clock = ManualClock()
        let grace = PauseGrace(window: 8, now: clock.now)
        let backend = PauseBackendDouble()
        for name in ["Instagram", "Stocks Pro"] {
            grace.open(for: name)
            clock.advance(by: 4)
            let result = await answer(name, backend: backend, grace: grace)
            guard case .skipped = result else { return XCTFail("Expected skipped for \(name)") }
        }
        XCTAssertEqual(backend.enabledChecks, 0, "A run inside the window costs no request")
    }

    // MARK: - Return window
    func testInsideTheReturnWindowOfAKnownAppNothingIsShownAndNothingIsRecorded() async {
        let backend = PauseBackendDouble()
        backend.recentlyOpened = ["com.burbn.instagram"]
        for name in ["Instagram", " instagram "] {
            let result = await answer(name, backend: backend)
            guard case .skipped = result else { return XCTFail("Expected skipped for \(name)") }
        }
        XCTAssertEqual(backend.recentChecks, ["com.burbn.instagram", "com.burbn.instagram"])
        XCTAssertTrue(backend.started.isEmpty, "Nothing is recorded")
    }

    func testWithoutAReturnWindowOrWhenItCannotBeCheckedThePauseIsShownAfterOneCheck() async {
        let backend = PauseBackendDouble()
        let result = await answer("Instagram", backend: backend)
        guard case .pause = result else { return XCTFail("Expected a pause") }
        XCTAssertEqual(backend.recentChecks, ["com.burbn.instagram"], "One request, asked once")
    }

    func testTheReturnWindowOfOneAppDoesNotSkipAnother() async {
        let backend = PauseBackendDouble()
        backend.recentlyOpened = ["com.burbn.instagram"]
        let result = await answer("TikTok", backend: backend)
        guard case .pause = result else { return XCTFail("Expected a pause for TikTok") }
        XCTAssertEqual(backend.recentChecks, ["com.zhiliaoapp.musically"])
    }

    func testAnUnknownAppHasNoReturnWindowAndAsksNoOneForIt() async {
        let backend = PauseBackendDouble()
        backend.recentlyOpened = ["stockspro"]
        let result = await answer("Stocks Pro", backend: backend)
        guard case .unknown = result else { return XCTFail("Expected the unknown app screen") }
        XCTAssertTrue(backend.recentChecks.isEmpty)
    }

    func testTheModuleOffAndTheGraceComeBeforeTheReturnWindow() async {
        let off = PauseBackendDouble()
        off.enabled = false
        _ = await answer("Instagram", backend: off)
        XCTAssertTrue(off.recentChecks.isEmpty, "A module that is off asks nothing more")

        let grace = PauseGrace(window: 8, now: ManualClock().now)
        grace.open(for: "Instagram")
        let backend = PauseBackendDouble()
        _ = await answer("Instagram", backend: backend, grace: grace)
        XCTAssertEqual(backend.enabledChecks, 0)
        XCTAssertTrue(backend.recentChecks.isEmpty, "A run inside the grace costs no request")
    }

    // MARK: - Show the pause
    func testAnAppNothingCanOpenEndsItsRunAtOnce() async throws {
        let presenter = AppPausePresenter(
            backend: PauseBackendDouble(),
            grace: PauseGrace(now: ManualClock().now),
            sleep: { _ in try await Task.sleep(for: .seconds(3600)) },
            keepRunning: { _ in }
        )
        try await ShowAppPauseIntent.run(
            appName: "Wallet",
            appKey: "key.wallet",
            opening: .nothing,
            presenter: presenter
        )
        XCTAssertEqual(presenter.session?.opening, .nothing)
    }

    func testTheUnknownAppIntentAsksThePresenterForTheScreen() async throws {
        let intent = ShowUnknownAppIntent()
        intent.appName = "Stocks Pro"
        _ = try await intent.perform()
        XCTAssertEqual(UnknownAppPresenter.shared.appName, "Stocks Pro")
        UnknownAppPresenter.shared.dismiss()
    }
}
