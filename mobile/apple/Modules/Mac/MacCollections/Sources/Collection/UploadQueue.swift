import Combine
import CoreKit
import Foundation

/// The files dropped or picked at once, uploaded one after the other, because the shared ViewModel takes one at a
/// time.
@MainActor
final class UploadQueue: ObservableObject {

    // MARK: - Published Properties
    /// How many files of the current batch there are, and which one is on its way; nil while nothing is uploaded.
    @Published private(set) var progress: (current: Int, total: Int)?
    /// The name of a file that could not be read.
    @Published var unreadable: String?

    // MARK: - Properties
    private var waiting: [URL] = []
    private var isUploading = false

    // MARK: - Methods
    func add(_ urls: [URL], send: @escaping (CollectionAction) -> Void) {
        waiting += urls
        progress = (progress?.current ?? 0, (progress?.total ?? 0) + urls.count)
        advance(send)
    }

    /// Follows whether the collection is saving a file: once it is not, the next one goes.
    func follow(_ isCreating: Bool, send: @escaping (CollectionAction) -> Void) {
        guard !isCreating, isUploading else { return }
        isUploading = false
        advance(send)
    }

    // MARK: - Private
    private func advance(_ send: @escaping (CollectionAction) -> Void) {
        guard !isUploading else { return }
        guard !waiting.isEmpty else {
            progress = nil
            return
        }
        let url = waiting.removeFirst()
        isUploading = true
        progress = progress.map { ($0.current + 1, $0.total) }
        Task {
            do {
                let file = try await Task.detached { try UploadFile.read(url) }.value
                send(.write(.upload(filename: file.filename, mimeType: file.mimeType, base64: file.base64)))
            } catch {
                unreadable = url.lastPathComponent
                isUploading = false
                advance(send)
            }
        }
    }
}
