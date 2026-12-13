import Foundation

/// What a preview build knows about its thread's preview backend: the address, the sign-in of its test user and which
/// build it is. The build script writes them into the build's Info.plist; a normal build has none of the keys, so
/// `current` is `nil` there and no preview behaviour exists in it.
public struct PreviewConfiguration: Equatable, Sendable {

    // MARK: - Properties
    /// The preview backend's base URL, `https://host:port`.
    public let serverURL: String
    /// The thread's label, for example `T12`.
    public let label: String
    /// Which build of the thread this is, counted from 1.
    public let iteration: Int
    /// The preview user's sign-in; it exists only in the preview database.
    public let email: String
    public let password: String

    /// The preview of this process, or `nil` in a normal build.
    public static let current = PreviewConfiguration(info: Bundle.main.infoDictionary ?? [:])

    // MARK: - Init
    public init(serverURL: String, label: String, iteration: Int, email: String, password: String) {
        self.serverURL = serverURL
        self.label = label
        self.iteration = iteration
        self.email = email
        self.password = password
    }

    /// Reads the keys of the build script; `nil` unless every one is present and the address is an HTTPS URL.
    public init?(info: [String: Any]) {
        guard
            let serverURL = info["AlldotsPreviewServerURL"] as? String,
            let label = info["AlldotsPreviewLabel"] as? String,
            let iteration = (info["AlldotsPreviewIteration"] as? String).flatMap(Int.init)
                ?? (info["AlldotsPreviewIteration"] as? Int),
            let email = info["AlldotsPreviewEmail"] as? String,
            let password = info["AlldotsPreviewPassword"] as? String,
            serverURL.hasPrefix("https://"), !label.isEmpty, !email.isEmpty, !password.isEmpty
        else { return nil }
        self.init(
            serverURL: serverURL.hasSuffix("/") ? String(serverURL.dropLast()) : serverURL,
            label: label,
            iteration: iteration,
            email: email,
            password: password
        )
    }

    // MARK: - Derived
    /// Differs for every build, so that a deployment chosen on an earlier build is not kept by the next one.
    public var stamp: String { "\(label)-\(iteration)" }

    /// The text of the banner a preview build shows while it uses the preview backend.
    public var bannerText: String { "PREVIEW \(label) · \(iteration)" }
}
