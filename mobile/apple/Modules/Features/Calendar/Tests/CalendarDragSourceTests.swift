#if os(iOS)
import SwiftUI
import XCTest

@testable import CalendarFeature

/// The system's drag asks its delegate how an item lifts and how a drag let go of nowhere ends. A method that only
/// resembles the delegate's requirement is never called, and the system then lifts the whole view the drag is set up
/// on, a picture of the entire screen.
@MainActor
final class CalendarDragSourceTests: XCTestCase {

    // MARK: - Helpers
    private func coordinator() -> CalendarDragCoordinator {
        CalendarDragCoordinator(model: CalendarDragSourceModel(
            item: { _ in nil },
            frame: { _ in nil },
            transfer: { CalendarItemTransfer($0, timezone: "Europe/Prague") },
            isOverDay: { _ in true },
            lifted: { _, _ in },
            ended: {}
        ))
    }

    // MARK: - Tests
    func testTheSystemAsksTheDragForTheLiftOfTheHeldItem() {
        let lift = #selector(UIDragInteractionDelegate.dragInteraction(_:previewForLifting:session:))

        XCTAssertTrue(coordinator().responds(to: lift))
    }

    func testTheSystemAsksTheDragHowADragLetGoOfNowhereEnds() {
        let cancel = #selector(UIDragInteractionDelegate.dragInteraction(_:previewForCancelling:withDefault:))

        XCTAssertTrue(coordinator().responds(to: cancel))
    }

    func testAnItemThatCannotBePicturedLiftsNothingVisibleUnderTheFinger() {
        // A lift is only asked for on screen, and its target needs a container in a window.
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        let anchor = UIView(frame: window.bounds)
        window.addSubview(anchor)

        let lift = CalendarDragCoordinator.hiddenLift(in: anchor, at: CGPoint(x: 120, y: 300))

        XCTAssertFalse(lift.view === anchor)
        XCTAssertEqual(lift.view.bounds.size, CGSize(width: 1, height: 1))
        XCTAssertEqual(lift.target.center, CGPoint(x: 120, y: 300))
        XCTAssertTrue(lift.target.container === anchor)
    }
}
#endif
