import CoreKit
import Foundation
import Network

/// The preview build's own log: what it was configured with, what the network let through and how each sign-in ended.
/// It lives in a file the person can export from the banner, so that a failure on a phone can be read afterwards. The
/// preview user's password is never written to it.
@MainActor
final class PreviewLog: ObservableObject {

    // MARK: - Published Properties
    @Published private(set) var text = ""

    // MARK: - Properties
    let fileURL: URL
    private let maxCharacters = 150_000

    // MARK: - Init
    init(fileURL: URL = PreviewLog.defaultURL) {
        self.fileURL = fileURL
        text = (try? String(contentsOf: fileURL, encoding: .utf8)) ?? ""
    }

    nonisolated static var defaultURL: URL {
        let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory.appendingPathComponent("preview.log")
    }

    // MARK: - Recording
    func record(_ message: String) {
        text += "\(Self.timestamp()) \(message)\n"
        if text.count > maxCharacters {
            text = String(text.suffix(maxCharacters / 2))
            if let firstBreak = text.firstIndex(of: "\n") { text = String(text[text.index(after: firstBreak)...]) }
        }
        try? text.write(to: fileURL, atomically: true, encoding: .utf8)
    }

    func clear() {
        text = ""
        try? FileManager.default.removeItem(at: fileURL)
    }

    private static func timestamp() -> String {
        ISO8601DateFormatter().string(from: Date())
    }

    // MARK: - Diagnostics
    /// What this process is and how it is set up, then what the network does with each address the build knows.
    func recordEnvironment(configuration: PreviewConfiguration) async {
        let info = Bundle.main.infoDictionary ?? [:]
        record("---- preview diagnostics ----")
        record(
            "app \(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
                + " · \(ProcessInfo.processInfo.operatingSystemVersionString)"
        )
        record(
            "preview \(configuration.label) iteration \(configuration.iteration) · user \(configuration.email)"
        )
        record("address in use: \(configuration.serverURL) · local: \(configuration.localServerURL ?? "none")")
        record("network: \(await Self.networkPath())")
        var probes = [configuration.serverURL]
        if let local = configuration.localServerURL { probes.append(local) }
        for address in probes {
            record("GET \(address)/healthz → \(await Self.probe(address + "/healthz"))")
        }
        let internet = await Self.probe("https://api.alldots.app/healthz")
        record("GET https://api.alldots.app/healthz (plain internet) → \(internet)")
    }

    nonisolated static func probe(_ address: String) async -> String {
        guard let url = URL(string: address) else { return "not a URL" }
        var request = URLRequest(url: url)
        request.timeoutInterval = 6
        let started = Date()
        do {
            let (_, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? -1
            return "HTTP \(status) in \(Int(Date().timeIntervalSince(started) * 1000)) ms"
        } catch {
            let nsError = error as NSError
            return "\(nsError.domain) \(nsError.code): \(nsError.localizedDescription) after "
                + "\(Int(Date().timeIntervalSince(started) * 1000)) ms"
        }
    }

    nonisolated static func networkPath() async -> String {
        await withCheckedContinuation { continuation in
            let monitor = NWPathMonitor()
            let queue = DispatchQueue(label: "preview.log.path")
            nonisolated(unsafe) var finished = false
            monitor.pathUpdateHandler = { path in
                guard !finished else { return }
                finished = true
                monitor.cancel()
                let interfaces = path.availableInterfaces.map { "\($0.name)(\($0.type))" }.joined(separator: ",")
                let flags = [path.isExpensive ? "expensive" : nil, path.isConstrained ? "constrained" : nil]
                    .compactMap { $0 }.joined(separator: ",")
                continuation.resume(returning: "\(path.status) via \(interfaces) \(flags)")
            }
            monitor.start(queue: queue)
        }
    }
}
