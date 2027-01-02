import AVFoundation

/// The one audio session the app has on iOS, which its recorder and everything that plays share, and who uses it.
/// macOS has no such session. Whoever uses it joins before and leaves once after; only this type changes the session.
///
/// While anybody records, the category is the one for recording, which plays too, so nothing that plays beside a
/// recording takes the microphone from it. The session is released when the last user left.
@MainActor
final class AudioSessionConfiguration {

    /// What a user of the session does.
    enum Purpose {

        case recording
        case playing
    }

    static let shared = AudioSessionConfiguration(session: DeviceAudioSession())

    // MARK: - Dependencies
    private let session: any AudioSessionControlling

    // MARK: - Properties
    private var users: [UUID: Purpose] = [:]
    private var purpose: Purpose { users.values.contains(.recording) ? .recording : .playing }

    // MARK: - Init
    init(session: any AudioSessionControlling) {
        self.session = session
    }

    // MARK: - Methods
    /// Takes the session for `purpose` and answers what `leave` is given later; nil when the system refuses, which
    /// leaves the users as they were.
    func join(_ purpose: Purpose) -> UUID? {
        let user = UUID()
        users[user] = purpose
        guard activate() else {
            users[user] = nil
            if !users.isEmpty { setCategory() }
            return nil
        }
        return user
    }

    /// Sets the category for those who use the session and activates it, also when it should be active already: the
    /// system may have ended it under them. False when the system refuses.
    func activate() -> Bool {
        do {
            try session.setCategory(for: purpose)
            try session.setActive(true)
            return true
        } catch {
            return false
        }
    }

    /// Ends the use of `user`. The last one to leave releases the session, so that the audio another app was playing
    /// can resume.
    func leave(_ user: UUID) {
        let before = purpose
        guard users.removeValue(forKey: user) != nil else { return }
        if users.isEmpty {
            // A session the system ended already refuses, which leaves nothing to release.
            try? session.setActive(false)
        } else if purpose != before {
            setCategory()
        }
    }

    // MARK: - Private
    /// For those who are left: when the system refuses, they go on in the category they have.
    private func setCategory() {
        try? session.setCategory(for: purpose)
    }
}

/// The calls that change the audio session, which tests script.
@MainActor
protocol AudioSessionControlling {

    func setCategory(for purpose: AudioSessionConfiguration.Purpose) throws
    func setActive(_ isActive: Bool) throws
}

/// The session of the device.
private struct DeviceAudioSession {}

// MARK: - Protocol conformance
extension DeviceAudioSession: AudioSessionControlling {

    func setCategory(for purpose: AudioSessionConfiguration.Purpose) throws {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        switch purpose {
        case .recording:
            // What plays beside a recording comes out where it would without one; the microphone of a Bluetooth
            // headset stays off.
            try session.setCategory(
                .playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP, .allowAirPlay]
            )
        case .playing:
            try session.setCategory(.playback, mode: .default)
        }
        #endif
    }

    func setActive(_ isActive: Bool) throws {
        #if os(iOS)
        try AVAudioSession.sharedInstance().setActive(isActive, options: isActive ? [] : .notifyOthersOnDeactivation)
        #endif
    }
}
