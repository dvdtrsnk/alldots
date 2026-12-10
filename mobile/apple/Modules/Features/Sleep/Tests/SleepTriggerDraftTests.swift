import CoreKit
import XCTest

@testable import SleepFeature

@MainActor
final class SleepTriggerDraftTests: XCTestCase {

    private var defaults: UserDefaults!
    private var store: SleepTriggerStore!
    private var modeOff: SleepModeOff!

    override func setUp() {
        super.setUp()
        defaults = UserDefaults(suiteName: "SleepTriggerDraftTests.\(UUID().uuidString)")
        store = SleepTriggerStore(defaults: defaults)
        modeOff = SleepModeOff(defaults: defaults)
    }

    private func draft() -> SleepTriggerDraft {
        SleepTriggerDraft(store: store, modeOff: modeOff)
    }

    func testChangesStayInTheDraftUntilTheyAreCommitted() {
        let kept = SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: "2A")
        store.save(kept)
        let draft = draft()

        draft.save(SleepShortcutTrigger(anchor: .bedtime, offsetMinutes: 0, code: "3B"))
        draft.remove(id: kept.id)
        draft.turnsOffOnStop = true

        XCTAssertEqual(draft.custom.map(\.code), ["3B"])
        XCTAssertEqual(store.load(), [kept])
        XCTAssertFalse(modeOff.isEnabled)
    }

    func testCommitWritesTheAddedChangedAndRemovedTriggersAndTheFocusSwitch() {
        let removed = SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: "2A")
        let changed = SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -30, code: "3B")
        store.save(removed)
        store.save(changed)
        let draft = draft()

        var moved = changed
        moved.offsetMinutes = -45
        let added = SleepShortcutTrigger.sleepModeOn()
        draft.remove(id: removed.id)
        draft.save(moved)
        draft.save(added)
        draft.turnsOffOnStop = true
        draft.commit()

        XCTAssertEqual(Set(store.load()), [moved, added])
        XCTAssertTrue(modeOff.isEnabled)
    }

    func testDiscardShowsTheStoresAgain() {
        let draft = draft()
        draft.save(SleepShortcutTrigger.sleepModeOn())
        draft.turnsOffOnStop = true
        draft.discard()

        XCTAssertNil(draft.sleepModeOn)
        XCTAssertFalse(draft.turnsOffOnStop)
        XCTAssertTrue(store.load().isEmpty)
    }
}
