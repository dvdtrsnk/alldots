import CoreKit
import DesignSystem
import PDFKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Which picker a capture's file comes from.
enum CaptureFilePicking: Equatable {

    case photo
    case file
    case scan
}

// MARK: - Pickers
extension View {

    /// Shows the photo library, the file importer or the document scanner while `picking` names it, and hands what
    /// the person picked to `onFile` or, for a scan, its pages to `onScan`. A photo or a file whose bytes cannot be
    /// read, and a scan that `onScan` could not keep (it answers false), call `onUnreadable`.
    func captureFilePickers(
        _ picking: Binding<CaptureFilePicking?>,
        onFile: @escaping @MainActor (CaptureFile, InboxCaptureSource) -> Void,
        onScan: @escaping @MainActor ([PDFPage]) -> Bool,
        onUnreadable: @escaping @MainActor () -> Void
    ) -> some View {
        modifier(
            CaptureFilePickersModifier(picking: picking, onFile: onFile, onScan: onScan, onUnreadable: onUnreadable)
        )
    }
}

private struct CaptureFilePickersModifier: ViewModifier {

    // MARK: - Dependencies
    @Binding var picking: CaptureFilePicking?
    let onFile: @MainActor (CaptureFile, InboxCaptureSource) -> Void
    let onScan: @MainActor ([PDFPage]) -> Bool
    let onUnreadable: @MainActor () -> Void

    // MARK: - State
    @State private var photo: PhotosPickerItem?

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .photosPicker(isPresented: shown(.photo), selection: $photo, matching: .images)
            .fileImporter(isPresented: shown(.file), allowedContentTypes: CaptureFile.acceptedTypes) { result in
                pickFile(result)
            }
            .documentScanner(isPresented: shown(.scan), onFinish: { pages in
                if !onScan(pages) { onUnreadable() }
            }, onFail: onUnreadable)
            .onChange(of: photo) { _, item in pickPhoto(item) }
    }

    /// Whether the picker `kind` is shown; closing it clears `picking`.
    private func shown(_ kind: CaptureFilePicking) -> Binding<Bool> {
        Binding(get: { picking == kind }, set: { if !$0, picking == kind { picking = nil } })
    }

    private func pickPhoto(_ item: PhotosPickerItem?) {
        guard let item else { return }
        photo = nil
        let name = String(
            format: String(localized: "journal.capture.photoName", bundle: .module),
            ClockTime.string(from: .now)
        )
        Task {
            do {
                guard let data = try await item.loadTransferable(type: Data.self) else {
                    onUnreadable()
                    return
                }
                let type = item.supportedContentTypes.first { $0.conforms(to: .image) }
                onFile(try CaptureFile.photo(data, type: type, named: name), .photoLibrary)
            } catch {
                onUnreadable()
            }
        }
    }

    private func pickFile(_ result: Result<URL, Error>) {
        // A cancelled picker answers with no URL and nothing to report.
        guard case .success(let url) = result else { return }
        Task {
            do {
                let file = try await Task.detached(operation: { try CaptureFile.read(url) }).value
                onFile(file, .files)
            } catch {
                onUnreadable()
            }
        }
    }
}
