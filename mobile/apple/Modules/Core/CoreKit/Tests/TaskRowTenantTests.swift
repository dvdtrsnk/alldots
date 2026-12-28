import XCTest

@testable import CoreKit

/// Whether the project chosen for a row takes its task to another tenant.
final class TaskRowTenantTests: XCTestCase {

    private let options = [
        TaskFilterOption(id: "shared", title: "Chata", count: 1, spaceId: "s1", isShared: true),
        TaskFilterOption(id: "sub", title: "Střecha", count: 0, spaceId: "s1"),
        TaskFilterOption(id: "other", title: "Byt", count: 0, spaceId: "s2", isShared: true),
        TaskFilterOption(id: "own", title: "Domov", count: 0)
    ]

    func testARowOfASharedProject() {
        let row = TaskRow(id: "t1", title: "x", projectId: "shared", spaceId: "s1")
        let cases: [(name: String, project: String?, leaves: Bool)] = [
            ("its own project", "shared", false),
            ("another of its tenant", "sub", false),
            ("another shared project", "other", true),
            ("a personal project", "own", true),
            ("no project", nil, true),
            ("a project that is not offered", "gone", false)
        ]
        for item in cases {
            XCTAssertEqual(row.leavesTenant(choosing: item.project, of: options), item.leaves, item.name)
        }
    }

    func testAPersonalRow() {
        let row = TaskRow(id: "t1", title: "x", projectId: "own")
        let cases: [(name: String, project: String?, leaves: Bool)] = [
            ("a shared project", "other", true),
            ("a personal project", "own", false),
            ("no project", nil, false)
        ]
        for item in cases {
            XCTAssertEqual(row.leavesTenant(choosing: item.project, of: options), item.leaves, item.name)
        }
    }
}
