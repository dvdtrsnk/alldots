import Foundation
import SharedSDK
import XCTest

@testable import CoreKit

/// The device's copy of the appearance and layout preferences: the keys the screens use, what the device agreed on with
/// the server, and the changes the sync is told about.
final class AppPreferencesTests: XCTestCase {

    // MARK: - Storage
    @MainActor
    func testNothingStoredIsTheDefaultsOnBothSides() throws {
        let storage = DefaultsAppPreferencesStorage(defaults: try Self.isolatedDefaults())

        let held = storage.load()

        XCTAssertEqual(held.shown, SharedSDK.AppPreferences(
            colorScheme: .system, calendarHourHeight: nil, calendarMonthRowHeight: nil,
            sempBubbleSide: .right, sempBubbleY: nil
        ))
        XCTAssertEqual(held.agreed, held.shown)
    }

    @MainActor
    func testWhatTheScreensWriteIsWhatTheSyncReads() throws {
        let defaults = try Self.isolatedDefaults()
        defaults.set("dark", forKey: AppPreferenceKeys.colorScheme)
        defaults.set(72.5, forKey: AppPreferenceKeys.calendarHourHeight)
        defaults.set(119.0, forKey: AppPreferenceKeys.calendarMonthRowHeight)
        defaults.set("left", forKey: AppPreferenceKeys.sempBubbleSide)
        defaults.set(300.0, forKey: AppPreferenceKeys.sempBubbleY)

        let shown = DefaultsAppPreferencesStorage(defaults: defaults).load().shown

        XCTAssertEqual(shown.colorScheme, .dark)
        XCTAssertEqual(shown.calendarHourHeight?.doubleValue, 72.5)
        XCTAssertEqual(shown.calendarMonthRowHeight?.doubleValue, 119.0)
        XCTAssertEqual(shown.sempBubbleSide, .left)
        XCTAssertEqual(shown.sempBubbleY?.doubleValue, 300.0)
    }

    @MainActor
    func testABubbleHeightBelowZeroIsTheScreensWayOfSayingItNeverRested() throws {
        let defaults = try Self.isolatedDefaults()
        defaults.set(-1.0, forKey: AppPreferenceKeys.sempBubbleY)

        XCTAssertNil(DefaultsAppPreferencesStorage(defaults: defaults).load().shown.sempBubbleY)
    }

    @MainActor
    func testSavingWritesWhatTheScreensShowAndKeepsWhatTheDeviceAgreedOn() throws {
        let defaults = try Self.isolatedDefaults()
        let storage = DefaultsAppPreferencesStorage(defaults: defaults)
        let shown = SharedSDK.AppPreferences(
            colorScheme: .light, calendarHourHeight: KotlinDouble(value: 80), calendarMonthRowHeight: nil,
            sempBubbleSide: .left, sempBubbleY: KotlinDouble(value: 12)
        )
        let agreed = SharedSDK.AppPreferences(
            colorScheme: .dark, calendarHourHeight: nil, calendarMonthRowHeight: nil,
            sempBubbleSide: .right, sempBubbleY: nil
        )

        storage.save(preferences: SharedSDK.DeviceAppPreferences(shown: shown, agreed: agreed))

        XCTAssertEqual(defaults.string(forKey: AppPreferenceKeys.colorScheme), "light")
        XCTAssertEqual(defaults.double(forKey: AppPreferenceKeys.calendarHourHeight), 80)
        XCTAssertNil(defaults.object(forKey: AppPreferenceKeys.calendarMonthRowHeight))
        XCTAssertEqual(defaults.string(forKey: AppPreferenceKeys.sempBubbleSide), "left")
        XCTAssertEqual(defaults.double(forKey: AppPreferenceKeys.sempBubbleY), 12)
        let held = DefaultsAppPreferencesStorage(defaults: defaults).load()
        XCTAssertEqual(held.shown, shown)
        XCTAssertEqual(held.agreed, agreed)
    }

    @MainActor
    func testASizeBackAtTheDefaultRemovesItsKey() throws {
        let defaults = try Self.isolatedDefaults()
        defaults.set(80.0, forKey: AppPreferenceKeys.calendarHourHeight)
        let storage = DefaultsAppPreferencesStorage(defaults: defaults)
        let unset = SharedSDK.AppPreferences(
            colorScheme: .system, calendarHourHeight: nil, calendarMonthRowHeight: nil,
            sempBubbleSide: .right, sempBubbleY: nil
        )

        storage.save(preferences: SharedSDK.DeviceAppPreferences(shown: unset, agreed: unset))

        XCTAssertNil(defaults.object(forKey: AppPreferenceKeys.calendarHourHeight))
    }

    @MainActor
    func testClearingForgetsEveryPreferenceAndTheAgreement() throws {
        let defaults = try Self.isolatedDefaults()
        let storage = DefaultsAppPreferencesStorage(defaults: defaults)
        let changed = SharedSDK.AppPreferences(
            colorScheme: .dark, calendarHourHeight: KotlinDouble(value: 80),
            calendarMonthRowHeight: KotlinDouble(value: 99), sempBubbleSide: .left, sempBubbleY: KotlinDouble(value: 5)
        )
        storage.save(preferences: SharedSDK.DeviceAppPreferences(shown: changed, agreed: changed))

        storage.clear()

        for key in AppPreferenceKeys.all { XCTAssertNil(defaults.object(forKey: key), key) }
        XCTAssertEqual(storage.load(), DefaultsAppPreferencesStorage(defaults: try Self.isolatedDefaults()).load())
    }

    @MainActor
    func testAnAgreementThatCannotBeReadCountsAsTheDefaults() throws {
        let defaults = try Self.isolatedDefaults()
        defaults.set(Data("not json".utf8), forKey: "app.alldots.appPreferences.agreed")

        let held = DefaultsAppPreferencesStorage(defaults: defaults).load()

        XCTAssertEqual(held.agreed.colorScheme, .system)
        XCTAssertNil(held.agreed.calendarHourHeight)
    }

    // MARK: - Mapping
    @MainActor
    func testEveryPreferencesSyncResultMaps() {
        XCTAssertEqual(SharedDeviceNotifications.preferencesResult(.synced), .synced)
        XCTAssertEqual(SharedDeviceNotifications.preferencesResult(.failed), .failed)
    }

    // MARK: - Changes
    @MainActor
    func testAChangeOfAPreferenceKeyIsToldOnceAndOtherKeysAreNot() async throws {
        let defaults = try Self.isolatedDefaults()
        let changes = AppPreferenceChanges(defaults: defaults)
        var iterator = changes.stream().makeAsyncIterator()

        defaults.set("unrelated", forKey: "some.other.key")
        defaults.set("dark", forKey: AppPreferenceKeys.colorScheme)
        defaults.set("dark", forKey: AppPreferenceKeys.colorScheme)

        let told: Void? = await iterator.next()
        XCTAssertNotNil(told)
    }

    @MainActor
    func testEveryStreamIsToldOfTheSameChange() async throws {
        let defaults = try Self.isolatedDefaults()
        let changes = AppPreferenceChanges(defaults: defaults)
        var first = changes.stream().makeAsyncIterator()
        var second = changes.stream().makeAsyncIterator()

        defaults.set("dark", forKey: AppPreferenceKeys.colorScheme)

        let toldFirst: Void? = await first.next()
        let toldSecond: Void? = await second.next()
        XCTAssertNotNil(toldFirst)
        XCTAssertNotNil(toldSecond)
    }
}

private extension AppPreferencesTests {

    static func isolatedDefaults() throws -> UserDefaults {
        try XCTUnwrap(UserDefaults(suiteName: "app.alldots.tests.\(UUID().uuidString)"))
    }
}
