import CoreKit
import Foundation
import UniformTypeIdentifiers

/// The files of a drop: those of the Finder by their address, a picture dragged out of a page by its content.
@MainActor
enum SempDroppedFiles {

    static func read(_ providers: [NSItemProvider]) async -> SempReadFiles {
        var sources: [SempFileSource] = []
        for provider in providers {
            guard !Task.isCancelled else { break }
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                do {
                    let url = try await url(of: provider)
                    if !url.hasDirectoryPath { sources.append(.file(url)) }
                } catch {
                    sources.append(.unreadable)
                }
            } else if let type = provider.registeredContentTypes.first(where: { $0.conforms(to: .image) }) {
                do {
                    let data = try await data(of: provider, type: type)
                    let name = provider.suggestedName ?? SempFileIntake.pictureName()
                    sources.append(.picture(data, name: name, type: type))
                } catch {
                    sources.append(.unreadable)
                }
            }
        }
        return await SempFileIntake.read(sources)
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
