import CoreKit
import XCTest

@testable import TasksFeature

/// What a task row says about its people and its project, and the words of the screens of shared projects in English
/// and in Czech.
final class TaskRowCopyTests: XCTestCase {

    // MARK: - People
    func testTheNamesOfTheAssigneesOfARow() {
        let eva = MemberView(userId: "u1", name: "Eva Nováková", former: false)
        let petr = MemberView(userId: "u2", name: "petr@x.test", former: false)
        let karel = MemberView(userId: "u3", name: "Karel Malý", former: false)
        let cases: [(people: [MemberView], names: [String])] = [
            ([], []), ([eva], ["Eva Nováková"]), ([eva, petr], ["Eva Nováková", "petr@x.test"]),
            ([eva, petr, karel], ["Eva Nováková", "petr@x.test", "Karel Malý"])
        ]
        for item in cases {
            XCTAssertEqual(
                TaskRowView.assigneeNames(TaskRow(id: "t", title: "t", assignees: item.people)), item.names
            )
        }
    }

    func testTheLabelOfTheAssigneesNamesThem() {
        let label = TaskRowView.assignedLabel(["Eva", "Petr"])
        XCTAssertTrue(label.contains("Eva") && label.contains("Petr"), label)
        XCTAssertFalse(label.contains("tasks.row"), label)
    }

    func testTheProjectLabelSaysThatAProjectIsShared() {
        let own = TaskRow(id: "a", title: "a", projectTitle: "Domov")
        let shared = TaskRow(id: "b", title: "b", projectTitle: "Chata", projectShared: true)
        let mark = String(localized: "project.shared", bundle: .tasks)
        XCTAssertFalse(TaskRowView.projectLabel(of: own, project: "Domov").contains(mark))
        XCTAssertEqual(
            TaskRowView.projectLabel(of: shared, project: "Chata"),
            TaskRowView.projectLabel(of: own, project: "Chata") + ", " + mark
        )
    }

    // MARK: - Note
    func testTheRowShowsTheWordsOfTheNoteAndNotItsStoredText() {
        let marked = TaskRow(id: "a", title: "a", notes: "**Buy** milk\n\n- two", notesText: "Buy milk\ntwo")
        let wordless = TaskRow(id: "b", title: "b", notes: "<!-- alldots:block type=text indent=0 -->")
        XCTAssertEqual(TaskRowView.note(of: marked), "Buy milk\ntwo")
        XCTAssertNil(TaskRowView.note(of: wordless))
        XCTAssertEqual(TaskDraft(row: marked).notes, "**Buy** milk\n\n- two")
    }

    // MARK: - Words
    func testEveryNewKeyHasEnglishAndCzechWords() throws {
        let keys = [
            "project.readOnly", "project.shared", "tasks.row.assignedTo %@", "tasks.editor.assignees.me",
            "tasks.filter.assignedToMe", "tasks.chip.assignedToMe", "member.picker.empty"
        ]
        for key in keys {
            let english = try text(key, language: "en")
            let czech = try text(key, language: "cs")
            XCTAssertNotEqual(english, "<missing>", key)
            XCTAssertNotEqual(czech, "<missing>", key)
            XCTAssertNotEqual(english, czech, key)
        }
    }

    func testThePeopleCountHasItsPlurals() throws {
        let cases: [(language: String, locale: String, words: [Int: String])] = [
            ("en", "en", [1: "1 person", 2: "2 people", 5: "5 people"]),
            ("cs", "cs", [1: "1 člověk", 2: "2 lidé", 5: "5 lidí"])
        ]
        for item in cases {
            let format = try text("tasks.editor.assignees.count %lld", language: item.language)
            for (count, words) in item.words {
                XCTAssertEqual(
                    String(format: format, locale: Locale(identifier: item.locale), count), words, item.language
                )
            }
        }
    }

    private func text(_ key: String, language: String) throws -> String {
        let path = try XCTUnwrap(Bundle.tasks.path(forResource: language, ofType: "lproj"), language)
        let bundle = try XCTUnwrap(Bundle(path: path), language)
        return bundle.localizedString(forKey: key, value: "<missing>", table: nil)
    }
}

extension Bundle {

    /// The bundle of the Tasks feature, which holds its catalog.
    fileprivate static var tasks: Bundle { Bundle(for: MemberPickerViewModel.self) }
}
