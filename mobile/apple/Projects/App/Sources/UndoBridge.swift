import Combine
import CoreKit
import DesignSystem
import SwiftUI

/// Hands the changes of the scene to the window's undo manager, so a shake of the phone, ⌘Z and the Edit menu take
/// back and repeat them whichever screen is showing. The manager names each one in its "Undo …" alert and menu, and a
/// change that cannot be taken back is reported.
struct UndoBridge: ViewModifier {

    // MARK: - Dependencies
    /// The registrar of the window. It outlives this view, which goes with each session while the window's undo manager
    /// stays, and takes its entries out of every undo manager when it goes itself.
    let registrar: UndoRegistrar
    @Environment(\.undoManager)
    private var undoManager
    @State private var refused = false

    // MARK: - Body
    func body(content: Content) -> some View {
        content
            .shakesToUndo()
            .onChange(of: undoManager.map(ObjectIdentifier.init), initial: true) {
                undoManager?.levelsOfUndo = UndoRegistrar.levels
                registrar.beginSession(in: undoManager)
            }
            #if os(iOS)
                .background { UndoWindowReader(registrar: registrar).accessibilityHidden(true) }
                .onReceive(UndoBridge.editingChanges) { _ in
                    // The keyboard's owner and the screen's responder swap right after the notification.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { registrar.followShake() }
                }
                .onReceive(NotificationCenter.default.publisher(for: UITextView.textDidChangeNotification)) { _ in
                    // After the text view registered the typing itself.
                    DispatchQueue.main.async { registrar.followShake(clearing: true) }
                }
            #endif
            .task {
                for await _ in registrar.model.failures() { refused = true }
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
/// the registrar keeps what it registered and moves it into the manager that receives the shake (`follow`). Its entries
/// are in one manager at a time.
@MainActor
final class UndoRegistrar {

    // MARK: - Properties
    /// How many changes the manager keeps, as many as the center does.
    static let levels = 50
    let model: any UndoModel
    /// The undo manager of the window, which `clear` empties of everything.
    private weak var windowManager: UndoManager?
    /// Whether the session was cleared and the content of the next one is not shown yet.
    private var hasEnded = false
    #if os(iOS)
        /// The window of the scene's content; the last one while the content is out of any.
        weak var window: UIWindow?
    #endif
    /// Every undo manager this registrar ever registered in, without keeping it.
    private let managers = NSHashTable<UndoManager>.weakObjects()
    /// What the entries name as their target. An undo manager does not keep it, so `deinit` takes them out first.
    private let target = NSObject()
    private weak var holder: UndoManager?
    private var undoable: [UndoKind] = []
    private var redoable: [UndoKind] = []

    // MARK: - Init
    init(model: any UndoModel) {
        self.model = model
    }

    isolated deinit { withdraw() }

    // MARK: - Methods
    /// The signed-in content is shown in the window whose undo manager is `manager`. What was stored before there was
    /// one is registered.
    func beginSession(in manager: UndoManager?) {
        hasEnded = false
        guard let manager else { return }
        windowManager = manager
        if holder == nil, !undoable.isEmpty { move(to: manager) }
    }

    /// Registers each change as it is stored, until the surrounding task ends with the window. It goes on without the
    /// signed-in content: a change stored as a session ends is there for `clear`, and one that is told only after it is
    /// left out, as it is not of the next session.
    func observe() async {
        for await kind in model.recordings() where !hasEnded {
            if let windowManager {
                register(kind, back: true, in: windowManager)
                followShake()
            } else {
                undoable.append(kind)
            }
        }
    }

    /// Registers a change as the newest in `manager`, after the older ones when they were in another.
    func register(_ kind: UndoKind, back: Bool, in manager: UndoManager) {
        if manager !== holder { move(to: manager) }
        if back { undoable.append(kind) } else { redoable.append(kind) }
        add(kind, back: back, to: manager)
    }

    /// Moves what is registered into `manager`; the redo entries are dropped, as the manager only takes them while it
    /// undoes. `clearing` also removes what the manager holds that the registrar did not put there, such as the typing
    /// a text view registers itself, which would be undone against the text the shared layer lays out.
    func follow(_ manager: UndoManager, clearing: Bool = false) {
        if clearing { manager.removeAllActions() }
        if clearing || manager !== holder { move(to: manager) }
    }

    /// Leaves nothing to undo or redo of a session that ended: it is not of the person who signs in next.
    func clear() {
        windowManager?.removeAllActions()
        withdraw()
        undoable = []
        redoable = []
        hasEnded = true
        model.clear()
    }

    // MARK: - Private
    private func withdraw() {
        for manager in managers.allObjects { manager.removeAllActions(withTarget: target) }
        holder = nil
    }

    private func move(to manager: UndoManager) {
        withdraw()
        redoable = []
        holder = manager
        managers.add(manager)
        for kind in undoable { add(kind, back: true, to: manager) }
    }

    /// Adds the entry in a group of its own. In the group the manager opens for an event, changes that come together
    /// would be taken back together, and one moved on within the event would leave the group behind as an empty step.
    private func add(_ kind: UndoKind, back: Bool, to manager: UndoManager) {
        let groupsByEvent = manager.groupsByEvent
        manager.groupsByEvent = false
        manager.beginUndoGrouping()
        manager.registerUndo(withTarget: target) { [weak self] _ in
            MainActor.assumeIsolated { self?.take(kind, back: back) }
        }
        manager.setActionName(kind.actionName)
        manager.endUndoGrouping()
        manager.groupsByEvent = groupsByEvent
    }

    /// Takes the change back, or repeats it, and registers the opposite in the manager that runs the entry.
    private func take(_ kind: UndoKind, back: Bool) {
        if back, let index = undoable.lastIndex(of: kind) {
            undoable.remove(at: index)
        } else if !back, let index = redoable.lastIndex(of: kind) {
            redoable.remove(at: index)
        }
        if back { model.undo() } else { model.redo() }
        if let holder { register(kind, back: !back, in: holder) }
    }
}

// MARK: - Shake receiver
#if os(iOS)
    extension UIResponder {

        private static weak var captured: UIResponder?

        @objc
        private func captureAsFirstResponder() { UIResponder.captured = self }

        /// The responder that receives a shake, which is in the key window, whichever scene that belongs to.
        static var shakeReceiver: UIResponder? {
            captured = nil
            UIApplication.shared.sendAction(#selector(captureAsFirstResponder), to: nil, from: nil, for: nil)
            return captured
        }
    }

    // MARK: - Own windows
    extension UndoRegistrar {

        /// Moves what is registered to the undo manager of `receiver`, when that is in a window of this scene.
        func followShake(to receiver: UIResponder, clearing: Bool = false) {
            let shaken = sequence(first: receiver, next: { $0.next }).first { $0 is UIWindow } as? UIWindow
            guard let shaken, owns(shaken), let manager = receiver.undoManager else { return }
            follow(manager, clearing: clearing)
        }

        /// Whether `other` is the window of the scene's content or the one of Semp over it.
        private func owns(_ other: UIWindow) -> Bool {
            guard let window else { return false }
            return other === window || (other is SempLayerWindow && other.windowScene === window.windowScene)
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
}

// MARK: - Following
extension UndoRegistrar {

    /// Moves the registered changes to the manager the next shake reaches, when it reaches this scene.
    func followShake(clearing: Bool = false) {
        #if os(iOS)
            if let receiver = UIResponder.shakeReceiver { followShake(to: receiver, clearing: clearing) }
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
