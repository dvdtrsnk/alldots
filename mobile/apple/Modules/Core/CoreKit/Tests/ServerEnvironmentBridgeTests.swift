import Foundation
import SharedSDK
import XCTest

@testable import CoreKit

/// The server environment bridge: every branch of its mappings over Kotlin values, the real Kotlin ViewModel behind it,
/// the user defaults that keep the choice, and the sign-in form that opens the debug menu.
final class ServerEnvironmentBridgeTests: XCTestCase {

    // MARK: - Mapping
    @MainActor
    func testEveryPhaseAndEnvironmentMaps() {
        let cases: [(SharedSDK.ServerEnvironmentState, CoreKit.ServerEnvironmentState)] = [
            (kotlinState(.ready, .production), .init(selected: .production, isSwitching: false)),
            (kotlinState(.ready, .development), .init(selected: .development, isSwitching: false)),
            (kotlinState(.ready, .preview), .init(selected: .preview, isSwitching: false)),
            (kotlinState(.switching, .development), .init(selected: .development, isSwitching: true))
        ]
        for (kotlin, swift) in cases {
            XCTAssertEqual(SharedServerEnvironmentScreenModel.state(kotlin), swift)
        }
    }

    @MainActor
    func testEverySelectionMaps() throws {
        let cases: [(CoreKit.ServerEnvironment, SharedSDK.ServerEnvironment)] =
            [(.production, .production), (.development, .development), (.preview, .preview)]
        for (swift, kotlin) in cases {
            let select = try XCTUnwrap(
                SharedServerEnvironmentScreenModel.action(.select(swift)) as? SharedSDK.ServerEnvironmentActionSelect
            )
            XCTAssertEqual(select.environment, kotlin)
        }
    }

    // MARK: - Bridge
    @MainActor
    func testTheKotlinViewModelSwitchesTheDeployment() async {
        let model = isolatedFactory().makeServerEnvironment()
        XCTAssertEqual(model.state, .init(selected: .production, isSwitching: false))
        model.send(.select(.development))
        let switched = await waitForState(model) { $0 == .init(selected: .development, isSwitching: false) }
        XCTAssertNotNil(switched, "The switch must finish on the development deployment")
    }

    @MainActor
    func testTheEffectsFinishAtOnce() async {
        let model = isolatedFactory().makeServerEnvironment()
        var count = 0
        for await _ in model.effects() { count += 1 }
        XCTAssertEqual(count, 0)
    }

    @MainActor
    func testReleasingTheBridgeClosesTheKotlinViewModel() throws {
        var model: SharedServerEnvironmentScreenModel? = try XCTUnwrap(
            isolatedFactory().makeServerEnvironment() as? SharedServerEnvironmentScreenModel
        )
        let viewModel = try XCTUnwrap(model?.viewModel)
        let lease = try XCTUnwrap(model?.lease)
        XCTAssertFalse(lease.isClosed)
        model = nil
        XCTAssertTrue(lease.isClosed)
        XCTAssertTrue(viewModel.isClosed)
    }

    @MainActor
    func testTheFifthSignInWithTheDebugCodeOpensTheDebugMenuThroughTheBridge() async {
        let model = isolatedFactory().makeLogin()
        for _ in 0..<4 { model.send(.signIn(email: "0000", password: "")) }
        XCTAssertEqual(model.state, .editing(resetRequested: false))
        model.send(.signIn(email: "0000", password: ""))
        var received: [CoreKit.LoginEffect] = []
        for await effect in model.effects() {
            received.append(effect)
            break
        }
        XCTAssertEqual(received, [.openDebugMenu])
        XCTAssertEqual(model.state, .editing(resetRequested: false))
    }

    // MARK: - Storage
    func testTheUserDefaultsKeepTheChoiceForTheNextLaunch() throws {
        let suite = "ServerEnvironmentBridgeTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        XCTAssertNil(DefaultsServerEnvironmentStorage(defaults: defaults, buildDefault: nil).load())
        DefaultsServerEnvironmentStorage(defaults: defaults, buildDefault: nil).save(key: "development")
        XCTAssertEqual(DefaultsServerEnvironmentStorage(defaults: defaults, buildDefault: nil).load(), "development")
    }

    func testTheBuildDefaultAppliesUntilAChoiceIsSavedAndAnEmptyOneMeansNone() throws {
        let suite = "ServerEnvironmentBridgeTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        XCTAssertEqual(DefaultsServerEnvironmentStorage(defaults: defaults, buildDefault: "development").load(), "development")
        XCTAssertNil(DefaultsServerEnvironmentStorage(defaults: defaults, buildDefault: "").load())
        DefaultsServerEnvironmentStorage(defaults: defaults, buildDefault: "development").save(key: "production")
        XCTAssertEqual(DefaultsServerEnvironmentStorage(defaults: defaults, buildDefault: "development").load(), "production")
    }

    func testAPreviewBuildIgnoresTheBuildDefaultSoThatItStartsOnItsOwnBackend() throws {
        let suite = "ServerEnvironmentBridgeTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preview = PreviewConfiguration(
            serverURL: "https://mini.example.ts.net:44100", label: "T1", iteration: 1, email: "a@b.test", password: "x"
        )

        XCTAssertNil(DefaultsServerEnvironmentStorage(defaults: defaults, preview: preview, buildDefault: "development").load())
    }

    func testAPreviewBuildForgetsTheChoiceOfAnEarlierBuildOnce() throws {
        let suite = "ServerEnvironmentBridgeTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let first = PreviewConfiguration(
            serverURL: "https://mini.example.ts.net:44100", label: "T1", iteration: 1, email: "a@b.test", password: "x"
        )
        let next = PreviewConfiguration(
            serverURL: "https://mini.example.ts.net:44100", label: "T1", iteration: 2, email: "a@b.test", password: "x"
        )
        DefaultsServerEnvironmentStorage(defaults: defaults, preview: nil).save(key: "production")

        XCTAssertNil(DefaultsServerEnvironmentStorage(defaults: defaults, preview: first).load())
        DefaultsServerEnvironmentStorage(defaults: defaults, preview: first).save(key: "development")
        XCTAssertEqual(DefaultsServerEnvironmentStorage(defaults: defaults, preview: first).load(), "development")
        XCTAssertNil(DefaultsServerEnvironmentStorage(defaults: defaults, preview: next).load())
    }

    func testANormalBuildKeepsTheChoiceWhateverEarlierBuildsStamped() throws {
        let suite = "ServerEnvironmentBridgeTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set("T1-1", forKey: "cz.alldots.serverEnvironment.previewStamp")
        DefaultsServerEnvironmentStorage(defaults: defaults, preview: nil).save(key: "development")

        XCTAssertEqual(DefaultsServerEnvironmentStorage(defaults: defaults, preview: nil).load(), "development")
    }

    func testForgettingTheChoiceInTheSameBuildLeavesTheDefaultDeployment() throws {
        let suite = "ServerEnvironmentBridgeTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preview = PreviewConfiguration(
            serverURL: "http://127.0.0.1:4100", label: "ui-test", iteration: 4100, email: "a@b.test", password: "x"
        )
        let storage = DefaultsServerEnvironmentStorage(defaults: defaults, preview: preview)
        XCTAssertNil(storage.load())
        storage.save(key: "production")
        XCTAssertEqual(storage.load(), "production")

        DefaultsServerEnvironmentStorage.forgetChoice(in: defaults)

        XCTAssertNil(DefaultsServerEnvironmentStorage(defaults: defaults, preview: preview).load())
    }
}

// MARK: - Helpers
private extension ServerEnvironmentBridgeTests {

    func kotlinState(
        _ phase: SharedSDK.ServerEnvironmentPhase,
        _ selected: SharedSDK.ServerEnvironment
    ) -> SharedSDK.ServerEnvironmentState {
        SharedSDK.ServerEnvironmentState(phase: phase, selected: selected)
    }

    /// The first state of `model` that matches `predicate`, or `nil` when none arrives within `timeout` seconds.
    @MainActor
    func waitForState(
        _ model: any ServerEnvironmentScreenModel,
        timeout: TimeInterval = 5,
        until predicate: @escaping @Sendable (CoreKit.ServerEnvironmentState) -> Bool
    ) async -> CoreKit.ServerEnvironmentState? {
        let found = Received<CoreKit.ServerEnvironmentState>()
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
