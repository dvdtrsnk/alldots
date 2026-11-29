import Combine
import CoreKit
import DesignSystem
import Foundation
import PDFKit

/// Thin adapter between the capture row of the diary's Inbox and its shared screen model: republishes the state and
/// forwards intents. A capture that went through bumps `captured`, so the row clears its text and the diary shows the
/// day again, and is reported to the app through `onCaptured`. It also changes and deletes the items already captured;
/// each change that went through bumps `changed`, so the diary shows the day again.
@MainActor
final class JournalCaptureViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any InboxCaptureScreenModel
    /// The app's hook for a capture that went through, which schedules its sending while the app is not running.
    private let onCaptured: @MainActor () -> Void

    // MARK: - Published Properties
    @Published private(set) var state: InboxCaptureState
    /// How many captures went through; the row and the diary react to each change.
    @Published private(set) var captured = 0
    /// How many changes of captured items went through.
    @Published private(set) var changed = 0
    /// Whether the last write asked for was a change of a captured item rather than a capture, which names what
    /// `state.failure` failed to do.
    private(set) var lastWriteWasChange = false

    // MARK: - Init
    init(model: any InboxCaptureScreenModel, onCaptured: @escaping @MainActor () -> Void) {
        self.model = model
        self.onCaptured = onCaptured
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.state = $0 },
            onEffect: { [weak self] effect in
                switch effect {
                case .captured:
                    self?.captured += 1
                    self?.onCaptured()
                case .changed:
                    self?.changed += 1
                }
            }
        )
    }

    func loadTypes() {
        model.send(.loadTypes)
    }

    func pickType(_ typeId: String?) {
        model.send(.pickType(typeId))
    }

    func attach(_ file: CaptureFile, source: InboxCaptureSource) {
        model.send(.attach(filename: file.filename, mimeType: file.mimeType, base64: file.base64, source: source))
    }

    /// Attaches the scanned `pages` as one PDF named for `date`, from the camera, as a picked file is attached; false
    /// when the PDF could not be made, with nothing attached.
    func attachScan(_ pages: [PDFPage], scannedAt date: Date) -> Bool {
        guard let scan = ScanDocument.file(pages: pages, scannedAt: date) else { return false }
        attach(CaptureFile(filename: scan.filename, mimeType: scan.mimeType, base64: scan.base64), source: .camera)
        return true
    }

    func removeAttachment() {
        model.send(.removeAttachment)
    }

    func submit(text: String, day: String, time: String) {
        lastWriteWasChange = false
        model.send(.submit(text: text, day: day, time: time))
    }

    // MARK: Captured items
    func editText(of itemId: String, to text: String) {
        lastWriteWasChange = true
        model.send(.editText(itemId: itemId, text: text))
    }

    func changeType(of itemId: String, to typeId: String) {
        lastWriteWasChange = true
        model.send(.changeType(itemId: itemId, typeId: typeId))
    }

    func changeTime(of itemId: String, to time: String) {
        lastWriteWasChange = true
        model.send(.changeTime(itemId: itemId, time: time))
    }

    func attach(_ file: CaptureFile, source: InboxCaptureSource, to itemId: String) {
        lastWriteWasChange = true
        model.send(
            .attachToItem(
                itemId: itemId,
                filename: file.filename,
                mimeType: file.mimeType,
                base64: file.base64,
                source: source
            )
        )
    }

    /// Attaches the scanned `pages` as one PDF to the item `itemId`; false when the PDF could not be made.
    func attachScan(_ pages: [PDFPage], scannedAt date: Date, to itemId: String) -> Bool {
        guard let scan = ScanDocument.file(pages: pages, scannedAt: date) else { return false }
        let file = CaptureFile(filename: scan.filename, mimeType: scan.mimeType, base64: scan.base64)
        attach(file, source: .camera, to: itemId)
        return true
    }

    func removeAttachment(_ attachmentId: String, from itemId: String) {
        lastWriteWasChange = true
        model.send(.removeItemAttachment(itemId: itemId, attachmentId: attachmentId))
    }

    func delete(_ itemId: String) {
        lastWriteWasChange = true
        model.send(.deleteItem(itemId: itemId))
    }

    func dismissFailure() {
        model.send(.dismissFailure)
    }
}
