import Combine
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
                for await kind in model.recordings() {
                    registrar.register(kind, back: true, in: undoManager)
                    followShake()
                }
            }
            #if os(iOS)
                .onReceive(UndoBridge.editingChanges) { _ in
                    // The keyboard's owner and the screen's responder swap right after the notification.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { followShake() }
                }
                .onReceive(NotificationCenter.default.publisher(for: UITextView.textDidChangeNotification)) { _ in
                    // After the text view registered the typing itself.
                    DispatchQueue.main.async { followShake(clearing: true) }
                }
            #endif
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
///
/// A shake goes to the undo manager of the first responder, which is a text input's own while it has the keyboard, so
/// the registrar keeps what it registered and moves it into the manager that receives the shake (`follow`).
@MainActor
final class UndoRegistrar {

    // MARK: - Properties
    /// How many changes the manager keeps, as many as the center does.
    static let levels = 50
    private let model: any UndoModel
    private weak var holder: UndoManager?
    private var undoable: [UndoKind] = []
    private var redoable: [UndoKind] = []

    // MARK: - Init
    init(model: any UndoModel) {
        self.model = model
    }

    // MARK: - Methods
    func register(_ kind: UndoKind, back: Bool, in manager: UndoManager) {
        holder = manager
        if back { undoable.append(kind) } else { redoable.append(kind) }
        add(kind, back: back, to: manager)
    }

    /// Moves what is registered into `manager`; the redo entries are dropped, as the manager only takes them while it
    /// undoes. `clearing` also removes what the manager holds that the registrar did not put there, such as the typing
    /// a text view registers itself, which would be undone against the text the shared layer lays out.
    func follow(_ manager: UndoManager, clearing: Bool = false) {
        if let old = holder, old !== manager {
            old.removeAllActions(withTarget: self)
        } else if holder === manager, !clearing {
            return
        }
        if clearing { manager.removeAllActions() }
        redoable = []
        holder = manager
        for kind in undoable { add(kind, back: true, to: manager) }
    }

    // MARK: - Private
    private func add(_ kind: UndoKind, back: Bool, to manager: UndoManager) {
        manager.registerUndo(withTarget: self) { [weak manager] target in
            MainActor.assumeIsolated {
                target.taken(kind, back: back)
                if back { target.model.undo() } else { target.model.redo() }
                if let next = target.holder ?? manager { target.register(kind, back: !back, in: next) }
            }
        }
        manager.setActionName(kind.actionName)
    }

    private func taken(_ kind: UndoKind, back: Bool) {
        if back, let index = undoable.lastIndex(of: kind) {
            undoable.remove(at: index)
        } else if !back, let index = redoable.lastIndex(of: kind) {
            redoable.remove(at: index)
        }
    }
}

#if os(iOS)
    extension UIResponder {

        private static weak var captured: UIResponder?

        @objc
        private func captureAsFirstResponder() { UIResponder.captured = self }

        /// The undo manager of the responder that receives a shake.
        static var shakeUndoManager: UndoManager? {
            captured = nil
            UIApplication.shared.sendAction(#selector(captureAsFirstResponder), to: nil, from: nil, for: nil)
            return captured?.undoManager
        }
    }
#endif

// MARK: - Shake
private extension UndoBridge {

    #if os(iOS)
    /// A text input that starts or ends editing changes who receives the shake.
    static var editingChanges: AnyPublisher<Notification, Never> {
        let names = [
            UITextField.textDidBeginEditingNotification, UITextField.textDidEndEditingNotification,
            UITextView.textDidBeginEditingNotification, UITextView.textDidEndEditingNotification
        ]
        return Publishers.MergeMany(names.map { NotificationCenter.default.publisher(for: $0) }).eraseToAnyPublisher()
    }
    #endif

    /// Moves the registered changes to the manager the next shake reaches.
    func followShake(clearing: Bool = false) {
        #if os(iOS)
            if let manager = UIResponder.shakeUndoManager { registrar.follow(manager, clearing: clearing) }
        #endif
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
        case .editNote: String(localized: "undo.editNote")
        }
    }
}
