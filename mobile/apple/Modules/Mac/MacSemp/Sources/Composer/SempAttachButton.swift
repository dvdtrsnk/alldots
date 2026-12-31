import AppKit
import CoreKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The button that adds a file to the message, with the system's own ways to get one: the photo library, the files and
/// the camera of an iPhone or iPad (Continuity Camera), which the system adds to the menu by itself.
struct SempAttachButton: View {

    // MARK: - Dependencies
    /// Takes the files read; a failure to read one is reported instead.
    let take: @MainActor (Result<[SempPickedFile], Error>) -> Void
    /// Holds the files still being read.
    let reads: PendingReads

    // MARK: - Properties
    @State private var isPickingPhotos = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var isPickingFiles = false

    // MARK: - Body
    var body: some View {
        SempAttachMenuButton(
            pickPhotos: { isPickingPhotos = true },
            pickFiles: { isPickingFiles = true },
            take: take
        )
        .frame(width: 26, height: 24)
        .help(Text("semp.attach.menu", bundle: .module))
        .photosPicker(isPresented: $isPickingPhotos, selection: $photos, matching: .images)
        .onChange(of: photos) { _, picked in
            guard !picked.isEmpty else { return }
            photos = []
            readPhotos(picked)
        }
        .fileImporter(
            isPresented: $isPickingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true
        ) { result in
            switch result {
            case .success(let urls): readFiles(urls)
            case .failure(let error): take(.failure(error))
            }
        }
    }

    // MARK: - Reading
    // A read holds nothing that holds `reads`, so that closing the conversation cancels it.
    func readFiles(_ urls: [URL]) {
        reads.start { [take] in
            let files = await Task.detached { Result { try urls.map(SempFileIntake.read) } }.value
            guard !Task.isCancelled else { return }
            take(files)
        }
    }

    private func readPhotos(_ picked: [PhotosPickerItem]) {
        reads.start { [take] in
            let files = await Self.read(picked)
            // A conversation closed meanwhile takes no file.
            guard !Task.isCancelled else { return }
            take(files)
        }
    }

    // MARK: - Private
    private static func read(_ items: [PhotosPickerItem]) async -> Result<[SempPickedFile], Error> {
        do {
            var files: [SempPickedFile] = []
            for (index, item) in items.enumerated() {
                let type = item.supportedContentTypes.first ?? .jpeg
                guard let data = try await item.loadTransferable(type: Data.self) else {
                    throw CocoaError(.fileReadUnknown)
                }
                let name = SempFileIntake.pictureName() + (index == 0 ? "" : "-\(index + 1)")
                files.append(try SempFileIntake.image(data, name: name, type: type))
            }
            return .success(files)
        } catch {
            return .failure(error)
        }
    }
}

/// An AppKit button, because Continuity Camera adds its items only to an `NSMenu`, and hands the picture to the view
/// that has the keyboard.
private struct SempAttachMenuButton: NSViewRepresentable {

    let pickPhotos: @MainActor () -> Void
    let pickFiles: @MainActor () -> Void
    let take: @MainActor (Result<[SempPickedFile], Error>) -> Void

    func makeNSView(context: Context) -> SempAttachControl { SempAttachControl() }

    func updateNSView(_ view: SempAttachControl, context: Context) {
        view.pickPhotos = pickPhotos
        view.pickFiles = pickFiles
        view.take = take
    }
}

final class SempAttachControl: NSButton, @MainActor NSServicesMenuRequestor {

    // MARK: - Properties
    var pickPhotos: @MainActor () -> Void = {}
    var pickFiles: @MainActor () -> Void = {}
    var take: @MainActor (Result<[SempPickedFile], Error>) -> Void = { _ in }

    // MARK: - Init
    init() {
        super.init(frame: .zero)
        isBordered = false
        title = ""
        image = NSImage(systemSymbolName: "plus", accessibilityDescription: nil)
        imagePosition = .imageOnly
        contentTintColor = .secondaryLabelColor
        setAccessibilityLabel(String(localized: "semp.attach.menu", bundle: .module))
        setAccessibilityIdentifier(MacSempIdentifiers.attach)
        target = self
        action = #selector(showMenu)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Menu
    func makeMenu() -> NSMenu {
        let menu = NSMenu()
        for (key, symbol, action) in [
            (String(localized: "semp.attach.photos", bundle: .module), "photo", #selector(photos)),
            (String(localized: "semp.attach.files", bundle: .module), "doc", #selector(files))
        ] {
            let item = NSMenuItem(title: key, action: action, keyEquivalent: "")
            item.target = self
            item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
            menu.addItem(item)
        }
        menu.addItem(.separator())
        // The system fills this item with the nearby devices and what they can take.
        let device = NSMenuItem(title: "", action: nil, keyEquivalent: "")
        device.identifier = NSMenuItem.importFromDeviceIdentifier
        menu.addItem(device)
        return menu
    }

    @objc
    private func showMenu() {
        window?.makeFirstResponder(self)
        makeMenu().popUp(positioning: nil, at: NSPoint(x: 0, y: bounds.maxY + 4), in: self)
    }

    @objc
    private func photos() { pickPhotos() }

    @objc
    private func files() { pickFiles() }

    // MARK: - Continuity Camera
    override var acceptsFirstResponder: Bool { true }

    override func validRequestor(
        forSendType sendType: NSPasteboard.PasteboardType?, returnType: NSPasteboard.PasteboardType?
    ) -> Any? {
        if sendType == nil, let returnType, let type = UTType(returnType.rawValue),
           type.conforms(to: .image) || type.conforms(to: .pdf) {
            return self
        }
        return super.validRequestor(forSendType: sendType, returnType: returnType)
    }

    func writeSelection(to pboard: NSPasteboard, types: [NSPasteboard.PasteboardType]) -> Bool { false }

    func readSelection(from pboard: NSPasteboard) -> Bool {
        do {
            let files = try SempFileIntake.read(pboard)
            guard !files.isEmpty else { return false }
            take(.success(files))
        } catch {
            take(.failure(error))
        }
        return true
    }
}
