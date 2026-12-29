import SharedSDK
import XCTest

@testable import CoreKit

/// The Swift side of the shared `DeviceNotifications`: every mapping over Kotlin values, and the real Kotlin object
/// behind `SharedDeviceNotifications`.
final class DeviceNotificationsTests: XCTestCase {

    // MARK: - Mapping
    @MainActor
    func testTheTokenIsLowerCaseHexOfItsBytes() {
        XCTAssertEqual(SharedDeviceNotifications.hex(Data([0x00, 0x0A, 0xFF, 0x7C])), "000aff7c")
        XCTAssertEqual(SharedDeviceNotifications.hex(Data()), "")
    }

    @MainActor
    func testEveryEnvironmentAndKindMapsBothWays() {
        XCTAssertEqual(SharedDeviceNotifications.environment(.sandbox), .sandbox)
        XCTAssertEqual(SharedDeviceNotifications.environment(.production), .production)
        XCTAssertEqual(SharedDeviceNotifications.kind(.event), .event)
        XCTAssertEqual(SharedDeviceNotifications.kind(.task), .task)
        XCTAssertEqual(SharedDeviceNotifications.kind(.bedtime), .bedtime)
        XCTAssertEqual(SharedDeviceNotifications.sharedKind(.event), .event)
        XCTAssertEqual(SharedDeviceNotifications.sharedKind(.task), .task)
        XCTAssertEqual(SharedDeviceNotifications.sharedKind(.bedtime), .bedtime)
    }

    @MainActor
    func testTheSharedObjectSaysWhichNotificationBelongsToASpace() {
        let service = SharedDeviceNotifications(sessionStore: .memory)

        XCTAssertTrue(service.belongs(["space_id": "s1"], toSpace: "s1"))
        XCTAssertTrue(service.belongs(["link_href": "?page=project&id=p1&space=s1"], toSpace: "s1"))
        XCTAssertFalse(service.belongs(["link_href": "?page=project-invitations"], toSpace: "s1"))
    }

    @MainActor
    func testEveryTargetMaps() {
        let event = SharedSDK.NotificationTargetEvent(eventId: "e1", spaceId: nil)
        let spaceEvent = SharedSDK.NotificationTargetEvent(eventId: "e2", spaceId: "s1")
        let task = SharedSDK.NotificationTargetTask(taskId: "t1", spaceId: nil)
        let spaceTask = SharedSDK.NotificationTargetTask(taskId: "t2", spaceId: "s1")
        XCTAssertEqual(SharedDeviceNotifications.target(event), .event(id: "e1"))
        XCTAssertEqual(SharedDeviceNotifications.target(spaceEvent), .event(id: "e2", spaceId: "s1"))
        XCTAssertEqual(SharedDeviceNotifications.target(task), .task(id: "t1"))
        XCTAssertEqual(SharedDeviceNotifications.target(spaceTask), .task(id: "t2", spaceId: "s1"))
        XCTAssertEqual(SharedDeviceNotifications.target(SharedSDK.NotificationTargetInvitations.shared), .invitations)
        XCTAssertEqual(
            SharedDeviceNotifications.target(SharedSDK.NotificationTargetProjectInvitations.shared),
            .projectInvitations
        )
        XCTAssertEqual(
            SharedDeviceNotifications.target(SharedSDK.NotificationTargetProject(projectId: "p1", spaceId: "s1")),
            .project(id: "p1", spaceId: "s1")
        )
        XCTAssertEqual(SharedDeviceNotifications.target(SharedSDK.NotificationTargetProjects.shared), .projects)
        let item = SharedSDK.NotificationTargetItem(itemId: "i1", databaseKey: "events", spaceId: "s1")
        XCTAssertEqual(SharedDeviceNotifications.target(item), .item(id: "i1", databaseKey: "events", spaceId: "s1"))
    }

    @MainActor
    func testInstantsWithAndWithoutMillisecondsAreReadAndOthersAreNot() throws {
        let expected = Date(timeIntervalSince1970: 1_763_714_700)
        XCTAssertEqual(SharedDeviceNotifications.date("2025-11-21T08:45:00.000Z"), expected)
        XCTAssertEqual(SharedDeviceNotifications.date("2025-11-21T08:45:00Z"), expected)
        XCTAssertNil(SharedDeviceNotifications.date("tomorrow"))
        let written = SharedDeviceNotifications.instant(expected)
        XCTAssertEqual(SharedDeviceNotifications.date(written), expected)
    }

    @MainActor
    func testAReminderKeepsItsValuesAndOneWithAnUnreadableInstantIsLeftOut() {
        let shared = SharedSDK.DeviceReminder(
            identifier: "e1:2025-11-21T08:45:00.000Z",
            kind: .event,
            itemId: "e1",
            title: "Dinner",
            fireAt: "2025-11-21T08:45:00.000Z",
            startsAt: "2025-11-21T09:00:00.000Z",
            spaceId: "s1"
        )
        XCTAssertEqual(
            SharedDeviceNotifications.reminder(shared),
            DeviceReminder(
                identifier: "e1:2025-11-21T08:45:00.000Z",
                kind: .event,
                itemId: "e1",
                title: "Dinner",
                fireAt: Date(timeIntervalSince1970: 1_763_714_700),
                startsAt: Date(timeIntervalSince1970: 1_763_715_600),
                spaceId: "s1"
            )
        )
        let unreadable = SharedSDK.DeviceReminder(
            identifier: "t1:x",
            kind: .task,
            itemId: "t1",
            title: "Call",
            fireAt: "soon",
            startsAt: "2025-11-21T09:00:00.000Z",
            spaceId: nil
        )
        XCTAssertNil(SharedDeviceNotifications.reminder(unreadable))
    }

    @MainActor
    func testANightKeepsItsValuesAndOneWithAnUnreadableInstantIsLeftOut() {
        let shared = SharedSDK.DeviceSleepMoment(
            night: "2025-11-21",
            bedAt: "2025-11-21T22:30:00.000Z",
            wakeAt: "2025-11-22T06:45:00Z",
            alarm: true,
            skippedTriggerIds: ["t1"]
        )
        XCTAssertEqual(
            SharedDeviceNotifications.sleepMoment(shared),
            SleepMoment(
                night: "2025-11-21",
                bedAt: Date(timeIntervalSince1970: 1_763_764_200),
                wakeAt: Date(timeIntervalSince1970: 1_763_793_900),
                alarm: true,
                skippedTriggerIds: ["t1"]
            )
        )
        let unreadableBed = SharedSDK.DeviceSleepMoment(
            night: "2025-11-21",
            bedAt: "late",
            wakeAt: "2025-11-22T06:45:00Z",
            alarm: false,
            skippedTriggerIds: []
        )
        let unreadableWake = SharedSDK.DeviceSleepMoment(
            night: "2025-11-21",
            bedAt: "2025-11-21T22:30:00.000Z",
            wakeAt: "morning",
            alarm: false,
            skippedTriggerIds: []
        )
        XCTAssertNil(SharedDeviceNotifications.sleepMoment(unreadableBed))
        XCTAssertNil(SharedDeviceNotifications.sleepMoment(unreadableWake))
    }

    @MainActor
    func testTheScheduleCarriesItsTriggersTheSleepFocusSwitchAndOnlyTheNightsItCanRead() {
        let readable = SharedSDK.DeviceSleepMoment(
            night: "2025-11-21", bedAt: "2025-11-21T22:30:00.000Z", wakeAt: "2025-11-22T06:45:00Z",
            alarm: true, skippedTriggerIds: []
        )
        let unreadable = SharedSDK.DeviceSleepMoment(
            night: "2025-11-22", bedAt: "late", wakeAt: "2025-11-23T06:45:00Z", alarm: true, skippedTriggerIds: []
        )
        let schedule = SharedDeviceNotifications.sleepSchedule(
            SharedSDK.DeviceSleepSchedule(
                moments: [readable, unreadable],
                triggers: [SharedSDK.SleepTriggerItem(
                    id: "t1", moment: .bedtime, offsetMinutes: 30, code: "4Z", type: .custom
                )],
                turnsOffSleepFocus: true
            )
        )

        XCTAssertEqual(schedule.moments.map(\.night), ["2025-11-21"])
        XCTAssertEqual(
            schedule.triggers,
            [SleepShortcutTrigger(id: "t1", anchor: .bedtime, offsetMinutes: 30, code: "4Z", kind: .custom)]
        )
        XCTAssertTrue(schedule.turnsOffSleepFocus)
    }

    func testThePayloadKeepsOnlyStringKeysWithStringValues() {
        let userInfo: [AnyHashable: Any] = [
            "aps": ["alert": ["title": "Family"]],
            "event_id": "e1",
            "calendar_id": "c1",
            "count": 3,
            7: "seven"
        ]
        XCTAssertEqual(NotificationPayload.strings(of: userInfo), ["event_id": "e1", "calendar_id": "c1"])
    }

    // MARK: - Through the Kotlin object
    @MainActor
    func testATappedPushOrReminderLeadsWhereTheSharedLayerSays() {
        let notifications = SharedDeviceNotifications(sessionStore: .memory)
        XCTAssertEqual(notifications.target(of: ["event_id": "e1", "calendar_id": "c1"]), .event(id: "e1"))
        XCTAssertEqual(
            notifications.target(of: ["event_id": "e2", "space_id": "s1"]),
            .event(id: "e2", spaceId: "s1")
        )
        XCTAssertEqual(notifications.target(of: ["invitation_id": "i1"]), .invitations)
        XCTAssertNil(notifications.target(of: ["link_href": "/?page=spaces"]))
        XCTAssertNil(notifications.target(of: ["link_href": "?page=space-invitations"]))
        XCTAssertEqual(notifications.target(of: ["link_href": "?page=project-invitations"]), .projectInvitations)
        XCTAssertEqual(
            notifications.target(of: ["link_href": "?page=project&id=p1&space=s1"]),
            .project(id: "p1", spaceId: "s1")
        )
        XCTAssertNil(notifications.target(of: ["link_href": "?page=project&space=s1"]))
        XCTAssertNil(notifications.target(of: ["link_href": "?page=project&id=p1"]))
        XCTAssertEqual(notifications.target(of: ["link_href": "?page=projects"]), .projects)
        XCTAssertNil(notifications.target(of: ["link_href": "/approvals"]))
        XCTAssertEqual(
            notifications.target(of: ["link_href": "/?page=task&id=t9", "space_id": "s1"]),
            .task(id: "t9", spaceId: "s1")
        )
        XCTAssertEqual(notifications.target(of: ["link_href": "/?page=task&id=t9"]), .task(id: "t9", spaceId: nil))
        let reminder = DeviceReminder(
            identifier: "t1:x",
            kind: .task,
            itemId: "t1",
            title: "Call",
            fireAt: Date(timeIntervalSince1970: 1_763_714_700),
            startsAt: Date(timeIntervalSince1970: 1_763_714_700)
        )
        XCTAssertEqual(notifications.target(of: notifications.userInfo(of: reminder)), .task(id: "t1"))
        let spaceEvent = DeviceReminder(
            identifier: "e9:x",
            kind: .event,
            itemId: "e9",
            title: "Dinner",
            fireAt: Date(timeIntervalSince1970: 1_763_714_700),
            startsAt: Date(timeIntervalSince1970: 1_763_714_700),
            spaceId: "s1"
        )
        XCTAssertEqual(notifications.userInfo(of: spaceEvent)["space_id"], "s1")
        XCTAssertEqual(
            notifications.target(of: notifications.userInfo(of: spaceEvent)),
            .event(id: "e9", spaceId: "s1")
        )
        XCTAssertEqual(notifications.resync(of: ["kind": "remindersResync"]), .reminders)
        XCTAssertEqual(notifications.resync(of: ["kind": "sleepResync"]), .sleepAlarms)
        XCTAssertNil(notifications.resync(of: ["event_id": "e1"]))
        let bedtime = DeviceReminder(
            identifier: "bedtime:2025-11-21:x",
            kind: .bedtime,
            itemId: "",
            title: "",
            fireAt: Date(timeIntervalSince1970: 1_763_714_700),
            startsAt: Date(timeIntervalSince1970: 1_763_716_500)
        )
        XCTAssertEqual(notifications.userInfo(of: bedtime), [:])
    }

    @MainActor
    func testEveryResyncAndSleepAlarmResultMaps() {
        XCTAssertEqual(SharedDeviceNotifications.resync(.reminders), .reminders)
        XCTAssertEqual(SharedDeviceNotifications.resync(.sleepAlarms), .sleepAlarms)
        XCTAssertEqual(SharedDeviceNotifications.result(.synced), .synced)
        XCTAssertEqual(SharedDeviceNotifications.result(.unsupported), .unsupported)
        XCTAssertEqual(SharedDeviceNotifications.result(.readFailed), .readFailed)
        XCTAssertEqual(SharedDeviceNotifications.result(.notAuthorized), .notAuthorized)
        XCTAssertEqual(SharedDeviceNotifications.result(.limitReached), .limitReached)
        XCTAssertEqual(SharedDeviceNotifications.result(.deviceFailed), .deviceFailed)
    }

    @MainActor
    func testATaskAlarmOutcomeMapsItsResultAndTheRemindersThatRing() {
        let outcome = SharedDeviceNotifications.outcome(
            SharedSDK.TaskAlarmSyncOutcome(result: .notAuthorized, ringing: ["t1:a", "t2:b"])
        )
        XCTAssertEqual(outcome, TaskAlarmOutcome(result: .notAuthorized, ringing: ["t1:a", "t2:b"]))
    }

    @MainActor
    func testADeviceWithoutAlarmsHasNoTaskAlarmsToKeepInStep() async {
        let notifications = SharedDeviceNotifications(sessionStore: .memory)
        let synced = await notifications.syncTaskAlarms()
        let removed = await notifications.removeTaskAlarms()
        XCTAssertEqual(synced, TaskAlarmOutcome(result: .unsupported, ringing: []))
        XCTAssertEqual(removed, TaskAlarmOutcome(result: .unsupported, ringing: []))
    }

    @MainActor
    func testADeviceWithoutAlarmsHasNoSleepAlarmsToKeepInStep() async {
        let notifications = SharedDeviceNotifications(sessionStore: .memory)
        let synced = await notifications.syncSleepAlarms()
        let removed = await notifications.removeSleepAlarms()
        XCTAssertEqual(synced, .unsupported)
        XCTAssertEqual(removed, .unsupported)
    }

    @MainActor
    func testWithoutASessionNothingIsRegisteredOrRead() async {
        let notifications = SharedDeviceNotifications(sessionStore: .memory)
        let registered = await notifications.register(deviceToken: Data([0xAB]), environment: .sandbox)
        let reminders = await notifications.reminders(from: Date())
        let badge = await notifications.badge()
        XCTAssertFalse(registered)
        XCTAssertNil(reminders)
        XCTAssertNil(badge)
    }

    // MARK: - Notification settings
    @MainActor
    func testTheNotificationSettingsEffectMaps() {
        XCTAssertEqual(
            SharedNotificationSettingsScreenModel.effect(SharedSDK.NotificationSettingsEffectRequestPermission.shared),
            .requestPermission
        )
    }
}
