import CoreKit
import MacKit

/// What the person can do with a conversation or with several selected ones, from the header, the menu of a row, the
/// menu bar and the keyboard alike.
enum MailCommand: Hashable {

    case reply, replyAll, forward
    case archive, restore, trash
    case toggleFlag, toggleRead
    case addTask, askSemp
    case openPage, openTab, openWindow
}

/// What the commands need to know of the conversations they are for: which way a switch goes and what is possible.
struct MailFace: Equatable {

    var count = 0
    /// Whether the conversation is loaded, so that something can be done in it.
    var isOpen = false
    var canReply = false
    var isFlagged = false
    var isUnread = false
    /// In the archive or the trash, from where it can be moved back.
    var isPutAway = false
    var isTrash = false
    /// Whether a move of the open conversation is under way.
    var isActing = false

    var hasThreads: Bool { count >= 1 }
}

// MARK: - Making
extension MailFace {

    /// The face of the selected `rows` of a list; `folderPurpose` is the stored purpose of its folder, if it is of one.
    /// A switch turns on for all while one of them is off; marking goes towards read while one is unread.
    init(rows: [MailThreadItem], folderPurpose: String? = nil, open: MailThreadState? = nil) {
        count = rows.count
        isFlagged = !rows.isEmpty && rows.allSatisfy(\.flagged)
        isUnread = rows.contains(where: \.unread)
        isTrash = folderPurpose == "trash"
        isPutAway = isTrash || folderPurpose == "archive"
        guard rows.count == 1, let open, open.phase == .content else { return }
        isOpen = true
        canReply = open.canReply
        isPutAway = open.archivedOrTrashed
        isActing = open.acting
    }

    /// The face of a conversation on a page of its own.
    init(thread: MailThreadState) {
        guard thread.phase == .content else { return }
        count = 1
        isOpen = true
        canReply = thread.canReply
        isFlagged = thread.flagged
        isPutAway = thread.archivedOrTrashed
        isActing = thread.acting
    }
}

// MARK: - Looks
extension MailCommand {

    func title(_ face: MailFace) -> String {
        switch self {
        case .reply: mailText("mail.reply")
        case .replyAll: mailText("mail.replyAll")
        case .forward: mailText("mail.forward")
        case .archive: mailText("mail.archive")
        case .restore: mailText("mail.restore")
        case .trash: mailText("mail.trash")
        case .toggleFlag: mailText(face.isFlagged ? "mail.unflag" : "mail.flag")
        case .toggleRead: mailText(face.isUnread ? "mail.row.markRead" : "mail.row.markUnread")
        case .addTask: mailText("mail.tasks.add")
        case .askSemp: mailText("mail.askSemp")
        case .openPage: mailText("mail.open.page")
        case .openTab: mailText("mail.open.tab")
        case .openWindow: mailText("mail.open.window")
        }
    }

    func symbol(_ face: MailFace) -> String {
        switch self {
        case .reply: "arrowshape.turn.up.left"
        case .replyAll: "arrowshape.turn.up.left.2"
        case .forward: "arrowshape.turn.up.right"
        case .archive: "archivebox"
        case .restore: "arrow.uturn.backward"
        case .trash: "trash"
        case .toggleFlag: face.isFlagged ? "flag.fill" : "flag"
        case .toggleRead: face.isUnread ? "envelope.open" : "envelope.badge"
        case .addTask: "checkmark.circle"
        case .askSemp: "sparkles"
        case .openPage: "arrow.up.left.and.arrow.down.right"
        case .openTab: "plus.square.on.square"
        case .openWindow: "macwindow"
        }
    }

    /// The keys of the menu bar. The single keys of the list are in `MailKeys`.
    var shortcut: MacShortcut? {
        switch self {
        case .reply: MacShortcut("r")
        case .replyAll: MacShortcut("r", [.command, .shift])
        case .forward: MacShortcut("f", [.command, .shift])
        case .archive: MacShortcut("a", [.command, .control])
        case .toggleFlag: MacShortcut("l", [.command, .shift])
        case .toggleRead: MacShortcut("u", [.command, .shift])
        case .restore, .trash, .addTask, .askSemp, .openPage, .openTab, .openWindow: nil
        }
    }

    /// The commands of the menu bar, in its order.
    @MainActor
    static func menuCommands(_ face: MailFace, perform: @escaping @MainActor (MailCommand) -> Void) -> [MacCommand] {
        let filing: MailCommand = face.isPutAway ? .restore : .archive
        let all = [.reply, .replyAll, .forward, filing, .trash, .toggleFlag, .toggleRead, .addTask, .openPage]
        return all.map { command in
            MacCommand(
                command.identifier, title: command.title(face), symbol: command.symbol(face),
                shortcut: command.shortcut, isEnabled: command.isEnabled(face)
            ) { perform(command) }
        }
    }

    func isEnabled(_ face: MailFace) -> Bool {
        switch self {
        case .reply, .replyAll, .forward: face.count == 1 && face.canReply
        case .addTask: face.count == 1 && face.isOpen
        case .openPage, .openTab, .openWindow: face.count == 1
        case .archive, .restore: face.hasThreads && !face.isActing
        case .trash: face.hasThreads && !face.isActing && !face.isTrash
        case .toggleFlag, .toggleRead, .askSemp: face.hasThreads
        }
    }

    var identifier: String {
        switch self {
        case .reply: MacMailIdentifiers.reply
        case .replyAll: MacMailIdentifiers.replyAll
        case .forward: MacMailIdentifiers.forward
        case .archive: MacMailIdentifiers.archive
        case .restore: MacMailIdentifiers.restore
        case .trash: MacMailIdentifiers.trash
        case .toggleFlag: MacMailIdentifiers.flag
        case .toggleRead: MacMailIdentifiers.read
        case .addTask: MacMailIdentifiers.addTask + ".menu"
        case .askSemp: "mail.thread.askSemp"
        case .openPage: "mail.thread.openPage"
        case .openTab: "mail.thread.openTab"
        case .openWindow: "mail.thread.openWindow"
        }
    }
}

/// The single keys of mail, without a modifier: E files, L flags, U switches read, R answers; and Delete, which moves
/// to the trash.
enum MailKeys {

    static func command(_ press: MacKeyPress, face: MailFace) -> MailCommand? {
        if press.key == .delete { return .trash }
        guard press.isPlain, case .character(let key) = press.key else { return nil }
        switch key {
        case "e": return face.isPutAway ? .restore : .archive
        case "l": return .toggleFlag
        case "u": return .toggleRead
        case "r": return press.isShift ? .replyAll : .reply
        case "f": return .forward
        default: return nil
        }
    }

    /// How far a key moves in a list of `count` rows: the arrows and J, K by one, Home and End to its ends.
    static func step(_ press: MacKeyPress, count: Int) -> Int? {
        guard press.isPlain else { return nil }
        return switch press.key {
        case .downArrow, .character("j"): 1
        case .upArrow, .character("k"): -1
        case .home: -count
        case .end: count
        case .leftArrow, .rightArrow, .return, .escape, .space, .tab, .delete, .pageUp, .pageDown, .character: nil
        }
    }
}
