import AVFoundation

/// Tells once that one recording ended by itself: the system interrupted the audio session or reset its media services,
/// also while the recording is paused, or the recorder finished or failed without being asked. It tells nothing after
/// `close()`, which whoever ends the recording calls first.
@MainActor
final class RecordingEnd: NSObject {

    // MARK: - Properties
    private var onStopped: (() -> Void)?
    private var observers: [any NSObjectProtocol] = []

    // MARK: - Init
    init(onStopped: @escaping () -> Void) {
        self.onStopped = onStopped
        super.init()
        observe()
    }

    // MARK: - Methods
    func tell() {
        let onStopped = onStopped
        close()
        onStopped?()
    }

    func close() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        onStopped = nil
    }

    // MARK: - Private
    private func observe() {
        #if os(iOS)
        let center = NotificationCenter.default
        observers = [
            center.addObserver(
                forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
            ) { [weak self] notification in
                let rawType = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
                guard rawType.flatMap(AVAudioSession.InterruptionType.init(rawValue:)) == .began else { return }
                MainActor.assumeIsolated { self?.tell() }
            },
            center.addObserver(
                forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.tell() }
            }
        ]
        #endif
    }
}

// MARK: - AVAudioRecorderDelegate
extension RecordingEnd: AVAudioRecorderDelegate {

    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        Task { @MainActor in tell() }
    }

    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: (any Error)?) {
        Task { @MainActor in tell() }
    }
}
