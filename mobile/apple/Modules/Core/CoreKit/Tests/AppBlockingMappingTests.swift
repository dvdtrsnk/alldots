import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the App blocking bridges' mappings between Kotlin and Swift values with Kotlin values built
/// here, and drives the real Kotlin ViewModel and SDK without a session. Both modules declare these type names, so each
/// is qualified with its module.
final class AppBlockingMappingTests: XCTestCase {

    private let pages: [(SharedSDK.AppBlockingLandingPage, CoreKit.AppBlockingLandingPage)] = [
        (.overview, .overview), (.calendar, .calendar), (.journal, .journal)
    ]

    // MARK: - State
    @MainActor
    func testStateMapsEveryPhaseThePageTheNumbersAndTheFlags() {
        let phases: [(SharedSDK.AppBlockingSettingsPhase, CoreKit.AppBlockingSettingsPhase)] = [
            (.loading, .loading), (.ready, .ready), (.failed, .failed)
        ]
        for (shared, expected) in phases {
            let state = SharedSDK.AppBlockingSettingsState(
                phase: shared,
                settings: .companion.DEFAULT,
                stats: nil,
                saveFailed: false,
                failure: nil,
                saving: false
            )
            XCTAssertEqual(SharedAppBlockingSettingsScreenModel.state(state).phase, expected)
        }
        let state = SharedAppBlockingSettingsScreenModel.state(
            SharedSDK.AppBlockingSettingsState(
                phase: .ready,
                settings: SharedSDK.AppBlockingSettings(
                    landingPage: .journal,
                    waitSeconds: 60,
                    returnMinutes: 10,
                    allowSkip: false
                ),
                stats: SharedSDK.AppBlockingStats(pauses: 12, resisted: 9, resistedSeconds: 214),
                saveFailed: true,
                failure: .unavailable,
                saving: true
            )
        )
        XCTAssertEqual(
            state,
            AppBlockingSettingsState(
                phase: .ready,
                settings: AppBlockingSettings(
                    landingPage: .journal,
                    waitSeconds: 60,
                    returnMinutes: 10,
                    allowSkip: false
                ),
                stats: AppBlockingStats(pauses: 12, resisted: 9, resistedSeconds: 214),
                saveFailed: true,
                failure: .unavailable,
                saving: true
            )
        )
    }

    @MainActor
    func testTheDefaultsAndTheMissingStatsMapToTheDefaultsAndNil() {
        let state = SharedAppBlockingSettingsScreenModel.state(
            SharedSDK.AppBlockingSettingsState(
                phase: .loading,
                settings: .companion.DEFAULT,
                stats: nil,
                saveFailed: false,
                failure: nil,
                saving: false
            )
        )
        XCTAssertEqual(state, AppBlockingSettingsState())
        XCTAssertEqual(state.settings, AppBlockingSettings())
        XCTAssertTrue(state.settings.allowSkip)
        XCTAssertNil(state.stats)
        XCTAssertNil(state.failure)
    }

    @MainActor
    func testEveryLandingPageMapsBothWays() {
        XCTAssertEqual(pages.count, CoreKit.AppBlockingLandingPage.allCases.count)
        XCTAssertEqual(pages.count, SharedSDK.AppBlockingLandingPage.allCases.count)
        for (shared, swift) in pages {
            XCTAssertEqual(SharedAppBlockingSettingsScreenModel.landingPage(shared), swift)
            XCTAssertEqual(SharedAppBlockingSettingsScreenModel.sharedLandingPage(swift), shared)
        }
    }

    @MainActor
    func testTheCloseEffectMapsToClose() {
        XCTAssertEqual(
            SharedAppBlockingSettingsScreenModel.effect(SharedSDK.AppBlockingSettingsEffectClose.shared),
            .close
        )
    }

    @MainActor
    func testEveryActionMapsToItsKotlinAction() throws {
        XCTAssertTrue(SharedAppBlockingSettingsScreenModel.action(.retry) is SharedSDK.AppBlockingSettingsActionRetry)
        for (shared, swift) in pages {
            let set = try XCTUnwrap(
                SharedAppBlockingSettingsScreenModel.action(.setLandingPage(swift))
                    as? SharedSDK.AppBlockingSettingsActionSetLandingPage
            )
            XCTAssertEqual(set.page, shared)
        }
        let wait = try XCTUnwrap(
            SharedAppBlockingSettingsScreenModel.action(.setWaitSeconds(45))
                as? SharedSDK.AppBlockingSettingsActionSetWaitSeconds
        )
        XCTAssertEqual(wait.seconds, 45)
        let window = try XCTUnwrap(
            SharedAppBlockingSettingsScreenModel.action(.setReturnMinutes(10))
                as? SharedSDK.AppBlockingSettingsActionSetReturnMinutes
        )
        XCTAssertEqual(window.minutes, 10)
        for allowed in [true, false] {
            let skip = try XCTUnwrap(
                SharedAppBlockingSettingsScreenModel.action(.setAllowSkip(allowed))
                    as? SharedSDK.AppBlockingSettingsActionSetAllowSkip
            )
            XCTAssertEqual(skip.allowed, allowed)
        }
    }

    func testTheWaitChoicesAreTheOnesOfTheSharedRules() {
        XCTAssertEqual(AppBlockingRules.waitChoices, [10, 15, 30, 60, 120])
    }

    func testTheReturnChoicesAreTheOnesOfTheSharedRules() {
        XCTAssertEqual(AppBlockingRules.returnChoices, [0, 1, 2, 3, 5, 10, 15, 30, 60, 120])
    }

    // MARK: - Real Kotlin
    @MainActor
    func testTheSettingsWithoutASessionEndInTheUnauthorizedFailure() async throws {
        let model = try XCTUnwrap(isolatedFactory().makeAppBlockingSettings() as? SharedAppBlockingSettingsScreenModel)
        let failed = await firstState(of: model) { $0.phase != .loading }
        XCTAssertEqual(failed?.phase, .failed)
        XCTAssertEqual(failed?.failure, .unauthorized)
        XCTAssertNil(failed?.stats)
    }

    @MainActor
    func testTheHeadlessCallsWithoutASessionAnswerTheirSafeValuesAndNeverThrow() async {
        let pauses = SharedAppBlockingPauses { Self.isolatedHome().appBlocking }
        let enabled = await pauses.isEnabled()
        XCTAssertFalse(enabled, "Nobody signed in has no module on")
        let settings = await pauses.pauseSettings()
        XCTAssertEqual(settings, AppBlockingSettings())
        let started = await pauses.startPause(appName: "Instagram", appKey: "com.burbn.instagram", day: "2026-12-18")
        XCTAssertNil(started)
        let recent = await pauses.wasOpenedRecently(appKey: "com.burbn.instagram")
        XCTAssertFalse(recent, "A check that cannot be made never skips a pause")
        let ended = await pauses.endPause(pauseId: "pause-1", waitedSeconds: 12, openedTarget: false)
        XCTAssertFalse(ended)
    }

    // MARK: - Helpers
    private static func isolatedHome() -> SharedSDK.HomeSDK {
        SharedSDK.HomeSDK(
            sessionStorage: SharedSDK.InMemorySessionStorage(),
            device: DeviceIdentity.current(),
            microphone: SharedSDK.Microphone(device: SharedSDK.UnavailableAudioRecorder()),
            player: SharedSDK.UnavailableAudioPlayer(),
            pushSubscriptions: SharedSDK.InMemoryPushSubscriptionStorage(),
            cacheDirectory: nil,
            dataDirectory: nil,
            wake: nil,
            sleepAlarms: nil,
            debugAlarms: nil,
            serverEnvironments: SharedSDK.InMemoryServerEnvironmentStorage(),
            previewServerUrl: nil,
            endsRefusedSession: false
        )
    }

    @MainActor
    private func firstState<Model: ScreenModel>(
        of model: Model,
        timeout: TimeInterval = 5,
        until predicate: @escaping @Sendable (Model.State) -> Bool
    ) async -> Model.State? {
        let found = Received<Model.State>()
        let matched = XCTestExpectation(description: "A matching state arrived")
        let observer = Task { @MainActor in
            for await state in model.states() where predicate(state) {
                found.values.append(state)
                matched.fulfill()
                return
            }
        }
        _ = await XCTWaiter.fulfillment(of: [matched], timeout: timeout)
        observer.cancel()
        return found.values.first
    }
}

/// Values a test task received on the main actor.
@MainActor
private final class Received<Value> {

    // MARK: - Properties
    var values: [Value] = []
}
