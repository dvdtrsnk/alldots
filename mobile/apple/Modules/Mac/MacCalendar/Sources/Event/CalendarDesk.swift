import AppKit
import Combine
import MacKit

/// Holds what is being edited in every calendar page until it is written. A page can go away with a text half typed:
/// its tab is closed, its window, or the app quits; the text is written all the same, and what that needs to know is
/// asked in a sheet of the window, or without one when the app is about to quit.
@MainActor
final class CalendarDesk {

    static let shared = CalendarDesk()

    // MARK: - Properties
    private(set) var editors: [CalendarEditor] = []
    private(set) var forms: [CalendarNewItem] = []
    private var boards: [Weak] = []
    private var quitting: AnyCancellable?

    private struct Weak { weak var board: CalendarBoard? }

    // MARK: - Constants
    /// How often something closed is asked whether it is done.
    private static let interval = Duration.milliseconds(100)
    /// How long the app waits for a write before it quits.
    private static let patience: TimeInterval = 20

    // MARK: - Init
    init() {
        // Told on the spot: with a hop to the next turn of the run loop nothing would run any more.
        quitting = NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.quit() } }
    }

    // MARK: - Editors
    /// The editing of the item with `key` in the page of `board`, while its details are open.
    func editor(for key: String, in board: CalendarBoard) -> CalendarEditor? {
        editors.first { $0.key == key && $0.board === board && !$0.isClosed }
    }

    func keep(_ editor: CalendarEditor) {
        if !editors.contains(where: { $0 === editor }) { editors.append(editor) }
    }

    /// The details of the item closed: writes what was typed, and lets the editor go once that is written, nothing is
    /// left to ask and a refusal was told.
    func retire(_ editor: CalendarEditor) {
        guard !editor.isClosed else { return }
        editor.close()
        Task { [weak self] in
            repeat {
                guard (try? await Task.sleep(for: Self.interval)) != nil else { return }
            } while editor.isBusy
            self?.editors.removeAll { $0 === editor }
        }
    }

    // MARK: - Forms
    /// Goes on with a form whose page is gone: nobody opens it again when it is refused, so that is told in a sheet.
    func finish(_ form: CalendarNewItem) {
        forms.append(form)
        form.followAlone()
        Task { [weak self] in
            repeat {
                guard (try? await Task.sleep(for: Self.interval)) != nil else { return }
            } while form.store.currentState.phase == .saving
            self?.forms.removeAll { $0 === form }
        }
    }

    // MARK: - Pages
    func follow(_ board: CalendarBoard) {
        boards.removeAll { $0.board == nil }
        boards.append(Weak(board: board))
    }

    /// The page of `board` goes away: what is typed in its popover is written as if the popover was closed.
    func leave(_ board: CalendarBoard) {
        for editor in editors where editor.board === board { retire(editor) }
        board.leaveNewItem()
        board.sentItems.forEach(finish)
        board.sentItems = []
    }

    // MARK: - Private
    private func quit() {
        boards.compactMap(\.board).forEach(leave)
        editors.forEach { $0.stopAsking() }
        editors.forEach { $0.finishNow() }
        guard !editors.isEmpty || !forms.isEmpty else { return }
        // The device takes a write a moment after it was asked for, and one that the server has to answer first, as for
        // one occurrence of a series, when it answers. Nobody has to look at the windows meanwhile.
        let start = Date()
        while Date() < start + (isWriting ? Self.patience : 0.8) {
            if isWriting, Date() > start + 0.5 { NSApp.windows.forEach { $0.orderOut(nil) } }
            RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.02))
        }
    }

    private var isWriting: Bool {
        editors.contains { $0.store.currentState.saving } || forms.contains { $0.store.currentState.phase == .saving }
    }
}
