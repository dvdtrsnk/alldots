import CoreKit
import MacKit
@testable import MacSleep
import XCTest

/// Changes made on the sleep pages while the shared model writes, which takes none of them then.
@MainActor
final class SleepWritingTests: XCTestCase {

    private let first = SleepShortcutTrigger(id: "1", anchor: .alarm, offsetMinutes: -5, code: "2A")
    private let second = SleepShortcutTrigger(id: "2", anchor: .alarm, offsetMinutes: 5, code: "2B")

    func testChangesMadeDuringAWriteFollowInTheirOrderAndKeepOneAnother() async {
        let model = WritingSleepModel()
        let store = SleepStore(model)
        store.setting(.triggers(.replace(store.currentState.shortcutTriggers.saving(self.first))))
        store.setting(.triggers(.replace(store.currentState.shortcutTriggers.saving(self.second))))
        store.setting(.pickSound(.birds))
        store.resetNight()
        XCTAssertEqual(model.taken, [.triggers(.replace([first])), .commitSettings])
        for count in [4, 6, 7] {
            model.endWrite()
            await until { model.taken.count == count }
        }
        XCTAssertEqual(Array(model.taken.dropFirst(2)), [
            .triggers(.replace([first, second])), .commitSettings, .pickSound(.birds), .commitSettings, .resetNight
        ])
    }

    func testAChangeWaitsForASlowWrite() async throws {
        let model = WritingSleepModel()
        let store = SleepStore(model)
        store.setting(.pickSound(.piano))
        store.setting(.pickSound(.birds))
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(model.taken.count, 2)
        XCTAssertEqual(model.dropped, [])
        model.endWrite()
        await until { model.taken.count == 4 }
        XCTAssertEqual(model.state.alarmSound, .birds)
    }

    func testANightGoesBackToItsPlanAtOnceWhenNothingIsWritten() {
        let model = WritingSleepModel()
        SleepStore(model).resetNight()
        XCTAssertEqual(model.taken, [.resetNight])
    }

    func testAChangeThatWasNotSavedIsSaidWithItsReason() throws {
        XCTAssertNil(SleepState(phase: .ready).failureText)
        let offline = try XCTUnwrap(SleepState(saveFailed: true, saveFailure: .unavailable).failureText)
        let refused = try XCTUnwrap(SleepState(saveFailed: true, saveFailure: .rejected).failureText)
        XCTAssertNotEqual(offline, refused)
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<200 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}

/// Writes until `endWrite()` and takes no change meanwhile, as the shared sleep model.
@MainActor
private final class WritingSleepModel: ScreenModel {

    private(set) var state = SleepState(phase: .ready)
    private(set) var taken: [SleepAction] = []
    private(set) var dropped: [SleepAction] = []

    func states() -> AsyncStream<SleepState> { AsyncStream { $0.finish() } }

    func effects() -> AsyncStream<Never> { AsyncStream { $0.finish() } }

    func send(_ action: SleepAction) {
        guard !state.saving else { return dropped.append(action) }
        taken.append(action)
        switch action {
        case .triggers(.replace(let triggers)): state.shortcutTriggers = triggers
        case .pickSound(let sound): state.alarmSound = sound
        case .commitSettings, .resetNight: state.saving = true
        default: break
        }
    }

    func endWrite() { state.saving = false }
}
