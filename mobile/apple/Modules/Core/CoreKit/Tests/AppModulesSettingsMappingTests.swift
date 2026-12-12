import SharedSDK
import XCTest

@testable import CoreKit

/// Checks every branch of the app modules settings bridge's mappings between Kotlin and Swift values with Kotlin values
/// built here. Both modules declare most of these type names, so each is qualified with its module.
final class AppModulesSettingsMappingTests: XCTestCase {

    @MainActor
    func testStateMapsEveryPhaseTheFailureAndTheModulesInOrder() {
        let phases: [
            (SharedSDK.AppModulesSettingsPhase, CoreKit.AppModulesSettingsPhase)
        ] = [(.loading, .loading), (.content, .content), (.error, .error)]
        for (shared, expected) in phases {
            XCTAssertEqual(SharedAppModulesSettingsScreenModel.state(sharedState(phase: shared)).phase, expected)
        }
        let state = SharedAppModulesSettingsScreenModel.state(
            sharedState(
                phase: .content,
                failure: .unavailable,
                modules: [
                    SharedSDK.AppModuleSwitch(key: .books, enabled: true),
                    SharedSDK.AppModuleSwitch(key: .movies, enabled: false),
                    SharedSDK.AppModuleSwitch(key: .recipes, enabled: true),
                    SharedSDK.AppModuleSwitch(key: .transcripts, enabled: false)
                ]
            )
        )
        XCTAssertEqual(
            state,
            AppModulesSettingsState(
                phase: .content,
                failure: .unavailable,
                modules: [
                    AppModuleSwitch(key: .books, enabled: true),
                    AppModuleSwitch(key: .movies, enabled: false),
                    AppModuleSwitch(key: .recipes, enabled: true),
                    AppModuleSwitch(key: .transcripts, enabled: false)
                ]
            )
        )
        XCTAssertNil(SharedAppModulesSettingsScreenModel.state(sharedState(phase: .loading)).failure)
        XCTAssertEqual(SharedAppModulesSettingsScreenModel.state(sharedState(phase: .loading)).modules, [])
    }

    @MainActor
    func testEveryAppModuleKeyMapsBothWays() {
        let keys: [(CoreKit.AppModuleKey, SharedSDK.AppModuleKey)] = [
            (.books, .books), (.movies, .movies), (.recipes, .recipes), (.transcripts, .transcripts)
        ]
        XCTAssertEqual(keys.count, CoreKit.AppModuleKey.allCases.count)
        XCTAssertEqual(keys.count, SharedSDK.AppModuleKey.allCases.count)
        for (swift, shared) in keys {
            XCTAssertEqual(SharedAppModulesSettingsScreenModel.key(shared), swift)
            XCTAssertEqual(SharedAppModulesSettingsScreenModel.sharedKey(swift), shared)
        }
    }

    @MainActor
    func testTheFailureEffectKeepsItsKindOrItsAbsence() {
        XCTAssertEqual(
            SharedAppModulesSettingsScreenModel.effect(SharedSDK.AppModulesSettingsEffectFailed(kind: .rejected)),
            .failed(.rejected)
        )
        XCTAssertEqual(
            SharedAppModulesSettingsScreenModel.effect(SharedSDK.AppModulesSettingsEffectFailed(kind: nil)),
            .failed(nil)
        )
    }

    @MainActor
    func testEveryActionMapsToItsKotlinAction() throws {
        XCTAssertTrue(SharedAppModulesSettingsScreenModel.action(.retry) is SharedSDK.AppModulesSettingsActionRetry)
        let pairs: [(CoreKit.AppModuleKey, SharedSDK.AppModuleKey)] = [
            (.books, .books), (.movies, .movies), (.recipes, .recipes), (.transcripts, .transcripts)
        ]
        for (swift, shared) in pairs {
            for enabled in [true, false] {
                let toggle = try XCTUnwrap(
                    SharedAppModulesSettingsScreenModel.action(
                        .toggle(swift, enabled: enabled)
                    ) as? SharedSDK.AppModulesSettingsActionToggle
                )
                XCTAssertEqual(toggle.key, shared)
                XCTAssertEqual(toggle.enabled, enabled)
            }
        }
    }
}

// MARK: - Kotlin values
private func sharedState(
    phase: SharedSDK.AppModulesSettingsPhase,
    failure: SharedSDK.FailureKind? = nil,
    modules: [SharedSDK.AppModuleSwitch] = []
) -> SharedSDK.AppModulesSettingsState {
    SharedSDK.AppModulesSettingsState(phase: phase, failure: failure, modules: modules)
}
