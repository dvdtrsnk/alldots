import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Keeps the keyboard up while editing moves from one block's editor to the next one's. The editor being left is
/// removed from the screen before the next takes the focus, and with no editor holding it the keyboard would go down
/// and come up again; a hidden field takes the focus in between, in the same turn, and lets go as soon as the next
/// editor has taken it.
@MainActor
final class NoteKeyboardHold {

    // MARK: - Dependencies
    /// The id of the block being edited now, nil when editing has ended.
    var editingBlockId: () -> String? = { nil }
    private let window: Duration

    // MARK: - State
    #if canImport(UIKit)
    fileprivate weak var field: UITextField?
    #endif
    private var release: Task<Void, Never>?

    // MARK: - Init
    init(window: Duration = .milliseconds(600)) {
        self.window = window
    }

    // MARK: - Methods
    /// The editor of `blockId` goes away: when editing goes on in another block, the hidden field holds the keyboard
    /// until that block's editor takes it, or for the `window` at most.
    func editorLeft(_ blockId: String) {
        guard let editing = editingBlockId(), editing != blockId else { return }
        hold()
    }

    /// Editing is about to move to another block: the hidden field takes the keyboard before the editor in use is
    /// replaced, so that no turn of the run loop ends with no field holding it.
    func holdForMove() {
        hold()
    }

    private func hold() {
        #if canImport(UIKit)
        guard let field, field.window != nil else { return }
        field.becomeFirstResponder()
        release?.cancel()
        release = Task { [weak self] in
            try? await Task.sleep(for: self?.window ?? .milliseconds(600))
            guard !Task.isCancelled else { return }
            self?.field?.resignFirstResponder()
        }
        #endif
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

extension EnvironmentValues {

    var noteKeyboardHold: NoteKeyboardHold? {
        get { self[NoteKeyboardHoldKey.self] }
        set { self[NoteKeyboardHoldKey.self] = newValue }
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

        func makeUIView(context: Context) -> UITextField {
            let field = UITextField()
            field.autocorrectionType = .no
            field.inputAssistantItem.leadingBarButtonGroups = []
            field.inputAssistantItem.trailingBarButtonGroups = []
            hold.field = field
            return field
        }

        func updateUIView(_ field: UITextField, context: Context) {
            hold.field = field
        }
    }
    #endif
}
