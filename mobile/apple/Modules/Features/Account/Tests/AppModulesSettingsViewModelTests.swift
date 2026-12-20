import CoreKit
import XCTest

@testable import AccountFeature

final class AppModulesSettingsViewModelTests: XCTestCase {

    // MARK: - State
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedAppModulesSettingsScreenModel(state: AppModulesSettingsState())
        let viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        let modules = Self.modules(books: true, movies: false, recipes: true)
        model.publish(AppModulesSettingsState(phase: .content, modules: modules))
        try await eventually { viewModel.state.modules == modules }
        XCTAssertEqual(viewModel.state.phase, .content)
    }

    @MainActor
    func testRetryIsForwardedToTheModel() {
        let model = ScriptedAppModulesSettingsScreenModel(state: AppModulesSettingsState(phase: .error))
        let viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        viewModel.retry()
        XCTAssertEqual(model.actions, [.retry])
    }

    // MARK: - Switching on
    @MainActor
    func testSwitchingAnAppModuleOnIsSentAtOnceWithoutAskingFirst() {
        let model = Self.model(books: false, movies: false, recipes: false)
        let viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        for key in AppModuleKey.allCases {
            viewModel.set(key, enabled: true)
        }
        XCTAssertEqual(model.actions, AppModuleKey.allCases.map { .toggle($0, enabled: true) })
        XCTAssertNil(viewModel.confirmingOff)
    }

    // MARK: - Switching off
    @MainActor
    func testSwitchingAnAppModuleOffAsksFirstAndSendsNothing() {
        let model = Self.model(books: true, movies: true, recipes: true)
        let viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        viewModel.set(.recipes, enabled: false)
        XCTAssertEqual(viewModel.confirmingOff, .recipes)
        XCTAssertEqual(model.actions, [], "Nothing is sent before the person confirms")
    }

    @MainActor
    func testConfirmingSendsTheSwitchOffOnceAndClosesTheQuestion() {
        let model = Self.model(books: true, movies: true, recipes: true)
        let viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        viewModel.set(.recipes, enabled: false)
        viewModel.confirmOff()
        viewModel.confirmOff()
        XCTAssertEqual(model.actions, [.toggle(.recipes, enabled: false)])
        XCTAssertNil(viewModel.confirmingOff)
    }

    @MainActor
    func testCancellingSendsNothingAndAConfirmationAfterItSendsNothingEither() {
        let model = Self.model(books: true, movies: true, recipes: true)
        let viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        viewModel.set(.books, enabled: false)
        viewModel.cancelOff()
        XCTAssertNil(viewModel.confirmingOff)
        viewModel.confirmOff()
        XCTAssertEqual(model.actions, [])
    }

    @MainActor
    func testAskingAboutAnotherAppModuleReplacesTheQuestion() {
        let model = Self.model(books: true, movies: true, recipes: true)
        let viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        viewModel.set(.books, enabled: false)
        viewModel.set(.movies, enabled: false)
        viewModel.confirmOff()
        XCTAssertEqual(model.actions, [.toggle(.movies, enabled: false)])
    }

    // MARK: - Failure
    @MainActor
    func testARefusedChangeIsShownUntilItIsDismissedAlsoWhenRaisedBeforeObservation() async throws {
        let model = Self.model(books: true, movies: true, recipes: true)
        let viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        XCTAssertNil(viewModel.failure)
        model.emit(.failed(.unavailable))
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { viewModel.failure != nil }
        XCTAssertEqual(viewModel.failure, Failed(kind: .unavailable))
        viewModel.dismissFailure()
        XCTAssertNil(viewModel.failure)
    }

    @MainActor
    func testAnUnexpectedFailureIsShownWithoutAKind() async throws {
        let model = Self.model(books: true, movies: true, recipes: true)
        let viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.failed(nil))
        try await eventually { viewModel.failure != nil }
        XCTAssertEqual(viewModel.failure, Failed(kind: nil))
    }

    // MARK: - Lifetime
    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedAppModulesSettingsScreenModel?
        var viewModel: AppModulesSettingsViewModel?
        do {
            let model = ScriptedAppModulesSettingsScreenModel(state: AppModulesSettingsState())
            weakModel = model
            viewModel = AppModulesSettingsViewModel(model: model, router: RouterSpy())
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    // MARK: - Helpers
    private static func modules(books: Bool, movies: Bool, recipes: Bool) -> [AppModuleSwitch] {
        [
            AppModuleSwitch(key: .books, enabled: books),
            AppModuleSwitch(key: .movies, enabled: movies),
            AppModuleSwitch(key: .recipes, enabled: recipes)
        ]
    }

    @MainActor
    private static func model(books: Bool, movies: Bool, recipes: Bool) -> ScriptedAppModulesSettingsScreenModel {
        ScriptedAppModulesSettingsScreenModel(
            state: AppModulesSettingsState(
                phase: .content,
                modules: modules(books: books, movies: movies, recipes: recipes)
            )
        )
    }

    @MainActor
    private func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time")
    }
}
