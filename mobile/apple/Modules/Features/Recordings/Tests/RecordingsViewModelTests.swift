import CoreKit
import XCTest

@testable import RecordingsFeature

final class RecordingsViewModelTests: XCTestCase {

    // MARK: - Recordings
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedRecordingsScreenModel(state: RecordingsState())
        let viewModel = RecordingsViewModel(model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(RecordingsState(phase: .content, recordings: [row("r1")]))
        try await eventually { viewModel.state.recordings.count == 1 }
    }

    @MainActor
    func testTheSpaceOfARecordingReachesTheRouterAsItIs() async throws {
        let router = RouterSpy()
        let model = ScriptedRecordingsScreenModel(state: RecordingsState())
        let viewModel = RecordingsViewModel(model: model, router: router)
        model.emit(.openTranscript(recordingId: "r1", spaceId: "s1"))
        model.emit(.openTranscript(recordingId: "r2", spaceId: nil))
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.calls == ["transcript:r1:s1", "transcript:r2"] }
    }

    @MainActor
    func testTheNoticeOfUnreadRecordingsNamesEveryProjectAndIsNoneWithoutOne() throws {
        let path = try XCTUnwrap(Bundle.module.path(forResource: "cs", ofType: "lproj"))
        let czech = try XCTUnwrap(Bundle(path: path))
        let english = Locale(identifier: "en_US")
        let cases: [(names: [String], bundle: Bundle, locale: Locale, text: String?)] = [
            ([], .module, english, nil),
            (["Home"], .module, english, "Could not load the recordings of: Home. The rest is shown."),
            (["Home", "Camp"], .module, english,
             "Could not load the recordings of: Home and Camp. The rest is shown."),
            ([], czech, Locale(identifier: "cs_CZ"), nil),
            (["Home"], czech, Locale(identifier: "cs_CZ"),
             "Nepodařilo se načíst nahrávky projektů: Home. Zbytek vidíš."),
            (["Home", "Camp"], czech, Locale(identifier: "cs_CZ"),
             "Nepodařilo se načíst nahrávky projektů: Home a Camp. Zbytek vidíš.")
        ]
        for (names, bundle, locale, text) in cases {
            XCTAssertEqual(RecordingsScreen.unavailableText(names, bundle: bundle, locale: locale), text)
        }
    }

    @MainActor
    func testIntentsAreForwardedToTheModel() {
        let model = ScriptedRecordingsScreenModel(state: RecordingsState())
        let viewModel = RecordingsViewModel(model: model, router: RouterSpy())
        viewModel.send(.retry)
        viewModel.send(.open(recordingId: "r1"))
        XCTAssertEqual(model.actions, [.retry, .open(recordingId: "r1")])
    }

    @MainActor
    func testTheTranscriptEffectReachesTheRouterOnceAlsoWhenRaisedBeforeObservation() async throws {
        let router = RouterSpy()
        let model = ScriptedRecordingsScreenModel(state: RecordingsState())
        let viewModel = RecordingsViewModel(model: model, router: router)
        model.emit(.openTranscript(recordingId: "r1"))
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        try await eventually { router.calls == ["transcript:r1"] }
        observer.cancel()
        let second = Task { await viewModel.observe() }
        defer { second.cancel() }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(router.calls, ["transcript:r1"])
    }

    @MainActor
    func testRefreshReturnsOnceTheListIsNoLongerLoading() async {
        let model = ScriptedRecordingsScreenModel(state: RecordingsState(phase: .content))
        let viewModel = RecordingsViewModel(model: model, router: RouterSpy())
        await viewModel.refresh()
        XCTAssertEqual(model.actions, [.refresh])
    }

    @MainActor
    func testRecordingsRefreshLastsWhileTheModelIsRefreshing() async throws {
        let model = ScriptedRecordingsScreenModel(state: RecordingsState(phase: .content, refreshing: true))
        let viewModel = RecordingsViewModel(model: model, router: RouterSpy())
        let flag = RefreshFlag()
        let refresh = Task { @MainActor in
            await viewModel.refresh()
            flag.finished = true
        }
        defer { refresh.cancel() }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(model.actions, [.refresh])
        XCTAssertFalse(flag.finished, "A pull to refresh lasts while the list refreshes")
        model.publish(RecordingsState(phase: .content, refreshing: false))
        try await eventually { flag.finished }
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedRecordingsScreenModel?
        var viewModel: RecordingsViewModel?
        do {
            let model = ScriptedRecordingsScreenModel(state: RecordingsState())
            weakModel = model
            viewModel = RecordingsViewModel(model: model, router: RouterSpy())
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    // MARK: - Recorder
    @MainActor
    func testTheRecorderRepublishesStateForwardsIntentsAndReportsEachUpload() async throws {
        let model = ScriptedRecorderScreenModel(state: RecorderState())
        let viewModel = RecorderViewModel(model: model)
        let uploads = Received<Int>()
        let observer = Task { await viewModel.observe { uploads.append(1) } }
        defer { observer.cancel() }
        model.publish(RecorderState(phase: .recording, elapsedSeconds: 3, busy: true))
        try await eventually { viewModel.state.elapsedSeconds == 3 }
        viewModel.send(.stop)
        model.emit(.uploaded)
        try await eventually { uploads.values.count == 1 }
        XCTAssertEqual(model.actions, [.stop])
        XCTAssertTrue(viewModel.state.busy)
    }

    // MARK: - Helpers
    private func row(_ id: String) -> RecordingRow {
        RecordingRow(
            id: id,
            name: "N",
            date: nil,
            durationSeconds: nil,
            status: .done,
            pairing: .unpaired,
            eventName: nil,
            shortSummary: nil,
            processing: false
        )
    }
}

// MARK: - Spies
/// Values a test task received on the main actor.
@MainActor
final class Received<Value> {

    // MARK: - Properties
    private(set) var values: [Value] = []

    // MARK: - Methods
    func append(_ value: Value) {
        values.append(value)
    }
}
