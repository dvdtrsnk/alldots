import CoreKit
import XCTest

@testable import AccountFeature

/// The way from the app modules page to the App blocking settings, and the waits the settings offer.
final class AppBlockingModulesEntryTests: XCTestCase {

    // MARK: - Entry
    func testTheSettingsAreOfferedOnlyWhileTheAppModuleIsOn() {
        let cases: [(modules: [AppModuleSwitch], offered: Bool)] = [
            ([], false),
            ([AppModuleSwitch(key: .habits, enabled: true)], false),
            ([AppModuleSwitch(key: .appBlocking, enabled: false)], false),
            ([AppModuleSwitch(key: .habits, enabled: true), AppModuleSwitch(key: .appBlocking, enabled: true)], true)
        ]
        for (modules, offered) in cases {
            XCTAssertEqual(AppModulesSettingsState(phase: .content, modules: modules).appBlockingEnabled, offered)
        }
    }

    @MainActor
    func testOpeningTheSettingsAsksTheRouterOnce() {
        let router = RouterSpy()
        let viewModel = AppModulesSettingsViewModel(
            model: ScriptedAppModulesSettingsScreenModel(state: AppModulesSettingsState()),
            router: router
        )
        viewModel.openAppBlockingSettings()
        XCTAssertEqual(router.appBlockingSettingsOpened, 1)
        XCTAssertTrue(router.pages.isEmpty)
    }

    // MARK: - Waits
    func testTheWaitMenuOffersTheChoicesAndAStoredWaitThatIsNoneOfThem() {
        let choices = [10, 15, 30, 60, 120]
        XCTAssertEqual(AppBlockingFormat.waitOptions(current: 30, choices: choices), choices)
        XCTAssertEqual(AppBlockingFormat.waitOptions(current: 20, choices: choices), [10, 15, 20, 30, 60, 120])
        XCTAssertEqual(AppBlockingFormat.waitOptions(current: 300, choices: choices), choices + [300])
    }

    func testTheReturnMenuOffersTheChoicesAndAStoredWindowThatIsNoneOfThem() {
        let choices = [0, 1, 5, 60]
        XCTAssertEqual(AppBlockingFormat.returnOptions(current: 5, choices: choices), choices)
        XCTAssertEqual(AppBlockingFormat.returnOptions(current: 7, choices: choices), [0, 1, 5, 7, 60])
    }

    func testAKotlinRulesWaitChoicesAreTheOnesTheMenuStartsFrom() {
        XCTAssertEqual(AppBlockingRules.waitChoices, [10, 15, 30, 60, 120])
    }
}
