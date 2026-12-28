import CoreKit
import MacKit

/// Holds what is being edited in every calendar page until it is written. A page can go away with a text half typed:
/// its tab is closed or its window; the text is written all the same, and what that needs to know is asked in a sheet.
/// Before the app quits or the person signs out, `finish` writes what is typed in every page and waits for it.
@MainActor
final class CalendarDesk {

    static let shared: CalendarDesk = {
        let desk = CalendarDesk()
        MacOpenWork.shared.register(desk)
        return desk
    }()

    // MARK: - Properties
    private(set) var editors: [CalendarEditor] = []
    private(set) var forms: [CalendarNewItem] = []
    private var pages: [Weak] = []
    private var boards: [CalendarBoard] { pages.compactMap(\.board) }

    private struct Weak { weak var board: CalendarBoard? }

    // MARK: - Constants
    /// How often something is asked whether it is done.
    private static let interval = Duration.milliseconds(100)
    /// How long the end of the app or of the session waits for writes that the server does not answer.
    private let patience: Duration

    // MARK: - Init
    init(patience: Duration = .seconds(20)) { self.patience = patience }

    // MARK: - Editors
    /// The editing of the item with `key` of the tenant `spaceId` in the page of `board`, while its details are open.
    func editor(for key: String, in board: CalendarBoard, spaceId: String? = nil) -> CalendarEditor? {
        editors.first { $0.key == key && $0.spaceId == spaceId && $0.board === board && !$0.isClosed }
    }

    /// The first editor of the page of `board` that has a move to show.
    func asking(in board: CalendarBoard) -> CalendarEditor? {
        editors.first { $0.board === board && $0.store.currentState.move != ItemMoveView() }
    }

    func keep(_ editor: CalendarEditor) {
        if !editors.contains(where: { $0 === editor }) { editors.append(editor) }
    }

    /// One place that shows the details went away. While the details move from the popover to the side both show the
    /// same editor for a moment, so only the last one retires it.
    func release(_ editor: CalendarEditor) {
        editor.holders -= 1
        if editor.holders <= 0 { retire(editor) }
    }

    /// The details of the item closed: writes what was typed, and lets the editor go once that is written, nothing is
    /// left to ask and a refusal was told.
    func retire(_ editor: CalendarEditor) {
        guard !editor.isClosed else { return }
        editor.close()
        Task { [weak self] in
            repeat {
                guard (try? await Task.sleep(for: Self.interval)) != nil else { return }
                if editor.isLeft || editor.board == nil { editor.dismissMoveQuestion() }
            } while editor.isBusy
            self?.editors.removeAll { $0 === editor }
            editor.board?.findAsking()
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
            } while form.isSaving || form.isTelling
            self?.forms.removeAll { $0 === form }
        }
    }

    // MARK: - Pages
    func follow(_ board: CalendarBoard) {
        pages.removeAll { $0.board == nil }
        pages.append(Weak(board: board))
    }

    /// The page of `board` goes away: what is typed in its popover is written as if the popover was closed.
    func leave(_ board: CalendarBoard) {
        for editor in editors where editor.board === board {
            editor.isLeft = true
            editor.dismissMoveQuestion()
            retire(editor)
        }
        board.handOver()
        board.sentItems.forEach(finish)
        board.sentItems = []
    }
}

// MARK: - Protocol conformance
extension CalendarDesk: MacWorkKeeping {

    var hasWork: Bool {
        editors.contains { $0.hasTyped || $0.isBusy } || !forms.isEmpty || boards.contains(where: \.hasWork)
    }

    /// Writes what is typed and waits until it is written and every question is answered. The pages stay as they are,
    /// because the app goes on when another area is not done. A new item that is refused opens again in its page, and
    /// the person stays with it.
    func finish() async -> Bool {
        editors.forEach { $0.commitAll() }
        boards.forEach { $0.leaveNewItem() }
        var waited = Duration.zero
        repeat {
            guard (try? await Task.sleep(for: Self.interval)) != nil else { return false }
            // Nothing was confirmed, so a move that asks here does not happen.
            editors.forEach { $0.dismissMoveQuestion() }
            // The person takes the time they need for an answer; only the server is given a limit.
            if !isWaitingForPerson { waited += Self.interval }
        } while isWaitingForPerson || (isWriting && waited < patience)
        return !boards.contains(where: \.hasRefusedItem)
    }

    func sessionEnded() {
        editors.forEach { $0.abandon() }
        editors = []
        forms.forEach { $0.abandon() }
        forms = []
        boards.forEach { $0.forgetItems() }
    }

    private var isWriting: Bool {
        editors.contains(where: \.isBusy) || !forms.isEmpty || boards.contains(where: \.isWriting)
    }

    private var isWaitingForPerson: Bool {
        editors.contains(where: \.isWaitingForPerson) || forms.contains(where: \.isTelling)
    }
}
