import AVFoundation
import Foundation
@preconcurrency internal import SharedSDK
import UniformTypeIdentifiers

/// The shared layer's `AudioRecorder` on the device microphone: an `AVAudioRecorder` that writes AAC into a file in the
/// temporary folder. It decides nothing; when to ask, start, stop and upload is the Kotlin `RecorderViewModel`, and
/// whose recording it holds is the Kotlin `Microphone`, which `DeviceServices` has over the one `DeviceAudioRecorder`
/// of the process. Every call comes on the main thread.
@MainActor
final class DeviceAudioRecorder: NSObject {

    // MARK: - Properties
    private var open: OpenRecording?
    private let folder: URL

    // MARK: - Init
    override init() {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("recordings", isDirectory: true)
        super.init()
    }
}

// MARK: - Protocol conformance
extension DeviceAudioRecorder: @preconcurrency SharedSDK.AudioRecorder {

    func requestPermission(answer: @escaping (KotlinBoolean) -> Void) {
        nonisolated(unsafe) let answer = answer
        AVAudioApplication.requestRecordPermission { granted in
            DispatchQueue.main.async { answer(KotlinBoolean(bool: granted)) }
        }
    }

    func start(onStopped: @escaping () -> Void) -> Bool {
        guard open == nil, let session = AudioSessionConfiguration.shared.join(.recording) else { return false }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = folder.appendingPathComponent("\(UUID().uuidString).m4a")
            let settings: [String: Any] = [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 44_100,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 64_000
            ]
            let created = try AVAudioRecorder(url: file, settings: settings)
            created.isMeteringEnabled = true
            guard created.record() else {
                AudioSessionConfiguration.shared.leave(session)
                return false
            }
            let end = RecordingEnd(onStopped: onStopped)
            created.delegate = end
            open = OpenRecording(recorder: created, startedAt: Date(), session: session, end: end)
            return true
        } catch {
            AudioSessionConfiguration.shared.leave(session)
            return false
        }
    }

    func pause() {
        readTime()
        tellIfEnded()
        open?.isRunning = false
        open?.recorder.pause()
    }

    func resume() {
        open?.isRunning = true
        open?.recorder.record()
    }

    func stop() -> SharedSDK.CapturedAudio? {
        readTime()
        guard let ended = close() else { return nil }
        return Self.take(at: ended.recorder.url, started: ended.startedAt, lastTime: ended.lastTime)
    }

    func cancel() {
        close()?.recorder.deleteRecording()
    }

    func delete(audio: SharedSDK.CapturedAudio) {
        try? FileManager.default.removeItem(atPath: audio.path)
    }

    func elapsedSeconds() -> Double {
        readTime()
        return open?.lastTime ?? 0
    }

    func level() -> Float {
        tellIfEnded()
        guard let recorder = open?.recorder, recorder.isRecording else { return 0 }
        recorder.updateMeters()
        // Average power is decibels from -160 to 0; a person's voice sits in the upper part of that range.
        let decibels = max(recorder.averagePower(forChannel: 0), Self.floorDecibels)
        return (decibels - Self.floorDecibels) / -Self.floorDecibels
    }

    func importFile(path: String) -> SharedSDK.CapturedAudio? {
        let source = URL(fileURLWithPath: path)
        guard let type = UTType(filenameExtension: source.pathExtension),
              type.conforms(to: .audio) || type.conforms(to: .movie) || type.conforms(to: .video),
              let mime = type.preferredMIMEType else { return nil }
        let copy = folder.appendingPathComponent("\(UUID().uuidString).\(source.pathExtension)")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: source, to: copy)
        } catch {
            return nil
        }
        let created = (try? source.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? Date()
        let seconds = (try? AVAudioPlayer(contentsOf: copy))?.duration ?? 0
        return SharedSDK.CapturedAudio(
            path: copy.path,
            fileName: Self.headerSafe(source.lastPathComponent),
            mimeType: mime,
            recordedAt: Self.timestamp(created),
            durationSeconds: Int32(seconds.isFinite ? seconds : 0)
        )
    }
}

// MARK: - The file
extension DeviceAudioRecorder {

    /// The recording in the file at `url`, as long as the file says. One that can be read and holds no sound is deleted
    /// and answers nil; one whose length cannot be read is kept, with `lastTime` for its length.
    static func take(at url: URL, started: Date, lastTime: Double) -> SharedSDK.CapturedAudio? {
        let length = seconds(of: url)
        if length == 0 {
            try? FileManager.default.removeItem(at: url)
            return nil
        }
        return SharedSDK.CapturedAudio(
            path: url.path,
            fileName: url.lastPathComponent,
            mimeType: "audio/mp4",
            recordedAt: timestamp(started),
            durationSeconds: Int32(length ?? lastTime)
        )
    }

    private static func seconds(of url: URL) -> Double? {
        guard let file = try? AVAudioFile(forReading: url) else { return nil }
        return Double(file.length) / file.processingFormat.sampleRate
    }
}

// MARK: - Private
private extension DeviceAudioRecorder {

    /// The recording that is open or paused.
    struct OpenRecording {

        let recorder: AVAudioRecorder
        let startedAt: Date
        /// The use of the audio session.
        let session: UUID
        let end: RecordingEnd
        /// Whether the recorder was told to record and not to pause since.
        var isRunning = true
        /// The last time read from the running recorder, the only one that says it.
        var lastTime = 0.0
    }

    func readTime() {
        guard let recorder = open?.recorder, recorder.isRecording else { return }
        open?.lastTime = recorder.currentTime
    }

    /// Tells of a recorder that should run and does not, once the call that noticed it has returned: what follows a
    /// recording that ended must come after it.
    func tellIfEnded() {
        guard let open, open.isRunning, !open.recorder.isRecording else { return }
        let end = open.end
        Task { end.tell() }
    }

    /// Ends the recording in progress, if any, and lets go of who was to be told of its end.
    func close() -> OpenRecording? {
        guard let ended = open else { return nil }
        open = nil
        ended.end.close()
        ended.recorder.stop()
        AudioSessionConfiguration.shared.leave(ended.session)
        return ended
    }

    static let floorDecibels: Float = -60
    static let fileNameBytes = 150

    /// The name as an HTTP header can carry it: ASCII only and short.
    static func headerSafe(_ name: String) -> String {
        let ascii = name.unicodeScalars.map { $0.isASCII ? Character($0) : "_" }
        return String(ascii.prefix(fileNameBytes))
    }

    /// An ISO date-time with the offset of the device's time zone, as the server's upload route reads it.
    static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = .current
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.string(from: date)
    }
}
