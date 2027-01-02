import AVFoundation
import XCTest

@testable import CoreKit

/// What the recorder answers for the file of a recording that ended, over files made here; no microphone is used.
@MainActor
final class DeviceAudioRecorderTests: XCTestCase {

    // MARK: - Tests
    func testAFileWithSoundIsKeptWithItsOwnLengthWhenTheRecorderSaysZero() throws {
        let file = try Self.file(seconds: 2)
        defer { try? FileManager.default.removeItem(at: file) }
        let take = try XCTUnwrap(DeviceAudioRecorder.take(at: file, started: Date(), lastTime: 0))
        XCTAssertEqual(take.path, file.path)
        XCTAssertEqual(take.durationSeconds, 2)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
    }

    func testAFileWithoutSoundIsDeletedWhateverTheRecorderSaid() throws {
        for lastTime in [0.0, 7] {
            let file = try Self.file(seconds: 0)
            XCTAssertNil(DeviceAudioRecorder.take(at: file, started: Date(), lastTime: lastTime))
            XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        }
    }

    func testAFileThatCannotBeReadIsKeptWithTheTimeReadLast() throws {
        let file = Self.newFile()
        defer { try? FileManager.default.removeItem(at: file) }
        try Data("not a recording".utf8).write(to: file)
        let take = try XCTUnwrap(DeviceAudioRecorder.take(at: file, started: Date(), lastTime: 7.8))
        XCTAssertEqual(take.durationSeconds, 7)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
    }

    // MARK: - Telling
    func testTheEndOfARecordingIsToldOnceAndNotAfterItWasLetGo() {
        var told = 0
        let end = RecordingEnd { told += 1 }
        end.tell()
        end.tell()
        XCTAssertEqual(told, 1)
        let stopped = RecordingEnd { told += 1 }
        stopped.close()
        stopped.tell()
        XCTAssertEqual(told, 1)
    }

    #if os(iOS)
    func testAnInterruptionThatBeginsAndAResetAreToldAndOneThatEndsIsNot() {
        let type = AVAudioSessionInterruptionTypeKey
        let reports: [(Notification.Name, [AnyHashable: Any], told: Int)] = [
            (AVAudioSession.interruptionNotification, [type: AVAudioSession.InterruptionType.began.rawValue], 1),
            (AVAudioSession.interruptionNotification, [type: AVAudioSession.InterruptionType.ended.rawValue], 0),
            (AVAudioSession.mediaServicesWereResetNotification, [:], 1)
        ]
        for (name, info, expected) in reports {
            var told = 0
            let end = RecordingEnd { told += 1 }
            NotificationCenter.default.post(name: name, object: nil, userInfo: info)
            XCTAssertEqual(told, expected, "\(name) \(info)")
            end.close()
        }
    }
    #endif

    // MARK: - Helpers
    private static func newFile() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).m4a")
    }

    /// A file as the recorder writes it, with `seconds` of silence.
    private static func file(seconds: Int) throws -> URL {
        let url = newFile()
        let file = try AVAudioFile(forWriting: url, settings: [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC), AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 64_000
        ])
        if seconds > 0 {
            let frames = AVAudioFrameCount(44_100 * seconds)
            let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames))
            buffer.frameLength = frames
            try file.write(from: buffer)
        }
        return url
    }
}
