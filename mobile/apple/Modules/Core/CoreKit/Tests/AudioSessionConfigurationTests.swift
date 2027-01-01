import XCTest

@testable import CoreKit

/// Who has the one audio session of iOS, over a session that only remembers what it was told.
@MainActor
final class AudioSessionConfigurationTests: XCTestCase {

    private enum Step {

        case join(String, AudioSessionConfiguration.Purpose)
        case leave(String)
        /// The system ends the session under those who use it.
        case interrupt
    }

    private struct Row {

        let name: String
        let steps: [Step]
        /// What the session was told after each step.
        let told: [[ScriptedSession.Call]]
    }

    private static var rows: [Row] {
        let record: [ScriptedSession.Call] = [.category(.recording), .active(true)]
        let play: [ScriptedSession.Call] = [.category(.playing), .active(true)]
        return [
            Row(
                name: "a recording alone",
                steps: [.join("recorder", .recording), .leave("recorder")],
                told: [record, [.active(false)]]
            ),
            Row(
                name: "a player joins and leaves during a recording",
                steps: [.join("recorder", .recording), .join("player", .playing), .leave("player"), .leave("recorder")],
                told: [record, record, [], [.active(false)]]
            ),
            Row(
                name: "a recording ends while a player plays",
                steps: [.join("player", .playing), .join("recorder", .recording), .leave("recorder"), .leave("player")],
                told: [play, record, [.category(.playing)], [.active(false)]]
            ),
            Row(
                name: "two players",
                steps: [.join("one", .playing), .join("two", .playing), .leave("one"), .leave("two")],
                told: [play, play, [], [.active(false)]]
            ),
            Row(
                name: "a recording starts after an interruption while a player is joined",
                steps: [.join("player", .playing), .interrupt, .join("recorder", .recording)],
                told: [play, [], record]
            ),
            Row(
                name: "a user leaves twice",
                steps: [.join("one", .playing), .join("two", .playing), .leave("one"), .leave("one"), .leave("two")],
                told: [play, play, [], [], [.active(false)]]
            )
        ]
    }

    // MARK: - Tests
    func testTheSessionIsForRecordingWhileAnybodyRecordsAndEndsWithItsLastUser() {
        for row in Self.rows {
            let session = ScriptedSession()
            let configuration = AudioSessionConfiguration(session: session)
            var users: [String: UUID] = [:]
            for (index, step) in row.steps.enumerated() {
                session.calls = []
                switch step {
                case let .join(name, purpose):
                    users[name] = configuration.join(purpose)
                    XCTAssertTrue(session.isActive, "\(row.name), step \(index)")
                case .leave(let name):
                    if let user = users[name] { configuration.leave(user) }
                case .interrupt:
                    session.isActive = false
                }
                XCTAssertEqual(session.calls, row.told[index], "\(row.name), step \(index)")
            }
        }
    }

    func testAJoinTheSystemRefusesLeavesNoUserBehind() throws {
        let session = ScriptedSession()
        let configuration = AudioSessionConfiguration(session: session)
        let player = try XCTUnwrap(configuration.join(.playing))
        session.refuses = true
        XCTAssertNil(configuration.join(.recording))
        session.refuses = false
        XCTAssertEqual(session.calls.last, .category(.playing), "the player has its category back")
        session.calls = []
        configuration.leave(player)
        XCTAssertEqual(session.calls, [.active(false)], "nobody is left")
    }

    func testActivatingAgainAddsNoUser() throws {
        let session = ScriptedSession()
        let configuration = AudioSessionConfiguration(session: session)
        let alarm = try XCTUnwrap(configuration.join(.playing))
        session.isActive = false
        XCTAssertTrue(configuration.activate())
        XCTAssertTrue(session.isActive)
        configuration.leave(alarm)
        XCTAssertFalse(session.isActive)
    }
}

/// An audio session that remembers what it was told and, while `refuses`, takes a category and is not activated.
@MainActor
private final class ScriptedSession: AudioSessionControlling {

    enum Call: Equatable {

        case category(AudioSessionConfiguration.Purpose)
        case active(Bool)
    }

    private struct Refused: Error {}

    // MARK: - Properties
    var calls: [Call] = []
    var isActive = false
    var refuses = false

    // MARK: - AudioSessionControlling
    func setCategory(for purpose: AudioSessionConfiguration.Purpose) throws {
        calls.append(.category(purpose))
    }

    func setActive(_ isActive: Bool) throws {
        if refuses { throw Refused() }
        calls.append(.active(isActive))
        self.isActive = isActive
    }
}
