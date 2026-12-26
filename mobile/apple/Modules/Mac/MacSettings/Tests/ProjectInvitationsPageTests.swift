import AppKit
import CoreKit
import MacKit
@testable import MacSettings
import SwiftUI
import XCTest

@MainActor
final class ProjectInvitationsPageTests: XCTestCase {

    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 820, height: 580), styleMask: .borderless, backing: .buffered,
        defer: false
    )

    override func setUp() async throws { window.isReleasedWhenClosed = false }

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
    }

    func testThePageHasARowInTheFirstGroupOfTheSidebar() {
        let first = SettingsPlace.groups(appBlocking: false).first?.map(\.page) ?? []
        XCTAssertTrue(first.contains(.projectInvitations))
        XCTAssertEqual(MacSettingsPage.projectInvitations.row, .projectInvitations)
    }

    func testThePageSaysThatItLoadsThatItFailedAndThatNothingWaits() async throws {
        let model = ScriptedProjectInvitationsScreenModel(state: ProjectInvitationsState())
        show(model, navigator: RecordingMacNavigator())
        try await wait { shows(MacKitIdentifiers.loading) }
        model.publish(ProjectInvitationsState(phase: .error, failure: .unavailable))
        try await wait { press(MacKitIdentifiers.retry) }
        XCTAssertEqual(model.actions, [.retry])
        model.publish(ProjectInvitationsState(phase: .content))
        try await wait { shows(MacKitIdentifiers.message) }
    }

    func testEachInvitationCanBeAcceptedOrDeclined() async throws {
        let model = ScriptedProjectInvitationsScreenModel(
            state: ProjectInvitationsState(phase: .content, invitations: ["1", "2"].map { id in
                ProjectInvitationRow(
                    id: id, projectId: "p" + id, projectName: "Cottage", inviterName: "David", role: .viewer
                )
            })
        )
        show(model, navigator: RecordingMacNavigator())
        let accept = MacKitIdentifiers.invitationAcceptPrefix + "1"
        let decline = MacKitIdentifiers.invitationDeclinePrefix + "2"
        try await wait { press(accept) }
        try await wait { press(decline) }
        XCTAssertEqual(model.actions, [.accept(invitationId: "1"), .decline(invitationId: "2")])
    }

    func testAnAcceptedProjectIsOpenedByTheWindow() async throws {
        let model = ScriptedProjectInvitationsScreenModel(state: ProjectInvitationsState(phase: .content))
        let navigator = RecordingMacNavigator()
        show(model, navigator: navigator)
        try await wait { model.observations > 0 }
        model.emit(.openProject(projectId: "p", spaceId: "s", name: "Cottage"))
        try await wait { navigator.calls == [.openSharedProject(id: "p", spaceId: "s", name: "Cottage")] }
    }

    private func show(_ model: ScriptedProjectInvitationsScreenModel, navigator: RecordingMacNavigator) {
        let models = ScriptedScreenModelFactory()
        models.projectInvitations = { model }
        let host = NSHostingView(
            rootView: MacSettingsView(selection: .constant(.projectInvitations), models: models)
                .environment(\.macNavigator, navigator.navigator)
        )
        host.sizingOptions = []
        window.contentView = host
        window.orderFrontRegardless()
    }

    private func shows(_ identifier: String) -> Bool {
        Self.nodes(of: window.contentView).contains { $0.accessibilityIdentifier?() == identifier }
    }

    private func press(_ identifier: String) -> Bool {
        let node = Self.nodes(of: window.contentView).first { $0.accessibilityIdentifier?() == identifier }
        return node?.accessibilityPerformPress?() ?? false
    }

    private static func nodes(of element: Any?) -> [AnyObject] {
        guard let element else { return [] }
        let node = element as AnyObject
        let children = node.accessibilityChildren?() ?? []
        return [node] + children.flatMap { nodes(of: $0) }
    }

    private func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
