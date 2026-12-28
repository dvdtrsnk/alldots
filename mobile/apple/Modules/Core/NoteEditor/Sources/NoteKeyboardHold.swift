import SwiftUI

/// Keeps the keyboard up while editing moves from one block's editor to the next one's. The editor being left is
/// removed from the screen before the next takes the focus, and with no editor holding it the keyboard would go down
/// and come up again; a hidden field takes the focus in between, in the same turn, and lets go as soon as the next
/// editor has taken it. The keys pressed meanwhile reach the hidden field, so it hands them on to that editor: someone
/// typing on right after Return loses none of them, however late the next editor comes.
@MainActor
final class NoteKeyboardHold {

    // MARK: - Dependencies
    private let window: Duration

    // MARK: - State
    #if canImport(UIKit)
    fileprivate weak var field: UITextField?
    #endif
    private var release: Task<Void, Never>?
    /// What was typed while the hidden field held the keyboard, for the next editor.
    private var caught = ""
    /// The editor taking the focus, which gets what was typed. It is let go of once it has the keyboard: it leads back
    /// to the screen, which holds this.
    private var receiver: (@MainActor (String) -> Void)?
    /// Set while the hidden field refuses to give up the keyboard to anything but an editor taking the focus.
    fileprivate private(set) var isPinned = false

    // MARK: - Init
    init(window: Duration = .milliseconds(600)) {
        self.window = window
    }

    isolated deinit {
        release?.cancel()
    }

    // MARK: - Methods
    /// Editing is about to move to another block: the hidden field takes the keyboard before the editor in use is
    /// replaced, so that no turn of the run loop ends with no field holding it.
    func holdForMove() {
        hold()
    }

    private func hold() {
        #if canImport(UIKit)
        guard let field, field.window != nil else { return }
        isPinned = true
        receiver = nil
        field.becomeFirstResponder()
        release?.cancel()
        release = Task { [weak self] in
            try? await Task.sleep(for: self?.window ?? .milliseconds(600))
            guard !Task.isCancelled else { return }
            self?.giveUp()
        }
        #endif
    }

    /// An editor is about to take the focus: the hidden field may lose it now, and `receiver` gets what was typed until
    /// it does.
    func letGo(to receiver: @escaping @MainActor (String) -> Void) {
        isPinned = false
        self.receiver = receiver
        if !isHolding { handOn() }
    }

    /// Keeps `typed` for the next editor, in front of what the hidden field takes from now on.
    func keep(_ typed: String) {
        caught += typed
    }

    /// The hidden field lost the keyboard: what was typed goes to the editor that took it.
    fileprivate func ended() {
        collect()
        handOn()
    }

    /// Return in the hidden field, which itself takes no line break.
    fileprivate func returned() {
        collect()
        caught += "\n"
    }

    private func collect() {
        #if canImport(UIKit)
        caught += field?.text ?? ""
        field?.text = ""
        #endif
    }

    private func handOn() {
        guard let receiver else { return }
        self.receiver = nil
        // The move is over: its time running out would throw away what is kept for the next one.
        release?.cancel()
        guard !caught.isEmpty else { return }
        let typed = caught
        caught = ""
        receiver(typed)
    }

    /// No editor took the focus in time: the keyboard goes down.
    private func giveUp() {
        #if canImport(UIKit)
        isPinned = false
        field?.resignFirstResponder()
        #endif
        receiver = nil
        caught = ""
    }

    /// Whether the hidden field holds the keyboard now.
    var isHolding: Bool {
        #if canImport(UIKit)
        field?.isFirstResponder ?? false
        #else
        false
        #endif
    }
}

// MARK: - Environment
private struct NoteKeyboardHoldKey: EnvironmentKey {

    static let defaultValue: NoteKeyboardHold? = nil
}

// MARK: - Values
extension EnvironmentValues {

    var noteKeyboardHold: NoteKeyboardHold? {
        get { self[NoteKeyboardHoldKey.self] }
        set { self[NoteKeyboardHoldKey.self] = newValue }
    }
}

// MARK: - View
extension View {

    /// Keeps the keyboard up with `hold` while editing in the view moves from one of `viewModel`'s blocks to another.
    @MainActor
    func noteKeyboardHeld(by hold: NoteKeyboardHold, for viewModel: NoteEditorViewModel) -> some View {
        background { NoteKeyboardHoldField(hold: hold) }
            .environment(\.noteKeyboardHold, hold)
            .onAppear { viewModel.willMoveEditing = { hold.holdForMove() } }
    }
}

// MARK: - Field
/// The hidden field the keyboard is held with.
struct NoteKeyboardHoldField: View {

    let hold: NoteKeyboardHold

    var body: some View {
        #if canImport(UIKit)
        Representable(hold: hold).frame(width: 1, height: 1).opacity(0).accessibilityHidden(true)
        #else
        EmptyView()
        #endif
    }

    #if canImport(UIKit)
    private struct Representable: UIViewRepresentable {

        let hold: NoteKeyboardHold

        func makeCoordinator() -> Coordinator { Coordinator(hold: hold) }

        func makeUIView(context: Context) -> UITextField {
            let field = UITextField()
            field.delegate = context.coordinator
            field.autocorrectionType = .no
            field.inputAssistantItem.leadingBarButtonGroups = []
            field.inputAssistantItem.trailingBarButtonGroups = []
            hold.field = field
            return field
        }

        func updateUIView(_ field: UITextField, context: Context) {
            hold.field = field
        }

        /// Keeps the field from resigning while it holds the keyboard.
        @MainActor
        final class Coordinator: NSObject, UITextFieldDelegate {

            let hold: NoteKeyboardHold

            init(hold: NoteKeyboardHold) {
                self.hold = hold
            }

            func textFieldShouldEndEditing(_ textField: UITextField) -> Bool {
                !hold.isPinned
            }

            func textFieldShouldReturn(_ textField: UITextField) -> Bool {
                hold.returned()
                return false
            }

            func textFieldDidEndEditing(_ textField: UITextField) {
                hold.ended()
            }
        }
    }
    #endif
}
