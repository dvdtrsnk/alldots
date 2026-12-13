import AVFoundation
import CoreGraphics
import SharedSDK
import XCTest

@testable import CoreKit

/// The device adapters of the wake missions: the storage in the user defaults, the beep and the camera's codes.
final class WakeDeviceTests: XCTestCase {

    // MARK: - Wake storage
    @MainActor
    func testTheWakeStorageKeepsSettingsAndMissionsAcrossInstances() throws {
        let defaults = try Self.isolatedDefaults()
        let storage = DefaultsWakeStorage(defaults: defaults)
        XCTAssertFalse(storage.loadSettings().requiresCode)
        XCTAssertEqual(storage.loadMissions().count, 0)

        storage.saveSettings(settings: SharedSDK.WakeSettings(requiresCode: true, codes: ["1", "2"]))
        storage.saveMissions(missions: [
            SharedSDK.WakeMission(
                key: "sleep:k", ringAtEpochSeconds: 100, alarmId: "a", codes: ["1"], watchIds: ["w1", "w2"], armed: true
            )
        ])

        let again = DefaultsWakeStorage(defaults: defaults)
        XCTAssertEqual(again.loadSettings().requiresCode, true)
        XCTAssertEqual(again.loadSettings().codes, ["1", "2"])
        let mission = try XCTUnwrap(again.loadMissions().first)
        XCTAssertEqual(mission.key, "sleep:k")
        XCTAssertEqual(mission.ringAtEpochSeconds, 100)
        XCTAssertEqual(mission.alarmId, "a")
        XCTAssertEqual(mission.codes, ["1"])
        XCTAssertEqual(mission.watchIds, ["w1", "w2"])
        XCTAssertTrue(mission.armed)
    }

    @MainActor
    func testStoredValuesThatCannotBeReadCountAsNothingStored() throws {
        let defaults = try Self.isolatedDefaults()
        defaults.set(Data("not json".utf8), forKey: "cz.alldots.wakeSettings")
        defaults.set(Data("not json".utf8), forKey: "cz.alldots.wakeMissions")

        let storage = DefaultsWakeStorage(defaults: defaults)

        XCTAssertFalse(storage.loadSettings().requiresCode)
        XCTAssertEqual(storage.loadSettings().codes, [])
        XCTAssertEqual(storage.loadMissions().count, 0)
    }

    // MARK: - The device services
    @MainActor
    func testFactoriesGivenTheSameDeviceServicesShareTheWakeSettingsAndOthersDoNot() throws {
        let services = SharedDeviceNotifications(sessionStore: .memory).deviceServices
        let first = SharedScreenModelFactory(sessionStore: .memory, deviceServices: services)
        let second = SharedScreenModelFactory(sessionStore: .memory, deviceServices: services)
        let apart = isolatedFactory()
        let firstSettings = first.makeWakeSettings()
        let secondSettings = second.makeWakeSettings()
        let apartSettings = apart.makeWakeSettings()

        firstSettings.send(.addCode("123"))

        XCTAssertEqual(secondSettings.state.codes, ["123"])
        XCTAssertEqual(apartSettings.state.codes, [])
    }

    // MARK: - The beep
    func testTheBeepSoundsTwiceAndIsSilentInThePausesOfEverySecond() {
        let samples = stride(from: 0.0, to: 3.0, by: 0.0005).map { ($0, BeepTone.value(at: $0)) }

        for (time, value) in samples {
            let position = time.truncatingRemainder(dividingBy: 1)
            let sounding = position < 0.15 || (position >= 0.25 && position < 0.4)
            if sounding {
                XCTAssertEqual(abs(value), BeepTone.amplitude, "sounds at \(time)")
            } else {
                XCTAssertEqual(value, 0, "is silent at \(time)")
            }
        }
        XCTAssertTrue(samples.contains { $0.1 > 0 } && samples.contains { $0.1 < 0 }, "the wave swings both ways")
    }

    @MainActor
    func testEveryStopDetachesTheSourceNodeSoThatPlayingAgainAddsNoSecondOne() throws {
        let beep = DeviceAlarmBeep()
        try XCTSkipUnless(beep.start(), "This host has no audio output to start the engine on")
        XCTAssertNotNil(beep.source)

        beep.stop()
        XCTAssertNil(beep.source, "The node must leave the engine when the beep stops")

        XCTAssertTrue(beep.start())
        XCTAssertNotNil(beep.source)
        beep.stop()
        XCTAssertNil(beep.source)
    }

    @MainActor
    func testTheBeepStartsAgainOnANewSourceWhenTheSystemStopsItsEngine() async throws {
        let beep = DeviceAlarmBeep()
        try XCTSkipUnless(beep.start(), "This host has no audio output to start the engine on")
        beep.stop()
        let playing = Task { await beep.play() }
        while beep.source == nil { await Task.yield() }
        let first = try XCTUnwrap(beep.source)

        beep.engine.stop()
        NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: beep.engine)
        try await waitUntil { beep.engine.isRunning && beep.source !== first }

        XCTAssertTrue(beep.engine.isRunning, "The beep sounds again after the system stopped the engine")
        XCTAssertNotNil(beep.source)
        XCTAssertTrue(beep.source !== first, "The new output format needs a new source")

        playing.cancel()
        _ = await playing.value
        XCTAssertNil(beep.source)
        XCTAssertFalse(beep.engine.isRunning)
    }

    // MARK: - The camera's session
    @MainActor
    func testTheCameraIsUnavailableAfterASessionErrorAndWhileTheSystemInterruptsIt() async throws {
        let scanner = DeviceCodeScanner()
        let observers = scanner.observeSession()
        defer { observers.forEach(NotificationCenter.default.removeObserver) }
        XCTAssertEqual(scanner.state, .starting)

        NotificationCenter.default.post(name: AVCaptureSession.runtimeErrorNotification, object: scanner.session)
        try await waitUntil { scanner.state == .unavailable }
        XCTAssertNil(scanner.frame)

        #if os(iOS)
        NotificationCenter.default.post(name: AVCaptureSession.interruptionEndedNotification, object: scanner.session)
        try await waitUntil { scanner.state == .running }

        NotificationCenter.default.post(name: AVCaptureSession.wasInterruptedNotification, object: scanner.session)
        try await waitUntil { scanner.state == .unavailable }
        #endif
    }

    // MARK: - The camera's codes
    func testTheCameraOutputYieldsACodeOnceWhileItIsSeenAndAgainAfterTheInterval() async {
        let (codes, codeContinuation) = AsyncStream.makeStream(of: String.self)
        let (_, frameContinuation) = AsyncStream.makeStream(of: CGImage.self)
        let output = CameraOutput(codes: codeContinuation, frames: frameContinuation)
        let start = Date(timeIntervalSince1970: 1_000)

        output.report("123", at: start)
        output.report("123", at: start.addingTimeInterval(0.5))
        output.report("456", at: start.addingTimeInterval(0.6))
        output.report("123", at: start.addingTimeInterval(0.7))
        output.report("123", at: start.addingTimeInterval(3))
        codeContinuation.finish()

        var yielded: [String] = []
        for await code in codes { yielded.append(code) }
        XCTAssertEqual(yielded, ["123", "456", "123", "123"], "456 in between made 123 new again")
    }

    func testACodeIsReportedOnceWhileTheCameraKeepsSeeingItAndAgainAfterTheInterval() {
        var filter = CodeRepeatFilter()
        let start = Date(timeIntervalSince1970: 1_000)

        XCTAssertTrue(filter.accepts("123", at: start))
        XCTAssertFalse(filter.accepts("123", at: start.addingTimeInterval(0.1)))
        XCTAssertFalse(filter.accepts("123", at: start.addingTimeInterval(1.9)))
        XCTAssertTrue(filter.accepts("123", at: start.addingTimeInterval(2)))
        XCTAssertTrue(filter.accepts("456", at: start.addingTimeInterval(2.1)))
        XCTAssertTrue(filter.accepts("123", at: start.addingTimeInterval(2.2)), "another code in between resets it")
    }
}

// MARK: - Helpers
private extension WakeDeviceTests {

    static func isolatedDefaults() throws -> UserDefaults {
        try XCTUnwrap(UserDefaults(suiteName: "cz.alldots.tests.\(UUID().uuidString)"))
    }

    /// Notifications to a main-queue observer arrive on a later pass of the run loop.
    @MainActor
    func waitUntil(_ condition: @MainActor () -> Bool, line: UInt = #line) async throws {
        for _ in 0..<300 where !condition() {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(condition(), "The state did not change in time", line: line)
    }
}
