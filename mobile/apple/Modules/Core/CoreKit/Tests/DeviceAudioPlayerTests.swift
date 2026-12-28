import SharedSDK
import XCTest

@testable import CoreKit

/// The device player over a short silent file, which `AVPlayer` plays like a streamed recording.
@MainActor
final class DeviceAudioPlayerTests: XCTestCase {

    // MARK: - Speed
    func testDisposingForgetsTheSpeedTheLastScreenChose() {
        let player = DeviceAudioPlayer()

        player.setRate(rate: 2)
        XCTAssertEqual(player.rate, 2)
        player.dispose()

        XCTAssertEqual(player.rate, 1)
    }

    func testPreparingTheNextRecordingStartsAtTheDefaultSpeed() throws {
        let player = DeviceAudioPlayer()
        let source = try Self.silentRecording()
        defer { player.dispose() }

        player.setRate(rate: 1.5)
        player.prepare(source: source, listener: RecordingListener())

        XCTAssertEqual(player.rate, 1)
    }

    // MARK: - Playing again
    func testPlayingAfterTheEndStartsOverFromTheBeginning() async throws {
        let player = DeviceAudioPlayer()
        let listener = RecordingListener()
        defer { player.dispose() }
        player.prepare(source: try Self.silentRecording(), listener: listener)
        await Self.wait { listener.duration != nil }
        let duration = try XCTUnwrap(listener.duration)

        player.play()
        await Self.wait { listener.ended }
        XCTAssertTrue(listener.ended)
        listener.positions = []
        player.play()
        await Self.wait { listener.positions.contains { $0 < duration / 2 } }

        XCTAssertTrue(listener.positions.contains { $0 < duration / 2 }, "positions: \(listener.positions)")
    }
}

// MARK: - Private
private extension DeviceAudioPlayerTests {

    static func wait(until condition: @MainActor () -> Bool) async {
        let deadline = ContinuousClock.now + .seconds(10)
        while !condition(), ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    /// Half a second of 8 kHz mono 16-bit silence in a WAV file in the temporary folder.
    static func silentRecording() throws -> SharedSDK.PlaybackSource {
        let samples = 4_000
        let data = Data(count: samples * 2)
        var header = Data("RIFF".utf8)
        header.append(littleEndian: UInt32(36 + data.count))
        header.append(Data("WAVEfmt ".utf8))
        header.append(littleEndian: UInt32(16))
        header.append(littleEndian: UInt16(1))
        header.append(littleEndian: UInt16(1))
        header.append(littleEndian: UInt32(8_000))
        header.append(littleEndian: UInt32(16_000))
        header.append(littleEndian: UInt16(2))
        header.append(littleEndian: UInt16(16))
        header.append(Data("data".utf8))
        header.append(littleEndian: UInt32(data.count))
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).wav")
        try (header + data).write(to: url)
        return SharedSDK.PlaybackSource(url: url.absoluteString, authorization: "Bearer test")
    }
}

private extension Data {

    mutating func append<Value: FixedWidthInteger>(littleEndian value: Value) {
        Swift.withUnsafeBytes(of: value.littleEndian) { append(contentsOf: $0) }
    }
}

/// What the player reported back to the shared screen.
@MainActor
private final class RecordingListener: NSObject, @preconcurrency SharedSDK.PlayerListener {

    var positions: [Double] = []
    var duration: Double?
    var ended = false

    func onPosition(seconds: Double) {
        positions.append(seconds)
    }

    func onDuration(seconds: Double) {
        duration = seconds
    }

    func onEnded() {
        ended = true
    }

    func onFailed() {}
}
