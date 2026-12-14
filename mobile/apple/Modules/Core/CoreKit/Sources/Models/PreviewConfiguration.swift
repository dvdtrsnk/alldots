import Foundation

/// What a preview build knows about its thread's preview backend: the address, the sign-in of its test user and which
/// build it is. The build script writes them into the build's Info.plist; a normal build has none of the keys, so
/// `current` is `nil` there and no preview behaviour exists in it.
public struct PreviewConfiguration: Equatable, Sendable {

    // MARK: - Properties
    /// The preview backend's base URL, `https://host:port`; in `reachable` the first of the addresses that answers.
    public let serverURL: String
    /// The same backend on the Mac mini's own loopback, `http://127.0.0.1:port`, which only a simulator running on the
    /// Mini reaches; `nil` when the build has none.
    public let localServerURL: String?
    /// The thread's label, for example `T12`.
    public let label: String
    /// Which build of the thread this is, counted from 1.
    public let iteration: Int
    /// The preview user's sign-in; it exists only in the preview database.
    public let email: String
    public let password: String

    /// The preview of this process as the build script wrote it, or `nil` in a normal build.
    public static let current = PreviewConfiguration(info: Bundle.main.infoDictionary ?? [:])

    /// `current` with the first of its addresses that answers; the first read probes them one after the other for up
    /// to a few seconds, so it must not happen on the main thread.
    public static let reachable = current?.reaching(PreviewConfiguration.answers)

    // MARK: - Init
    public init(
        serverURL: String,
        localServerURL: String? = nil,
        label: String,
        iteration: Int,
        email: String,
        password: String
    ) {
        self.serverURL = serverURL
        self.localServerURL = localServerURL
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
        let local = (info["AlldotsPreviewLocalServerURL"] as? String).flatMap(Self.loopbackURL)
        self.init(
            serverURL: serverURL.hasSuffix("/") ? String(serverURL.dropLast()) : serverURL,
            localServerURL: local,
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

    // MARK: - Address choice
    /// This configuration with `serverURL` set to the first of its addresses `answers` says is reachable, the public
    /// one first; unchanged when none answers, so that the caller sees the unreachable backend as it is.
    public func reaching(_ answers: (String) -> Bool) -> PreviewConfiguration {
        for candidate in [serverURL, localServerURL].compactMap({ $0 }) where answers(candidate) {
            return PreviewConfiguration(
                serverURL: candidate, localServerURL: localServerURL, label: label, iteration: iteration,
                email: email, password: password
            )
        }
        return self
    }

    /// Whether `serverURL` answers `/healthz` with 200 within a moment; blocks the calling thread.
    static func answers(_ serverURL: String) -> Bool {
        guard let url = URL(string: serverURL + "/healthz") else { return false }
        var request = URLRequest(url: url)
        request.timeoutInterval = 1.5
        let done = DispatchSemaphore(value: 0)
        let box = Box()
        URLSession.shared.dataTask(with: request) { _, response, _ in
            box.ok = (response as? HTTPURLResponse)?.statusCode == 200
            done.signal()
        }.resume()
        _ = done.wait(timeout: .now() + 2)
        return box.ok
    }

    private final class Box: @unchecked Sendable {
        var ok = false
    }

    /// The address when it is plain HTTP to this machine's loopback, which is all the local address may be.
    private static func loopbackURL(_ value: String) -> String? {
        guard let url = URL(string: value), url.scheme == "http", url.host == "127.0.0.1" || url.host == "localhost"
        else { return nil }
        return value.hasSuffix("/") ? String(value.dropLast()) : value
    }
}
