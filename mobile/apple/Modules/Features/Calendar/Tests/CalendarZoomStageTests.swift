import CoreKit
import SwiftUI
import XCTest

@testable import CalendarFeature

final class CalendarZoomStageTests: XCTestCase {

    // MARK: - Stage
    func testAStageStartsWithOneShownViewAndOnlyOnce() {
        var stage = CalendarZoomStage()
        XCTAssertTrue(stage.isEmpty)

        stage.start(at: .month)
        stage.start(at: .day)

        XCTAssertEqual(phases(of: stage), ["month": .shown])
    }

    func testAViewComingInIsMountedHiddenAndNeedsAWarmUp() {
        var stage = CalendarZoomStage()
        stage.start(at: .year)

        let mounting = stage.mount(.month, hidden: Self.hiddenLook)

        XCTAssertEqual(mounting, .needsWarmUp)
        XCTAssertEqual(phases(of: stage), ["year": .shown, "month": .pending])
        XCTAssertEqual(stage.layers.first { $0.zoom == .month }?.hidden, Self.hiddenLook)
        XCTAssertEqual(stage.generation, 0, "Mounting shows nothing, so it does not count as a reveal")
    }

    func testRevealingShowsTheNewViewAndSendsTheShownOneOutLookingAsTheChangeSays() {
        var stage = CalendarZoomStage()
        stage.start(at: .year)
        _ = stage.mount(.month, hidden: Self.hiddenLook)

        stage.reveal(.month) { zoom in zoom == .year ? Self.outgoingLook : Self.hiddenLook }

        XCTAssertEqual(phases(of: stage), ["year": .leaving, "month": .shown])
        XCTAssertEqual(stage.layers.first { $0.zoom == .year }?.hidden, Self.outgoingLook)
        XCTAssertEqual(stage.generation, 1)
    }

    func testTheViewComingInLiesAboveTheOneGoingOut() throws {
        var stage = CalendarZoomStage()
        stage.start(at: .year)
        _ = stage.mount(.month, hidden: Self.hiddenLook)

        let year = try XCTUnwrap(stage.layers.first { $0.zoom == .year })
        let month = try XCTUnwrap(stage.layers.first { $0.zoom == .month })

        XCTAssertGreaterThan(month.order, year.order)
    }

    func testFinishingTheLastRevealParksTheViewsThatWentOut() {
        var stage = CalendarZoomStage()
        stage.start(at: .year)
        _ = stage.mount(.month, hidden: Self.hiddenLook)
        stage.reveal(.month) { _ in Self.outgoingLook }

        stage.finish(stage.generation)

        XCTAssertEqual(phases(of: stage), ["month": .shown, "year": .parked])
        XCTAssertEqual(stage.layers.first { $0.zoom == .year }?.hidden, CalendarZoomEffect(isParked: true))
        XCTAssertEqual(
            stage.mount(.year, hidden: Self.hiddenLook),
            .needsLook,
            "A change straight back finds the view laid out"
        )
    }

    func testAnEarlierRevealFinishingDuringALaterChangeRemovesNothing() {
        var stage = CalendarZoomStage()
        stage.start(at: .year)
        _ = stage.mount(.month, hidden: Self.hiddenLook)
        stage.reveal(.month) { _ in Self.outgoingLook }
        let first = stage.generation
        _ = stage.mount(.day, hidden: Self.hiddenLook)
        stage.reveal(.day) { _ in Self.outgoingLook }

        stage.finish(first)

        XCTAssertEqual(
            phases(of: stage),
            ["year": .leaving, "month": .leaving, "day": .shown],
            "The first change's end must not hide a view the second one is still moving"
        )

        stage.finish(stage.generation)

        XCTAssertEqual(phases(of: stage), ["year": .parked, "month": .parked, "day": .shown])
    }

    func testAViewThatNeverGotShownIsDroppedWhenAnotherChangeFollows() {
        var stage = CalendarZoomStage()
        stage.start(at: .year)
        _ = stage.mount(.month, hidden: Self.hiddenLook)

        let mounting = stage.mount(.day, hidden: Self.hiddenLook)

        XCTAssertEqual(mounting, .needsWarmUp)
        XCTAssertEqual(phases(of: stage), ["year": .shown, "day": .pending])
    }

    func testAViewStillMountedComesBackAtOnceAndAboveTheOthers() throws {
        var stage = CalendarZoomStage()
        stage.start(at: .year)
        _ = stage.mount(.month, hidden: Self.hiddenLook)
        stage.reveal(.month) { _ in Self.outgoingLook }
        let yearOrderBefore = try XCTUnwrap(stage.layers.first { $0.zoom == .year }).order

        let mounting = stage.mount(.year, hidden: Self.hiddenLook)

        XCTAssertEqual(mounting, .ready, "The year is still mounted, going out, so it needs no layout")
        let year = try XCTUnwrap(stage.layers.first { $0.zoom == .year })
        let month = try XCTUnwrap(stage.layers.first { $0.zoom == .month })
        XCTAssertGreaterThan(year.order, yearOrderBefore)
        XCTAssertGreaterThan(year.order, month.order)
        XCTAssertEqual(
            phases(of: stage),
            ["year": .leaving, "month": .shown],
            "It is only mounted again; revealing shows it"
        )
    }

    func testViewsOfTheOtherZoomsAreParkedOnceAndOnlyWhereNothingIsMounted() {
        var stage = CalendarZoomStage()
        stage.start(at: .month)
        XCTAssertEqual(Set(stage.unmounted), [.year, .day])

        stage.park(.year)
        stage.park(.year)
        stage.park(.month)

        XCTAssertEqual(phases(of: stage), ["month": .shown, "year": .parked])
        XCTAssertEqual(stage.unmounted, [.day])
    }

    func testAParkedViewTakesTheLookOfTheChangeAndNeedsOneMoreStepBeforeItIsRevealed() {
        var stage = CalendarZoomStage()
        stage.start(at: .month)
        stage.park(.day)

        let mounting = stage.mount(.day, hidden: Self.hiddenLook)

        XCTAssertEqual(mounting, .needsLook)
        XCTAssertEqual(phases(of: stage), ["month": .shown, "day": .leaving])
        XCTAssertEqual(stage.layers.first { $0.zoom == .day }?.hidden, Self.hiddenLook)

        stage.reveal(.day) { _ in Self.outgoingLook }

        XCTAssertEqual(phases(of: stage), ["month": .leaving, "day": .shown])
    }

    func testAChangeKeepsTheParkedViewOfTheThirdZoomAndFinishingTheChangeParksTheOneGoingOut() {
        var stage = CalendarZoomStage()
        stage.start(at: .month)
        stage.park(.day)
        stage.park(.year)
        _ = stage.mount(.day, hidden: Self.hiddenLook)
        stage.reveal(.day) { _ in Self.outgoingLook }

        stage.finish(stage.generation)

        XCTAssertEqual(phases(of: stage), ["month": .parked, "day": .shown, "year": .parked])
        XCTAssertEqual(stage.unmounted, [])
    }

    func testAParkedViewIsNotTakenAwayWhenAnotherViewIsMountedForAChange() {
        var stage = CalendarZoomStage()
        stage.start(at: .year)
        stage.park(.day)

        _ = stage.mount(.month, hidden: Self.hiddenLook)

        XCTAssertEqual(phases(of: stage), ["year": .shown, "day": .parked, "month": .pending])
    }

    func testEveryZoomHasItsOwnKey() {
        XCTAssertEqual(Set([CalendarZoom.year, .month, .day].map(\.stageKey)).count, 3)
    }

    // MARK: - Look of a change
    func testAYearOpensOutOfItsSmallMonthAndTheMonthGrowsOutOfIt() {
        let change = CalendarZoomTransition(
            source: .year,
            target: .month,
            month: 5,
            monthFrame: CGRect(x: 100, y: 200, width: 120, height: 160),
            space: CGSize(width: 400, height: 800),
            stripDay: nil,
            monthDay: nil
        )

        XCTAssertEqual(change.effect(for: .year).scale, 1 / 0.3, accuracy: 0.0001)
        XCTAssertEqual(change.effect(for: .year).share, 0)
        XCTAssertEqual(change.effect(for: .month).scale, 0.3, accuracy: 0.0001)
    }

    func testAMonthGoingToAYearShrinksIntoItsSmallMonthAndTheYearComesInFromTheScaleOfTheMonth() {
        let change = CalendarZoomTransition(
            source: .month,
            target: .year,
            month: 5,
            monthFrame: CGRect(x: 100, y: 200, width: 120, height: 160),
            space: CGSize(width: 400, height: 800),
            stripDay: nil,
            monthDay: nil
        )

        XCTAssertEqual(change.effect(for: .year).scale, 1 / 0.3, accuracy: 0.0001)
        XCTAssertEqual(change.effect(for: .month).scale, 0.3, accuracy: 0.0001)
    }

    func testAMonthMovesItsRowOntoTheStripAndDropsTheRowsBelowWhileTheDayMovesOnlyItsStrip() {
        let change = CalendarZoomTransition(
            source: .month,
            target: .day,
            month: 5,
            monthFrame: nil,
            space: CGSize(width: 400, height: 800),
            stripDay: CGRect(x: 0, y: 100, width: 40, height: 40),
            monthDay: CGRect(x: 0, y: 300, width: 40, height: 40)
        )

        XCTAssertEqual(change.effect(for: .month).offset, -200)
        XCTAssertEqual(change.effect(for: .month).drop, 1000, "The rows below go a space down from their place")
        XCTAssertEqual(change.effect(for: .month).stripShift, 0)
        XCTAssertEqual(change.effect(for: .day).offset, 0, "The day's timeline comes in where it rests")
        XCTAssertEqual(change.effect(for: .day).stripShift, 200)
        XCTAssertEqual(change.effect(for: .day).drop, 0)
        XCTAssertTrue(change.effect(for: .month).keepsRow)
        XCTAssertFalse(change.effect(for: .day).keepsRow)
    }

    func testADayAndAMonthChangeWithoutMeasuresOnlyFade() {
        let change = CalendarZoomTransition(
            source: .day,
            target: .month,
            month: 5,
            monthFrame: nil,
            space: CGSize(width: 400, height: 800),
            stripDay: nil,
            monthDay: CGRect(x: 0, y: 300, width: 40, height: 40)
        )

        XCTAssertEqual(change.effect(for: .month), CalendarZoomEffect())
        XCTAssertEqual(change.effect(for: .day), CalendarZoomEffect())
    }

    func testAMonthKeepingItsRowFadesItsPartsOnceAndNotWholeAndShownItFadesNothing() {
        let hidden = CalendarZoomEffect(offset: -200, keepsRow: true)

        XCTAssertEqual(hidden.share, 0)
        XCTAssertEqual(hidden.shown.share, 1)
        XCTAssertTrue(hidden.keepsRow)
        XCTAssertTrue(hidden.shown.keepsRow, "A shown month is still the one that keeps its row, only not faded")
        XCTAssertEqual(hidden.shown.offset, 0)
    }

    func testAShownLookDropsNothingAndMovesNoStrip() {
        let month = CalendarZoomEffect(offset: -200, keepsRow: true, drop: 1000)
        let day = CalendarZoomEffect(stripShift: 200)

        XCTAssertEqual(month.shown.drop, 0)
        XCTAssertEqual(day.shown.stripShift, 0)
    }
}

// MARK: - Helpers
private extension CalendarZoomStageTests {

    static let hiddenLook = CalendarZoomEffect(scale: 0.3, anchor: .topLeading)
    static let outgoingLook = CalendarZoomEffect(offset: 40)

    /// The phase of each mounted view by the name of its zoom.
    func phases(of stage: CalendarZoomStage) -> [String: CalendarZoomStage.Layer.Phase] {
        Dictionary(uniqueKeysWithValues: stage.layers.map { (String(describing: $0.zoom), $0.phase) })
    }
}
