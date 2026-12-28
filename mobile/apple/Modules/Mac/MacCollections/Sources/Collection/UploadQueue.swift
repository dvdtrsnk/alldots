import Combine
import CoreKit
import Foundation
import MacKit

/// The files dropped or picked at once, uploaded one after the other, because the shared ViewModel takes one at a
/// time and drops what comes while it saves another. The queue holds the store, so a batch is finished also when its
/// page went away, but not once the session ended: the rest would go to whoever signs in next.
@MainActor
final class UploadQueue: ObservableObject {

    // MARK: - Published Properties
    /// How many files of the current batch there are, and which one is on its way; nil while nothing is uploaded.
    @Published private(set) var progress: (current: Int, total: Int)?
    /// Why files of the last batch are not in the collection, a sentence for each.
    @Published private(set) var failures: [String] = []

    // MARK: - Properties
    private var waiting: [URL] = []

    // MARK: - Methods
    func add(_ urls: [URL], to store: CollectionStore) {
        guard !urls.isEmpty else { return }
        waiting += urls
        let isRunning = progress != nil
        progress = (progress?.current ?? 0, (progress?.total ?? 0) + urls.count)
        guard !isRunning else { return }
        let session = MacPageWork.shared.endedSessions
        Task { await run(store, session: session) }
        MacPageWork.shared.keep(while: { self.progress != nil }, isRefused: { !self.failures.isEmpty })
    }

    func dismissFailures() { failures = [] }

    // MARK: - Private
    private func run(_ store: CollectionStore, session: Int) async {
        while !waiting.isEmpty {
            let url = waiting.removeFirst()
            progress = progress.map { ($0.current + 1, $0.total) }
            guard let file = await Task.detached(operation: { try? UploadFile.read(url) }).value else {
                failures.append(Self.sentence("collection.upload.unreadable", url.lastPathComponent))
                continue
            }
            // An item the person names meanwhile is saved first.
            await saved(store)
            guard MacPageWork.shared.endedSessions == session else { break }
            store.write(.write(.upload(filename: file.filename, mimeType: file.mimeType, base64: file.base64)))
            await saved(store)
            if let failure = store.currentState.uploadFailure {
                failures.append(Self.sentence("collection.upload.refused", file.filename, failure.kind.macMessage))
            }
        }
        waiting = []
        progress = nil
    }

    /// Waits until the collection is read and saves nothing; every request of the shared layer ends by a time limit.
    private func saved(_ store: CollectionStore) async {
        while store.currentState.creating || store.currentState.phase == .loading {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    private static func sentence(_ key: String.LocalizationValue, _ arguments: String...) -> String {
        String(format: String(localized: key, bundle: .module), locale: .current, arguments: arguments)
    }
}
