import CoreKit
import Foundation

/// Hands the changes the app stores to one undo manager, which every window answers with, so ⌘Z and the Edit menu take
/// back and repeat the newest change whichever page or window made it. The typing in a text field goes to the same
/// manager and is undone in its order.
@MainActor
final class MacUndo {

    // MARK: - Properties
    let manager = UndoManager()
    /// Runs when a change could not be taken back.
    var refused: @MainActor () -> Void = {}
    private let model: any UndoModel
    /// The undo manager does not keep the target of its entries, so the registrar lives as long as this object.
    private let registrar: UndoRegistrar

    // MARK: - Init
    init(model: any UndoModel) {
        self.model = model
        registrar = UndoRegistrar(model: model)
        manager.levelsOfUndo = UndoRegistrar.levels
    }

    // MARK: - Methods
    /// Forgets the changes of a session that ended: they are not of the person who signs in next.
    func clear() {
        manager.removeAllActions()
        model.clear()
    }

    func start() {
        Task { [model, registrar, manager] in
            for await kind in model.recordings() { registrar.register(kind, back: true, in: manager) }
        }
        Task { [weak self, model] in
            for await _ in model.failures() { self?.refused() }
        }
    }
}
