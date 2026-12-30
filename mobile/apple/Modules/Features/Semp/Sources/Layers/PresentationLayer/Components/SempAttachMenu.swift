import DesignSystem
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The "+" button of the composer: the system's pickers for photos, the camera and files. Each file picked goes to
/// `onPick`; one that cannot be read reports through `onUnreadable`.
struct SempAttachMenu: View {

    // MARK: - Dependencies
    let onPick: (SempPickedFile) -> Void
    let onUnreadable: () -> Void

    // MARK: - State
    @State private var pickingPhotos = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var pickingFiles = false
    @State private var takingPhoto = false

    // MARK: - Body
    var body: some View {
        Menu {
            Button { pickingPhotos = true } label: {
                Label { Text("semp.attach.photos", bundle: .module) } icon: { Image(systemName: "photo.on.rectangle") }
            }
            .accessibilityIdentifier(SempIdentifiers.attachPhotos)
            #if os(iOS)
            if CameraPicker.isSupported {
                Button { takingPhoto = true } label: {
                    Label { Text("semp.attach.camera", bundle: .module) } icon: { Image(systemName: "camera") }
                }
                .accessibilityIdentifier(SempIdentifiers.attachCamera)
            }
            #endif
            Button { pickingFiles = true } label: {
                Label { Text("semp.attach.files", bundle: .module) } icon: { Image(systemName: "folder") }
            }
            .accessibilityIdentifier(SempIdentifiers.attachFiles)
        } label: {
            Image(systemName: "plus")
                .font(.title3.weight(.medium))
                .frame(width: 36, height: 36)
                .contentShape(Rectangle())
        }
        .foregroundStyle(.secondary)
        .accessibilityLabel(Text("semp.attach.menu", bundle: .module))
        .accessibilityIdentifier(SempIdentifiers.attach)
        .photosPicker(isPresented: $pickingPhotos, selection: $photos, maxSelectionCount: 10, matching: .images)
        .onChange(of: photos) { _, items in pick(items) }
        .fileImporter(
            isPresented: $pickingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true,
            onCompletion: pickFiles
        )
        .cameraCapture(isPresented: $takingPhoto) { data in
            onPick(SempPickedFile(name: photoName(), mimeType: SempPickedFile.jpegType, data: data))
        }
    }
}

// MARK: - Private
private extension SempAttachMenu {

    func photoName() -> String {
        String(
            format: String(localized: "semp.attach.photoName", bundle: .module),
            locale: .current,
            Date.now.formatted(.verbatim(
                "\(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)).\(minute: .twoDigits)",
                locale: .current, timeZone: .current, calendar: .current
            ))
        )
    }

    func pick(_ items: [PhotosPickerItem]) {
        guard !items.isEmpty else { return }
        photos = []
        let name = photoName()
        Task {
            for (index, item) in items.enumerated() {
                do {
                    guard let data = try await item.loadTransferable(type: Data.self) else {
                        onUnreadable()
                        continue
                    }
                    let type = item.supportedContentTypes.first { $0.conforms(to: .image) }
                    let stem = (name as NSString).deletingPathExtension
                    let suffix = items.count > 1 ? " \(index + 1)" : ""
                    let fileName = "\(stem)\(suffix).\(type?.preferredFilenameExtension ?? "jpg")"
                    onPick(SempPickedFile.converting(data, type: type, name: fileName))
                } catch {
                    onUnreadable()
                }
            }
        }
    }

    func pickFiles(_ result: Result<[URL], Error>) {
        // A cancelled picker answers with no URL and nothing to report.
        guard case .success(let urls) = result else { return }
        Task {
            for url in urls {
                do {
                    onPick(try await Task.detached { try SempPickedFile.read(url) }.value)
                } catch {
                    onUnreadable()
                }
            }
        }
    }
}
