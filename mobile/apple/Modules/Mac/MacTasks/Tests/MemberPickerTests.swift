import AppKit
import CoreKit
import MacKit
import SwiftUI
import XCTest

@testable import MacTasks

/// The people of a shared project to choose from: they are those of its tenant, and only "Done" hands them on.
@MainActor
final class MemberPickerTests: XCTestCase {

    // MARK: - Properties
    private let rows = [
        MemberPickerRow(member: MemberView(userId: "1", name: "Anna Nováková", former: false), chosen: true),
        MemberPickerRow(member: MemberView(userId: "2", name: "Bořek", former: true), chosen: false)
    ]

    // MARK: - Search
    func testTheSearchIgnoresCaseAndAccentsAndABlankOneKeepsAll() {
        XCTAssertEqual(MemberPicker.rows(rows, matching: "  ").map(\.id), ["1", "2"])
        XCTAssertEqual(MemberPicker.rows(rows, matching: "novak").map(\.id), ["1"])
        XCTAssertEqual(MemberPicker.rows(rows, matching: "borek").map(\.id), ["2"])
        XCTAssertEqual(MemberPicker.rows(rows, matching: "x"), [])
    }

    // MARK: - Tenant
    func testThePickerAsksTheTenantOfTheTaskAndOnlyItsAnswerIsHandedOn() async throws {
        let model = ScriptedMemberPickerScreenModel(state: MemberPickerState(phase: .content, rows: rows))
        let models = ScriptedScreenModelFactory()
        var asked: [String] = []
        var chosenBefore: [[String]] = []
        models.space = { id in
            asked.append(id)
            let space = ScriptedSpaceScreenModelFactory(id)
            space.memberPicker = { chosen in
                chosenBefore.append(chosen)
                return model
            }
            return space
        }
        var handed: [[String]] = []
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 400), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(
            rootView: MemberPicker(spaceId: "s", chosen: ["1"], models: models) { handed.append($0) }
        )
        window.orderFrontRegardless()
        for _ in 0..<300 where model.observations == 0 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(asked, ["s"])
        XCTAssertEqual(chosenBefore, [["1"]])
        XCTAssertEqual(handed, [])
        model.emit(.confirmed(["2"]))
        for _ in 0..<300 where handed.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(handed, [["2"]])
        window.contentView = nil
        window.close()
    }
}
