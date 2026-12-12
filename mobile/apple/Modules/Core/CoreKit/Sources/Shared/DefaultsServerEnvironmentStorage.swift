import Foundation
@preconcurrency internal import SharedSDK

/// The shared layer's `ServerEnvironmentStorage` in the user defaults: the key of the deployment the app signs in to,
/// which the debug menu chooses. Every scene of the process reads the same value.
final class DefaultsServerEnvironmentStorage: NSObject, SharedSDK.ServerEnvironmentStorage, @unchecked Sendable {

    // MARK: - Properties
    private let defaults: UserDefaults
    private let key: String

    // MARK: - Init
    init(defaults: UserDefaults = .standard, key: String = "cz.alldots.serverEnvironment") {
        self.defaults = defaults
        self.key = key
    }

    // MARK: - Protocol conformance
    func load() -> String? {
        defaults.string(forKey: key)
    }

    func save(key value: String) {
        defaults.set(value, forKey: key)
    }
}
