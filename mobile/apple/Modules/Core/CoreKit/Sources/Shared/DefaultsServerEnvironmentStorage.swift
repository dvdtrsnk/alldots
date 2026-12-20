import Foundation
@preconcurrency internal import SharedSDK

/// The shared layer's `ServerEnvironmentStorage` in the user defaults: the key of the deployment the app signs in to,
/// which the debug menu chooses. Every scene of the process reads the same value.
///
/// A preview build forgets a choice made on an earlier build: each preview build starts on its own preview backend,
/// so that installing the next iteration is enough to try it, while a choice made in this build is kept.
final class DefaultsServerEnvironmentStorage: NSObject, SharedSDK.ServerEnvironmentStorage, @unchecked Sendable {

    // MARK: - Properties
    static let defaultKey = "cz.alldots.serverEnvironment"

    private let defaults: UserDefaults
    private let key: String
    private let previewStamp: String?
    private let stampKey: String

    // MARK: - Init
    init(
        defaults: UserDefaults = .standard,
        key: String = DefaultsServerEnvironmentStorage.defaultKey,
        preview: PreviewConfiguration? = .current
    ) {
        self.defaults = defaults
        self.key = key
        stampKey = "\(key).previewStamp"
        previewStamp = preview?.stamp
    }

    /// Forgets the stored choice, so that the next read finds the default deployment of the build.
    static func forgetChoice(in defaults: UserDefaults = .standard, key: String = defaultKey) {
        defaults.removeObject(forKey: key)
    }

    // MARK: - Protocol conformance
    func load() -> String? {
        if let previewStamp, defaults.string(forKey: stampKey) != previewStamp {
            defaults.removeObject(forKey: key)
            defaults.set(previewStamp, forKey: stampKey)
        }
        return defaults.string(forKey: key)
    }

    func save(key value: String) {
        defaults.set(value, forKey: key)
    }
}
