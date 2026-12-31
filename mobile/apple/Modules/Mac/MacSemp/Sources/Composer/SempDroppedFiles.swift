import Foundation
import UniformTypeIdentifiers

/// The files of a drop: those of the Finder by their address, a picture dragged out of a page by its content.
@MainActor
enum SempDroppedFiles {

    static func read(_ providers: [NSItemProvider]) async -> Result<[SempPickedFile], Error> {
        do {
            var files: [SempPickedFile] = []
            for provider in providers {
                if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                    let url = try await url(of: provider)
                    if !url.hasDirectoryPath {
                        files.append(try await Task.detached { try SempFileIntake.read(url) }.value)
                    }
                } else if let type = provider.registeredContentTypes.first(where: { $0.conforms(to: .image) }) {
                    let data = try await data(of: provider, type: type)
                    let name = provider.suggestedName ?? SempFileIntake.pictureName()
                    files.append(try SempFileIntake.image(data, name: name, type: type))
                }
            }
            return .success(files)
        } catch {
            return .failure(error)
        }
    }

    // MARK: - Private
    private static func url(of provider: NSItemProvider) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadObject(ofClass: URL.self) { url, error in
                if let url {
                    continuation.resume(returning: url)
                } else {
                    continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown))
                }
            }
        }
    }

    private static func data(of provider: NSItemProvider, type: UTType) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadDataRepresentation(for: type) { data, error in
                if let data {
                    continuation.resume(returning: data)
                } else {
                    continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown))
                }
            }
        }
    }
}
