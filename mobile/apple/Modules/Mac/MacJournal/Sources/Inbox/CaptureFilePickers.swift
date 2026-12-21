import CoreKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Which picker a file for the Inbox comes from.
enum CaptureFilePicking: Equatable {

    case photo
    case file
}

/// The two choices of an "attach" menu.
struct CapturePickerButtons: View {

    @Binding var picking: CaptureFilePicking?

    var body: some View {
        Button { picking = .photo } label: {
            Label { Text("journal.capture.photo", bundle: .module) } icon: { Image(systemName: "photo") }
        }
        Button { picking = .file } label: {
            Label { Text("journal.capture.file", bundle: .module) } icon: { Image(systemName: "doc") }
        }
    }
}

// MARK: - Pickers
extension View {

    /// Shows the photo library or the open panel while `picking` names it and hands what the person picked to
    /// `onFile`; nil for a photo or a file whose bytes cannot be read.
    func captureFilePickers(
        _ picking: Binding<CaptureFilePicking?>,
        onFile: @escaping @MainActor (CaptureFile?) -> Void
    ) -> some View {
        modifier(CaptureFilePickersModifier(picking: picking, onFile: onFile))
    }
}

private struct CaptureFilePickersModifier: ViewModifier {

    // MARK: - Dependencies
    @Binding var picking: CaptureFilePicking?
    let onFile: @MainActor (CaptureFile?) -> Void

    // MARK: - State
    @State private var photo: PhotosPickerItem?

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .photosPicker(isPresented: shown(.photo), selection: $photo, matching: .images)
            .fileImporter(isPresented: shown(.file), allowedContentTypes: [.item]) { result in
                // A cancelled panel answers with no URL and nothing to report.
                guard case .success(let url) = result else { return }
                Task { onFile(try? await CaptureFile.read(url)) }
            }
            .onChange(of: photo) { _, item in
                guard let item else { return }
                photo = nil
                Task { onFile(await read(item)) }
            }
    }

    /// Whether the picker `kind` is shown; closing it clears `picking`.
    private func shown(_ kind: CaptureFilePicking) -> Binding<Bool> {
        Binding(get: { picking == kind }, set: { if !$0, picking == kind { picking = nil } })
    }

    private func read(_ item: PhotosPickerItem) async -> CaptureFile? {
        guard let data = try? await item.loadTransferable(type: Data.self) else { return nil }
        let type = item.supportedContentTypes.first { $0.conforms(to: .image) }
        return CaptureFile.picture(data, type: type, time: ClockTime.string(from: .now), source: .photoLibrary)
    }
}
