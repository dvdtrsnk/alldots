import XCTest

@testable import CalendarFeature

final class CalendarPageCurveTests: XCTestCase {

    // MARK: - Timing curve
    func testTheTimingCurveRunsFromStartToEndAndOnlyForwards() {
        let curve = CalendarTimingCurve.native
        XCTAssertEqual(curve.value(at: 0), 0)
        XCTAssertEqual(curve.value(at: 1), 1)
        XCTAssertEqual(curve.value(at: -0.5), 0, "Before its start")
        XCTAssertEqual(curve.value(at: 1.5), 1, "Past its end")
        let values = stride(from: 0.0, through: 1, by: 0.05).map { curve.value(at: $0) }
        XCTAssertEqual(values, values.sorted())
    }

    func testALinearCurveGivesItsProgressBack() {
        let linear = CalendarTimingCurve(startX: 1.0 / 3, startY: 1.0 / 3, endX: 2.0 / 3, endY: 2.0 / 3)
        XCTAssertEqual(linear.value(at: 0.3), 0.3, accuracy: 1e-6)
        XCTAssertEqual(linear.value(at: 0.75), 0.75, accuracy: 1e-6)
    }

    func testAFlatStartFallsBackToBisection() {
        // Its slope is zero at the start, where Newton's method cannot step.
        let flat = CalendarTimingCurve(startX: 0, startY: 0, endX: 1, endY: 1)
        let value = flat.value(at: 0.5)
        XCTAssertEqual(value, 0.5, accuracy: 1e-6)
    }

    // MARK: - Slide
    func testTheSlideSetsOffGentlyAndEndsAHairFromItsPlaceAtItsCutoff() throws {
        let slide = CalendarPageSlide()
        XCTAssertEqual(try XCTUnwrap(slide.progress(at: 0)), 0, accuracy: 1e-9)
        XCTAssertLessThan(try XCTUnwrap(slide.progress(at: 0.04)), 0.12, "Sets off gently")
        let last = try XCTUnwrap(slide.progress(at: CalendarPageSlide.cutoff - 0.001))
        XCTAssertGreaterThan(last, 0.98)
        XCTAssertLessThan(last, 1, "Never past its place")
        XCTAssertNil(slide.progress(at: CalendarPageSlide.cutoff), "Over at its cutoff")
    }

    // MARK: - Settle
    func testASlowLiftSettlesWithoutAVisibleOvershoot() {
        let settle = CalendarPageSettle(distance: 150, speed: 100)
        let values = stride(from: 0.0, to: CalendarPageSettle.cutoff, by: 0.01).compactMap { settle.progress(at: $0) }
        // Its spring crosses its place just before the cutoff, by less than a tenth of a point here.
        XCTAssertLessThan(values.max() ?? 0, 1 + 0.1 / 150)
        XCTAssertNil(settle.progress(at: CalendarPageSettle.cutoff))
    }

    func testAFlickSettlesStifferAndOvershoots() {
        let slow = CalendarPageSettle(distance: 350, speed: 300)
        let flick = CalendarPageSettle(distance: 350, speed: 3500)
        XCTAssertGreaterThan(flick.omega, slow.omega)
        XCTAssertLessThan(flick.zeta, slow.zeta)
        let times = stride(from: 0.0, to: CalendarPageSettle.cutoff, by: 0.005)
        let peak = times.compactMap { flick.progress(at: $0) }.max()
        XCTAssertGreaterThan(peak ?? 0, 1, "Past its place and back")
    }

    func testTheSettleKeepsATenthOfTheFingersSpeedAndNoneForNoWayLeft() {
        XCTAssertEqual(CalendarPageSettle(distance: 200, speed: 1000).initialVelocity, 0.5, accuracy: 1e-9)
        XCTAssertEqual(CalendarPageSettle(distance: -200, speed: 1000).initialVelocity, 0.5, accuracy: 1e-9)
        XCTAssertEqual(CalendarPageSettle(distance: 0.5, speed: 1000).initialVelocity, 0)
    }

    // MARK: - Landing
    func testEveryCurveLiesInItsPlaceJustBeforeItsCutoffSoNothingJumpsWhenItEnds() throws {
        let curves: [(any CalendarPageCurve, TimeInterval)] = [
            (CalendarPageSlide(), CalendarPageSlide.cutoff),
            (CalendarPageSettle(distance: 350, speed: 300), CalendarPageSettle.cutoff),
            (CalendarPageSettle(distance: 350, speed: 3500), CalendarPageSettle.cutoff),
            (CalendarPageSettle(distance: -350, speed: -1200), CalendarPageSettle.cutoff)
        ]
        for (curve, cutoff) in curves {
            let last = try XCTUnwrap(curve.progress(at: cutoff - 0.0005))
            // Under a tenth of a point of a page's width, so that the frame that ends the move shows no jump.
            XCTAssertEqual(last, 1, accuracy: 0.1 / 350)
        }
    }

    // MARK: - Week settle
    func testTheWeekSettlesAtItsRateAndEndsWithinAQuarterPoint() throws {
        let settle = CalendarWeekSettle(distance: 100)
        XCTAssertEqual(try XCTUnwrap(settle.progress(at: 0.1)), 1 - exp(-0.97), accuracy: 1e-9)
        // 100 × e^(-9.7 t) falls to a quarter point at about 0.62 s.
        XCTAssertNotNil(settle.progress(at: 0.6))
        XCTAssertNil(settle.progress(at: 0.63))
        XCTAssertNil(CalendarWeekSettle(distance: 0.2).progress(at: 0), "Nothing left to show")
    }
}
