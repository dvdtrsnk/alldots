import CoreKit
import Foundation

@testable import Alldots

/// The server side of a pause in a test: what it answers, and every call it got.
@MainActor
final class PauseBackendDouble: AppPauseBackend {

    // MARK: - Properties
    var enabled = true
    var settings = AppBlockingSettings(landingPage: .calendar, waitSeconds: 15, returnMinutes: 0, allowSkip: true)
    var startAnswer: String? = "pause-1"
    /// The app keys the server holds a return window of.
    var recentlyOpened: Set<String> = []
    /// Whether a read of the settings waits for `releaseSettings`.
    var holdsSettings = false
    private(set) var settingsReads = 0
    private var settingsGates: [AsyncStream<Void>.Continuation] = []
    /// Whether recording a pause waits for `releaseStart`.
    var holdsStart = false
    private(set) var startCalls = 0
    private var startGates: [AsyncStream<Void>.Continuation] = []
    private(set) var enabledChecks = 0
    private(set) var recentChecks: [String] = []
    private(set) var started: [(appName: String, appKey: String, day: String)] = []
    private(set) var ended: [(pauseId: String, waitedSeconds: Int, openedTarget: Bool)] = []

    // MARK: - Protocol conformance
    func isEnabled() async -> Bool {
        enabledChecks += 1
        return enabled
    }

    func pauseSettings() async -> AppBlockingSettings {
        settingsReads += 1
        guard holdsSettings else { return settings }
        let (stream, gate) = AsyncStream<Void>.makeStream()
        settingsGates.append(gate)
        for await _ in stream { break }
        return settings
    }

    /// Lets the `index`th read of the settings that was held answer.
    func releaseSettings(_ index: Int) {
        settingsGates[index].yield()
        settingsGates[index].finish()
    }

    func startPause(appName: String, appKey: String, day: String) async -> String? {
        started.append((appName, appKey, day))
        startCalls += 1
        let answer = startAnswer
        guard holdsStart else { return answer }
        let (stream, gate) = AsyncStream<Void>.makeStream()
        startGates.append(gate)
        for await _ in stream { break }
        return answer
    }

    /// Lets the `index`th recording of a pause that was held answer.
    func releaseStart(_ index: Int) {
        startGates[index].yield()
        startGates[index].finish()
    }

    func wasOpenedRecently(appKey: String) async -> Bool {
        recentChecks.append(appKey)
        return recentlyOpened.contains(appKey)
    }

    func endPause(pauseId: String, waitedSeconds: Int, openedTarget: Bool) async -> Bool {
        ended.append((pauseId, waitedSeconds, openedTarget))
        return true
    }
}

/// A clock a test moves by hand.
@MainActor
final class ManualClock {

    // MARK: - Properties
    private(set) var current: Date

    // MARK: - Init
    init(_ start: Date = Date(timeIntervalSince1970: 1_800_000_000)) {
        current = start
    }

    // MARK: - Methods
    func advance(by seconds: TimeInterval) {
        current = current.addingTimeInterval(seconds)
    }

    func now() -> Date { current }
}

/// The waits of a presenter in a test: each one lasts until the test releases it, and a cancelled one ends.
@MainActor
final class ManualSleeper {

    // MARK: - Properties
    private(set) var requested: [Duration] = []
    private var gates: [AsyncStream<Void>.Continuation] = []

    // MARK: - Methods
    func sleep(_ duration: Duration) async throws {
        requested.append(duration)
        let (stream, gate) = AsyncStream<Void>.makeStream()
        gates.append(gate)
        for await _ in stream { break }
        try Task.checkCancellation()
    }

    /// Ends the wait the presenter asked for as number `index`.
    func release(_ index: Int) {
        gates[index].yield()
        gates[index].finish()
    }
}
