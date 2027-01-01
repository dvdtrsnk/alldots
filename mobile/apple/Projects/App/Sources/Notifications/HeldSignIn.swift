import Foundation

/// The sign-in whose notifications and alarms the device holds: the latest one a scene reported. Every window learns of
/// the end of a session on its own, so a scene can go on showing an older sign-in, or one that ended, until the server
/// refuses a call of it. What such a scene reports counts for nothing.
@MainActor
struct HeldSignIn {

    // MARK: - State
    /// Its number (`SessionUser.signIn`), nil while nobody is signed in.
    private var number: Int?
    /// The latest sign-in that ended.
    private var ended: Int?
    /// What stands for the scenes that show its tabs; a scene that is gone leaves it by itself.
    private let scenes = NSHashTable<AnyObject>.weakObjects()

    // MARK: - Methods
    /// A scene shows the tabs of the sign-in `reported`. Answers whether the device holds that one now, which it does
    /// not when it ended or a later one was reported.
    mutating func report(_ reported: Int?, by scene: AnyObject?) -> Bool {
        if let reported {
            if let ended, reported <= ended { return false }
            if let number, reported < number { return false }
        }
        if reported != number { scenes.removeAllObjects() }
        if let scene { scenes.add(scene) }
        number = reported
        return true
    }

    /// The sign-in `shown` ended, nil for a caller that showed nobody. Answers whether what the device holds ended with
    /// it, which it did not when it belongs to a later sign-in.
    mutating func end(of shown: Int?) -> Bool {
        if isLater(than: shown) { return false }
        ended = [ended, number, shown].compactMap { $0 }.max()
        number = nil
        return true
    }

    /// A caller that showed nobody saw that no session was stored, so the held one ended too, unless a scene shows its
    /// tabs: that one signed in since, or learns of the end itself.
    private func isLater(than shown: Int?) -> Bool {
        guard let number else { return false }
        if let shown { return shown < number }
        return !scenes.allObjects.isEmpty
    }
}
