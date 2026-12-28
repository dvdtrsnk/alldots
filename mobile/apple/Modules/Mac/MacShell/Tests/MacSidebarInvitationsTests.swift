import AppKit
import CoreKit
import MacKit
@testable import MacShell
import SwiftUI
import XCTest

/// The invitations of the sidebar, shared by the windows of the app.
@MainActor
final class MacSidebarInvitationsTests: MacShellViewTestCase {

    private func row(_ id: String) -> ProjectInvitationRow {
        ProjectInvitationRow(
            id: id, projectId: "p" + id, projectName: "Cottage", inviterName: "David", role: .editor
        )
    }

    private func invitations(_ ids: [String]) -> ScriptedProjectInvitationsScreenModel {
        ScriptedProjectInvitationsScreenModel(
            state: ProjectInvitationsState(phase: .content, invitations: ids.map(row))
        )
    }

    func testWithoutAnInvitationThereIsNothing() async throws {
        let model = invitations([])
        _ = try await show { $0.projectInvitations = { model } }
        XCTAssertFalse(identifiers.contains(MacShellIdentifiers.sidebarInvitations))
    }

    func testTheFirstInvitationIsShownAndTheOthersAreCounted() async throws {
        let model = invitations(["1", "2", "3"])
        _ = try await show { $0.projectInvitations = { model } }
        try await wait { identifiers.contains(MacShellIdentifiers.moreInvitations) }
        XCTAssertTrue(identifiers.contains(MacKitIdentifiers.invitationAcceptPrefix + "1"))
        XCTAssertFalse(identifiers.contains(MacKitIdentifiers.invitationAcceptPrefix + "2"))
    }

    func testTheOthersOpenTheirPageOfTheSettings() async throws {
        let model = invitations(["1", "2"])
        let window = try await show { $0.projectInvitations = { model } }
        var opened: [MacSettingsPage] = []
        window.openSettings = { opened.append($0) }
        try await wait { node(MacShellIdentifiers.moreInvitations)?.accessibilityPerformPress?() == true }
        XCTAssertEqual(opened, [.projectInvitations])
    }

    func testBothButtonsRestWhileAnInvitationIsAnswered() async throws {
        let model = invitations(["1"])
        _ = try await show { $0.projectInvitations = { model } }
        model.publish(ProjectInvitationsState(phase: .content, invitations: [row("1")], answeringId: "1"))
        let buttons = [MacKitIdentifiers.invitationAcceptPrefix, MacKitIdentifiers.invitationDeclinePrefix]
            .map { $0 + "1" }
        try await wait { buttons.allSatisfy { node($0)?.isAccessibilityEnabled?() == false } }
    }

    func testTheEndOfTheAppWaitsForAnAnswerThatIsOnItsWay() async throws {
        let model = invitations(["1"])
        _ = try await show { $0.projectInvitations = { model } }
        let shell = try XCTUnwrap(self.shell)
        model.publish(ProjectInvitationsState(phase: .content, invitations: [row("1")], answeringId: "1"))
        shell.decline("1")
        var isDone = false
        let finishing = Task {
            _ = await MacPageWork.shared.finish()
            isDone = true
        }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(model.actions, [.decline(invitationId: "1")])
        XCTAssertFalse(isDone)
        model.publish(ProjectInvitationsState(phase: .content))
        await finishing.value
    }

    func testAnAcceptedProjectOpensOnlyOverTheWindowItWasAcceptedIn() async throws {
        let model = invitations(["1"])
        let window = try await show { $0.projectInvitations = { model } }
        let shell = try XCTUnwrap(self.shell)
        let other = MacWindowModel(shell: shell, destination: .inbox)
        shell.accept("1", in: window)
        try await wait { model.actions == [.accept(invitationId: "1")] }
        model.emit(.openProject(projectId: "p1", spaceId: "s", name: "Cottage"))
        try await wait { window.current.destination == .project(id: "p1", spaceId: "s") }
        XCTAssertNotEqual(other.current.destination, .project(id: "p1", spaceId: "s"))
    }

    func testARefusedAnswerIsToldOnceHoweverManyWindowsThereAre() async throws {
        let model = invitations(["1"])
        var alerts: [MacAlert] = []
        let models = ScriptedScreenModelFactory()
        models.projectInvitations = { model }
        let shell = MacShellModel(
            pages: MacPageFactory(models: models, areas: []),
            preferences: MacShellPreferences(defaults: defaults), defaults: defaults, signOut: {},
            present: { alert, _ in
                alerts.append(alert)
                return false
            }
        )
        _ = [MacWindowModel(shell: shell, destination: .inbox), MacWindowModel(shell: shell, destination: .inbox)]
        shell.start()
        let failure = ProjectSharingFailure(kind: .unavailable)
        model.publish(ProjectInvitationsState(phase: .content, invitations: [row("1")], writeFailure: failure))
        try await wait { model.actions == [.dismissFailure] }
        try await settle()
        XCTAssertEqual(alerts.map(\.message), [failure.macMessage])
    }

    private var identifiers: [String] {
        Self.nodes(of: window.contentView).compactMap { $0.accessibilityIdentifier?() }
    }

    private func node(_ identifier: String) -> AnyObject? {
        Self.nodes(of: window.contentView).first { $0.accessibilityIdentifier?() == identifier }
    }

    private static func nodes(of element: Any?) -> [AnyObject] {
        guard let element else { return [] }
        let node = element as AnyObject
        let children = node.accessibilityChildren?() ?? []
        return [node] + children.flatMap { nodes(of: $0) }
    }
}
