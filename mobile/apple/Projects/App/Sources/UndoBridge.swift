import CoreKit
import DesignSystem
import SwiftUI

/// Hands the changes of the scene to the window's undo manager, so a shake of the phone, ⌘Z and the Edit menu take
/// back and repeat them whichever screen is showing. The manager names each one in its "Undo …" alert and menu, and a
/// change that cannot be taken back is reported.
struct UndoBridge: ViewModifier {

    // MARK: - Dependencies
    let model: any UndoModel
    @Environment(\.undoManager)
    private var undoManager

    // MARK: - Properties
    /// The undo manager does not keep the target of its entries, so the registrar lives as long as the scene's view.
    @State private var registrar: UndoRegistrar
    @State private var refused = false

    // MARK: - Init
    init(model: any UndoModel) {
        self.model = model
        _registrar = State(initialValue: UndoRegistrar(model: model))
    }

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .shakesToUndo()
            .task(id: undoManager.map(ObjectIdentifier.init)) {
                guard let undoManager else { return }
                undoManager.levelsOfUndo = UndoRegistrar.levels
                for await kind in model.recordings() { registrar.register(kind, back: true, in: undoManager) }
            }
            .task {
                for await _ in model.failures() { refused = true }
            }
            .alert(Text("undo.failed.title"), isPresented: $refused) {
                Button(role: .cancel) {} label: { Text("undo.failed.done") }
            } message: {
                Text("undo.failed.message")
            }
    }
}

/// Registers a stored change as the newest the undo manager can take back; undone, the handler registers the change
/// for a redo, and redone, for an undo again.
@MainActor
final class UndoRegistrar {

    // MARK: - Properties
    /// How many changes the manager keeps, as many as the center does.
    static let levels = 50
    private let model: any UndoModel

    // MARK: - Init
    init(model: any UndoModel) {
        self.model = model
    }

    // MARK: - Methods
    func register(_ kind: UndoKind, back: Bool, in manager: UndoManager) {
        manager.registerUndo(withTarget: self) { target in
            MainActor.assumeIsolated {
                if back { target.model.undo() } else { target.model.redo() }
                target.register(kind, back: !back, in: manager)
            }
        }
        manager.setActionName(kind.actionName)
    }
}

// MARK: - Names
extension UndoKind {

    /// The name the system puts in its "Undo …" and "Redo …" alert and menu items.
    var actionName: String {
        switch self {
        case .addTask: String(localized: "undo.addTask")
        case .deleteTask: String(localized: "undo.deleteTask")
        case .editTask: String(localized: "undo.editTask")
        case .completeTask: String(localized: "undo.completeTask")
        case .flagTask: String(localized: "undo.flagTask")
        case .moveTask: String(localized: "undo.moveTask")
        case .editItem: String(localized: "undo.editItem")
        case .deleteItem: String(localized: "undo.deleteItem")
        case .addItem: String(localized: "undo.addItem")
        case .moveItem: String(localized: "undo.moveItem")
        case .markMail: String(localized: "undo.markMail")
        case .flagMail: String(localized: "undo.flagMail")
        case .archiveMail: String(localized: "undo.archiveMail")
        case .trashMail: String(localized: "undo.trashMail")
        }
    }
}
