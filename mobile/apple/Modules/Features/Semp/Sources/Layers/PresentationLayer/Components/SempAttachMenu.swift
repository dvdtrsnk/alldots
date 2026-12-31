import CoreKit
import DesignSystem
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The "+" button of the composer: the system's pickers for photos, the camera and files. Each file picked goes to
/// `onPick`; one that cannot be read reports through `onUnreadable`. `reads` holds the files still being read.
struct SempAttachMenu: View {

    // MARK: - Dependencies
    let onPick: (SempPickedFile) -> Void
    let onUnreadable: () -> Void
    let reads: PendingReads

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
            if CameraPicker.isSupported {
                Button { takingPhoto = true } label: {
                    Label { Text("semp.attach.camera", bundle: .module) } icon: { Image(systemName: "camera") }
                }
                .accessibilityIdentifier(SempIdentifiers.attachCamera)
            }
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

// MARK: - Reading
extension SempAttachMenu {

    // A read holds only the two callbacks, never this menu and its `reads`, so that closing the chat cancels it.
    func pickFiles(_ result: Result<[URL], Error>) {
        // A cancelled picker does not call this, so a failure is a file the system could not hand over.
        guard case .success(let urls) = result else { return onUnreadable() }
        reads.start { [onPick, onUnreadable] in
            for url in urls {
                guard !Task.isCancelled else { return }
                let read = await Task.detached { Result { try SempPickedFile.read(url) } }.value
                guard !Task.isCancelled else { return }
                switch read {
                case .success(let file): onPick(file)
                case .failure: onUnreadable()
                }
            }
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
        reads.start { [onPick, onUnreadable] in
            for (index, item) in items.enumerated() {
                do {
                    let loaded = try await item.loadTransferable(type: Data.self)
                    // A chat closed meanwhile takes no file and reports nothing.
                    guard !Task.isCancelled else { return }
                    guard let data = loaded else {
                        onUnreadable()
                        continue
                    }
                    let type = item.supportedContentTypes.first { $0.conforms(to: .image) }
                    let stem = (name as NSString).deletingPathExtension
                    let suffix = items.count > 1 ? " \(index + 1)" : ""
                    let fileName = "\(stem)\(suffix).\(type?.preferredFilenameExtension ?? "jpg")"
                    let file = await Task.detached {
                        SempPickedFile.converting(data, type: type, name: fileName)
                    }.value
                    guard !Task.isCancelled else { return }
                    onPick(file)
                } catch {
                    guard !Task.isCancelled else { return }
                    onUnreadable()
                }
            }
        }
    }
}
