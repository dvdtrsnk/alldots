import CoreKit
import MacKit
@testable import MacMail
import XCTest

@MainActor
final class MailCommandTests: XCTestCase {

    // MARK: - Face
    func testASwitchTurnsOnForAllWhileOneIsOffAndMarkingGoesTowardsRead() {
        let mixed = MailFace(rows: [.row("a", unread: true, flagged: true), .row("b")])
        XCTAssertFalse(mixed.isFlagged)
        XCTAssertTrue(mixed.isUnread)
        let same = MailFace(rows: [.row("a", flagged: true), .row("b", flagged: true)])
        XCTAssertTrue(same.isFlagged)
        XCTAssertFalse(same.isUnread)
        XCTAssertFalse(MailFace(rows: []).isFlagged)
    }

    func testTheOpenConversationSaysWhetherItCanBeAnsweredAndPutBack() {
        let open = MailThreadState(phase: .content, archivedOrTrashed: true, canReply: true, acting: true)
        let one = MailFace(rows: [.row("a")], open: open)
        XCTAssertTrue(one.canReply && one.isPutAway && one.isActing)
        XCTAssertFalse(MailFace(rows: [.row("a"), .row("b")], open: open).canReply)
        XCTAssertFalse(MailFace(rows: [.row("a")], open: MailThreadState(canReply: true)).canReply)
        XCTAssertTrue(MailFace(rows: [.row("a"), .row("b")], folderPurpose: "archive").isPutAway)
        XCTAssertTrue(MailFace(rows: [.row("a")], folderPurpose: "trash").isTrash)
    }

    func testWhatIsPossibleForNoneOneAndSeveral() {
        let one = MailFace(count: 1, isOpen: true, canReply: true)
        XCTAssertFalse(MailCommand.addTask.isEnabled(MailFace(count: 1)))
        let several = MailFace(count: 2)
        for command in [MailCommand.reply, .replyAll, .forward, .addTask, .openPage, .openTab, .openWindow] {
            XCTAssertTrue(command.isEnabled(one))
            XCTAssertFalse(command.isEnabled(several))
        }
        for command in [MailCommand.archive, .restore, .trash, .toggleFlag, .toggleRead, .askSemp] {
            XCTAssertTrue(command.isEnabled(one) && command.isEnabled(several))
            XCTAssertFalse(command.isEnabled(MailFace()))
        }
        for command in [MailCommand.archive, .trash] {
            XCTAssertFalse(command.isEnabled(MailFace(count: 1, isActing: true)))
        }
        XCTAssertFalse(MailCommand.trash.isEnabled(MailFace(count: 1, isTrash: true)))
        XCTAssertTrue(MailCommand.restore.isEnabled(MailFace(count: 1, isTrash: true)))
    }

    // MARK: - Keys
    func testTheSingleKeysOfMail() {
        let face = MailFace(count: 1, canReply: true)
        let keys: [(MacKeyPress, MailCommand?)] = [
            (MacKeyPress(.character("e")), .archive), (MacKeyPress(.character("l")), .toggleFlag),
            (MacKeyPress(.character("u")), .toggleRead), (MacKeyPress(.character("r")), .reply),
            (MacKeyPress(.character("r"), isShift: true), .replyAll), (MacKeyPress(.character("f")), .forward),
            (MacKeyPress(.character("e"), isCommand: true), nil), (MacKeyPress(.character("x")), nil),
            (MacKeyPress(.space), nil), (MacKeyPress(.delete), .trash)
        ]
        for (press, command) in keys { XCTAssertEqual(MailKeys.command(press, face: face), command) }
        XCTAssertEqual(MailKeys.command(MacKeyPress(.character("e")), face: MailFace(isPutAway: true)), .restore)
    }

    func testTheKeysThatMoveInTheList() {
        let steps: [(MacKeyPress.Key, Int?)] = [
            (.character("j"), 1), (.downArrow, 1), (.character("k"), -1), (.upArrow, -1), (.home, -7), (.end, 7),
            (.character("e"), nil)
        ]
        for (key, step) in steps { XCTAssertEqual(MailKeys.step(MacKeyPress(key), count: 7), step) }
        XCTAssertNil(MailKeys.step(MacKeyPress(.downArrow, isCommand: true), count: 7))
    }

    func testTheMenuOffersToFileOrToPutBackAndRunsWhatIsPicked() {
        var ran: [MailCommand] = []
        let commands = MailCommand.menuCommands(MailFace(count: 1, isPutAway: true)) { ran.append($0) }
        XCTAssertTrue(commands.contains { $0.id == MacMailIdentifiers.restore })
        XCTAssertFalse(commands.contains { $0.id == MacMailIdentifiers.archive })
        commands.first { $0.id == MacMailIdentifiers.trash }?.action()
        XCTAssertEqual(ran, [.trash])
    }

    func testThreadsAreFiledOnlyWhereTheServerFilesThem() {
        XCTAssertEqual(MailThreadMove(folderPurpose: "inbox"), .restore)
        XCTAssertEqual(MailThreadMove(folderPurpose: "archive"), .archive)
        XCTAssertEqual(MailThreadMove(folderPurpose: "trash"), .trash)
        for purpose in ["sent", "drafts", "junk", "none"] { XCTAssertNil(MailThreadMove(folderPurpose: purpose)) }
    }
}
