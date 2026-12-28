@preconcurrency internal import SharedSDK

/// The Kotlin `UndoCenter` of one scene as an `UndoModel`. The center belongs to the scene's `HomeSDK`, so this
/// bridge closes nothing.
@MainActor
final class SharedUndoModel {

    // MARK: - Dependencies
    private let center: SharedSDK.UndoCenter
    private let recorded: EffectQueue<UndoKind>
    private let failed: EffectQueue<FailureKind>

    // MARK: - Init
    init(_ center: SharedSDK.UndoCenter) {
        self.center = center
        recorded = EffectQueue(collecting: center.recorded, Self.kind)
        failed = EffectQueue(collecting: center.failed, FailureKind.init)
    }
}

// MARK: - Protocol conformance
extension SharedUndoModel: UndoModel {

    func recordings() -> AsyncStream<UndoKind> { recorded.stream() }

    func failures() -> AsyncStream<FailureKind> { failed.stream() }

    func undo() { center.undo() }

    func redo() { center.redo() }

    func clear() { center.clear() }
}

// MARK: - Mapping
extension SharedUndoModel {

    static func kind(_ kind: SharedSDK.UndoKind) -> UndoKind {
        switch kind {
        case .addTask: .addTask
        case .deleteTask: .deleteTask
        case .editTask: .editTask
        case .completeTask: .completeTask
        case .flagTask: .flagTask
        case .moveTask: .moveTask
        case .editItem: .editItem
        case .deleteItem: .deleteItem
        case .addItem: .addItem
        case .moveItem: .moveItem
        case .markMail: .markMail
        case .flagMail: .flagMail
        case .archiveMail: .archiveMail
        case .trashMail: .trashMail
        case .editNote: .editNote
        }
    }
}
