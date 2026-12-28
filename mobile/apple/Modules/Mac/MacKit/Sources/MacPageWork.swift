import AppKit
import SwiftUI

/// The work of the pages that is not saved yet: the texts being typed and the writes on their way. Before the app quits
/// or the person signs out the texts are sent and the writes are waited for; what is then still not saved is asked
/// about.
@MainActor
public final class MacPageWork {

    public static let shared: MacPageWork = {
        let work = MacPageWork()
        MacOpenWork.shared.register(work)
        return work
    }()

    // MARK: - Properties
    private var editings: [Weak] = []
    private var writes = 0
    /// How many sessions ended, so that work that goes on without its page can tell that its session is over.
    public private(set) var endedSessions = 0
    /// A write that ended since the end was asked for was refused.
    private var hasRefusal = false
    /// How long the server is waited for before the person is asked.
    private let patience: Duration
    /// Whether the person leaves although something is not saved.
    private let leaves: @MainActor () async -> Bool

    private struct Weak { weak var editing: MacEditing? }

    // MARK: - Constants
    private static let interval = Duration.milliseconds(100)

    // MARK: - Init
    init(patience: Duration = .seconds(10), leaves: @escaping @MainActor () async -> Bool = MacPageWork.ask) {
        self.patience = patience
        self.leaves = leaves
    }

    /// Whether a write of a page is on its way.
    public var isWriting: Bool { writes > 0 }

    // MARK: - Methods
    fileprivate func follow(_ editing: MacEditing) {
        editings.removeAll { $0.editing == nil || $0.editing === editing }
        editings.append(Weak(editing: editing))
    }

    /// Counts a write as on its way while `isWriting`; `isRefused` tells afterwards whether it was not saved. The model
    /// may say that it writes only a turn after it was asked to, so it counts for that turn in any case. The closures
    /// hold what they ask, so the ViewModel behind a page that closed lives until the write is answered.
    @discardableResult
    public func keep(
        while isWriting: @escaping @MainActor () -> Bool, isRefused: @escaping @MainActor () -> Bool = { false }
    ) -> Task<Void, Never> {
        writes += 1
        let wasWriting = isWriting()
        return Task {
            await Task.yield()
            // Without a write the refusal is one of before, which the person was told.
            let didWrite = wasWriting || isWriting()
            while isWriting() { try? await Task.sleep(for: Self.interval) }
            writes -= 1
            if didWrite, isRefused() { hasRefusal = true }
        }
    }

    private static func ask() async -> Bool {
        await MacAlert(
            title: String(localized: "unsaved.title", bundle: .module),
            message: String(localized: "unsaved.message", bundle: .module),
            confirm: String(localized: "unsaved.leave", bundle: .module),
            cancel: String(localized: "unsaved.stay", bundle: .module),
            isDestructive: true
        ).present(over: NSApp.keyWindow)
    }
}

// MARK: - Protocol conformance
extension MacPageWork: MacWorkKeeping {

    public var hasWork: Bool { writes > 0 || editings.contains { $0.editing?.save != nil } }

    public func finish() async -> Bool {
        hasRefusal = false
        // The newest first: a popover hands what is typed in it to the page under it, which then sends it.
        editings.reversed().forEach { $0.editing?.save?() }
        var waited = Duration.zero
        while writes > 0, waited < patience {
            guard (try? await Task.sleep(for: Self.interval)) != nil else { return false }
            // The person takes the time they need to answer a question about a change.
            if !NSApp.windows.contains(where: { $0.attachedSheet != nil }) { waited += Self.interval }
        }
        guard writes > 0 || hasRefusal else { return true }
        return await leaves()
    }

    /// The pages leave the screen by themselves. Work that goes on without its page asks `endedSessions`.
    public func sessionEnded() { endedSessions += 1 }
}

// MARK: - Editing
/// Something that is being typed. `save` sends what is not sent yet; it is nil once the editing is over.
@MainActor
public final class MacEditing: ObservableObject {

    public var save: (@MainActor () -> Void)?

    public init(work: MacPageWork = .shared) { work.follow(self) }
}

// MARK: - Saving
extension View {

    /// Runs `save` before the app quits and before the person signs out, while this view is on screen. The view stays
    /// when the person does.
    public func macSavesBeforeEnd(_ save: @escaping @MainActor () -> Void) -> some View {
        modifier(SavingBeforeEnd(save: save))
    }

    /// Runs `save` when this view goes away, and also before the app quits and before the person signs out.
    public func macSavesOnLeaving(_ save: @escaping @MainActor () -> Void) -> some View {
        macSavesBeforeEnd(save).onDisappear(perform: save)
    }
}

private struct SavingBeforeEnd: ViewModifier {

    let save: @MainActor () -> Void
    @StateObject private var editing = MacEditing()

    func body(content: Content) -> some View {
        content
            .background { EditingReader(editing: editing, save: save).accessibilityHidden(true) }
            .onAppear { editing.save = save }
            .onDisappear { editing.save = nil }
    }
}

/// Keeps the newest `save` in the editing; SwiftUI updates it with every change of the view.
private struct EditingReader: NSViewRepresentable {

    let editing: MacEditing
    let save: @MainActor () -> Void

    func makeNSView(context: Context) -> NSView { NSView() }

    func updateNSView(_ view: NSView, context: Context) { editing.save = save }
}
