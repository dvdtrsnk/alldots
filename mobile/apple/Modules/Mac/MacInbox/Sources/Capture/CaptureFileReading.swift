import Foundation

/// A file the person gave to the Inbox, which is still to be read. A large one, or one in the cloud, takes a while, so
/// whoever takes it counts it as written until then.
struct CaptureFileReading {

    // MARK: - Properties
    /// Whether it was given with others, of which an Inbox item takes one.
    let isOneOfMany: Bool
    private let read: @MainActor () async throws(CaptureFileProblem) -> CaptureFile

    // MARK: - Init
    init(isOneOfMany: Bool = false, read: @escaping @MainActor () async throws(CaptureFileProblem) -> CaptureFile) {
        self.isOneOfMany = isOneOfMany
        self.read = read
    }

    // MARK: - Reading
    @MainActor
    func result() async -> Result<CaptureFile, CaptureFileProblem> {
        do throws(CaptureFileProblem) {
            return .success(try await read())
        } catch {
            return .failure(error)
        }
    }
}

// MARK: - Sources
extension CaptureFileReading {

    /// The first of the files that were dropped; nil when there is none.
    @MainActor
    init?(_ providers: [NSItemProvider]) {
        guard let provider = providers.first else { return nil }
        self.init(isOneOfMany: providers.count > 1) { () throws(CaptureFileProblem) in
            try await CaptureFile.read(provider)
        }
    }

    init(_ paste: CapturePaste) {
        switch paste {
        case .picture(let data):
            self.init { () throws(CaptureFileProblem) in
                try await CaptureFile.read(data, named: CaptureFile.pictureName, source: .files)
            }
        case .files(let urls):
            self.init(isOneOfMany: urls.count > 1) { () throws(CaptureFileProblem) in
                try await CaptureFile.read(urls[0])
            }
        }
    }
}
