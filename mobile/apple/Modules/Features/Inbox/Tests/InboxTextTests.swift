import CoreKit
import XCTest

@testable import InboxFeature

/// The texts and formats the screen builds from what the shared ViewModel says.
final class InboxTextTests: XCTestCase {

    // MARK: - Failures
    func testEveryFailureHasItsOwnText() {
        let failures: [FailureKind?] = [.unavailable, .invalidData, .unauthorized, .notFound, .rejected, nil]
        let messages = failures.map { FailureKind.message(for: $0) }
        XCTAssertEqual(Set(messages).count, failures.count)
        XCTAssertFalse(messages.contains { $0.hasPrefix("failure.") })
    }

    // MARK: - Cards
    func testEveryKindOfCardHasItsOwnChipAndTheRisksTheirOwnText() {
        let types: [InboxCardType] = [
            .task, .event, .page, .journal, .project, .company, .person, .health, .file, .recording, .mcp,
            .invalid, .clarify, .transcriptEvent, .speaker, .approval, .unsupported
        ]
        let chips = types.map(\.chipText)
        XCTAssertEqual(Set(chips).count, types.count)
        XCTAssertFalse(chips.contains { $0.hasPrefix("inbox.") })
        let risks: [InboxRiskLevel] = [.irreversible, .outbound, .breaksLink, .write]
        XCTAssertEqual(Set(risks.map(\.text)).count, risks.count)
        XCTAssertFalse(risks.contains { $0.text.hasPrefix("inbox.") })
    }

    func testTheChatOfACardIsAboutTheInboxItemItWasMadeFrom() {
        let capture = InboxCard(
            id: "card", type: .task, origin: InboxOrigin(kind: .capture, itemId: "item"), quotes: ["Call", "Jana"]
        )
        let chip = InboxCardType.task.chipText
        XCTAssertEqual(capture.sempTarget, SempTarget(kind: .inbox, title: "Call Jana", meta: chip, itemId: "item"))
        let unnamed = InboxOrigin(kind: .capture, itemId: "")
        for origin in [unnamed, InboxOrigin(kind: .transcript), InboxOrigin(kind: .run), nil] {
            let card = InboxCard(id: "card", type: .task, origin: origin)
            XCTAssertEqual(card.sempTarget, SempTarget(kind: .inbox, title: chip, meta: chip, itemId: nil))
        }
    }

    func testAFieldTheAppDeclaresItselfIsLabelledByItsKeyAndAServerLabelWins() {
        XCTAssertEqual(InboxField(key: "who", type: .choice).title, "Person")
        XCTAssertEqual(InboxField(key: "name", type: .text, label: "Název").title, "Název")
        XCTAssertEqual(InboxField(key: "unknownKey", type: .text).title, "unknownKey")
        XCTAssertEqual(InboxField(key: "x", type: .text, placeholder: "").hint, nil)
        XCTAssertEqual(InboxField(key: "x", type: .text, placeholder: "Name").hint, "Name")
    }

    func testTheProjectFieldTheAppAddsReadsProjectInBothLanguages() throws {
        XCTAssertEqual(InboxField(key: "project", type: .select).title, "Project")
        let path = try XCTUnwrap(Bundle.module.path(forResource: "cs", ofType: "lproj"))
        let czech = try XCTUnwrap(Bundle(path: path))
        XCTAssertEqual(czech.localizedString(forKey: "inbox.field.project", value: nil, table: nil), "Projekt")
    }

    func testAStaticOptionIsLabelledByTheAppAndAServerLabelWins() {
        XCTAssertEqual(InboxChoice(id: "start").title(in: "placement"), "Start")
        XCTAssertEqual(InboxChoice(id: "auto").title(in: "language"), "Detect")
        XCTAssertEqual(InboxChoice(id: nil, none: true).title(in: "project"), "None")
        XCTAssertEqual(InboxChoice(id: "todo", label: "K udělání").title(in: "status"), "K udělání")
        XCTAssertEqual(InboxChoice(id: "mystery").title(in: "status"), "mystery")
    }

    func testAnAvatarTakesTheInitialsOfAPersonOrTheOnesTheServerGave() {
        XCTAssertEqual(InboxChoice(id: "p", label: "Jana Kovářová").avatarInitials, "JK")
        XCTAssertEqual(InboxChoice(id: "p", label: "Máma").avatarInitials, "M")
        XCTAssertEqual(InboxChoice(id: "p", label: "Jana", initials: "JJ").avatarInitials, "JJ")
    }

    // MARK: - Spaces
    func testEveryRefusalOfASpaceHasItsOwnText() {
        let messages = InboxSpaceRefusal.allCases.map(\.message)
        XCTAssertEqual(Set(messages).count, InboxSpaceRefusal.allCases.count)
        XCTAssertFalse(messages.contains { $0.hasPrefix("inbox.") })
    }

    func testADestinationNamesItsSpaceAndTheValuesThatStayBehind() throws {
        let target = InboxSpaceTarget(
            spaceId: "s1",
            spaceName: "Family",
            project: ProjectRef(id: "p1", title: "Garden")
        )
        XCTAssertTrue(target.sharedText.contains("Family"), target.sharedText)
        XCTAssertNil(InboxDestination(target: target).omittedText)
        let named = try XCTUnwrap(InboxDestination(target: target, omitted: ["People", "Tags"]).omittedText)
        XCTAssertTrue(named.contains("People") && named.contains("Tags"), named)
        XCTAssertFalse(named.contains("other values"), named)
        let unnamed = try XCTUnwrap(InboxDestination(target: target, omitsUnnamed: true).omittedText)
        XCTAssertTrue(unnamed.contains("other values"), unnamed)
    }

    func testAnotherItemIsNamedWithItsDatabase() {
        XCTAssertEqual(InboxSharedItem(name: "Jana", database: "People").title, "Jana · People")
        XCTAssertEqual(InboxSharedItem(name: nil, database: "People").title, "an item without a name · People")
        XCTAssertEqual(InboxSharedItem(name: "Jana", database: nil).title, "Jana")
    }

    func testAValueTheMembersReadIsShownInTheStyleOfThePerson() {
        let locale = Locale(identifier: "cs_CZ")
        let options = ["Doma", "Venku"].map { FieldOption(key: $0, label: $0, color: nil) }
        let cases: [(FieldContent, String?)] = [
            (.empty, nil),
            (.text("Bring the ladder"), "Bring the ladder"),
            (.link("https://alldots.app"), "https://alldots.app"),
            (.number(1.5), "1,5"),
            (.flag(true), "Yes"),
            (.flag(false), nil),
            (.day("2026-10-16"), InboxFormatting.day("2026-10-16", locale: locale)),
            (.day("soon"), "soon"),
            (.day("2026-02-30"), "2026-02-30"),
            (.clock("09:05"), "9:05"),
            (.clock("24:00"), "0:00"),
            (.clock("noon"), "noon"),
            (.choices(options), "Doma, Venku")
        ]
        cases.forEach { XCTAssertEqual(InboxFormatting.text(for: $0.0, locale: locale), $0.1) }
    }

    func testTheNoticeNamesTheItemAndItsSpace() {
        let known = InboxResult(label: "Call", databaseKey: "tasks", itemId: "t1", spaceId: "s1", spaceName: "Family")
        XCTAssertTrue(known.savedInSpaceText.contains("Call") && known.savedInSpaceText.contains("Family"))
        let lost = InboxResult(label: "Call", databaseKey: "tasks", itemId: "t1", spaceId: "s1")
        XCTAssertTrue(lost.savedInSpaceText.contains("Call"))
        XCTAssertNotEqual(lost.savedInSpaceText, known.savedInSpaceText)
    }

    func testAnUndoNamesTheItemsOfTheSpace() {
        let kept = InboxSpaceUndoText.kept(["Call", ""])
        XCTAssertTrue(kept.contains("Call") && kept.contains("an item without a name"), kept)
        XCTAssertTrue(InboxSpaceUndoText.changed("Call").contains("Call"))
    }

    func testTheNoticeTheRefusalsTheToastsAndTheUndoSpeakOfAProjectInBothLanguages() throws {
        let path = try XCTUnwrap(Bundle.module.path(forResource: "cs", ofType: "lproj"))
        let czech = try XCTUnwrap(Bundle(path: path))
        let keys = [
            "inbox.destination.omitted", "inbox.destination.shared", "inbox.destination.refusal.moduleOff",
            "inbox.destination.refusal.notForSpace", "inbox.destination.refusal.notFound",
            "inbox.destination.refusal.notOwner", "inbox.kept.title", "inbox.toast.doneInSpace",
            "inbox.toast.doneInUnnamedSpace", "inbox.undo.changed"
        ]
        // These two say in English only the name of the project.
        let namedOnly: Set = ["inbox.destination.shared", "inbox.toast.doneInSpace"]
        for key in keys {
            let english = String(localized: String.LocalizationValue(key), bundle: .module)
            let translated = czech.localizedString(forKey: key, value: nil, table: nil)
            let expected = namedOnly.contains(key) ? "@" : "project"
            XCTAssertTrue(english.lowercased().contains(expected), "\(key): \(english)")
            XCTAssertTrue(translated.lowercased().contains("projekt"), "\(key): \(translated)")
        }
    }

    // MARK: - Dates
    func testADayIsShownWithItsWeekdayInTheLocaleOfThePerson() throws {
        let english = try XCTUnwrap(InboxFormatting.day("2026-10-16", locale: Locale(identifier: "en_US")))
        XCTAssertTrue(english.contains("Fri"), english)
        XCTAssertTrue(english.contains("2026"), english)
        let czech = try XCTUnwrap(InboxFormatting.day("2026-10-16T09:00", locale: Locale(identifier: "cs_CZ")))
        XCTAssertTrue(czech.contains("pá"), czech)
        XCTAssertNil(InboxFormatting.day("soon"))
        XCTAssertNil(InboxFormatting.day(nil))
    }

    func testATimeIsShownInTheStyleOfThePersonAndATextThatIsNoTimeIsNone() throws {
        let english = try XCTUnwrap(InboxFormatting.time("14:30", locale: Locale(identifier: "en_US")))
        XCTAssertTrue(english.contains("2:30"), english)
        let czech = try XCTUnwrap(InboxFormatting.time("09:05", locale: Locale(identifier: "cs_CZ")))
        XCTAssertTrue(czech.contains("9:05"), czech)
        XCTAssertNil(InboxFormatting.time("25:00"))
        XCTAssertNil(InboxFormatting.time("noon"))
        XCTAssertNil(InboxFormatting.time(nil))
    }

    func testACaptureIsShownByItsDayAndItsTime() throws {
        let locale = Locale(identifier: "en_US")
        let shown = try XCTUnwrap(InboxFormatting.captured(date: "2026-10-16", time: "08:12", locale: locale))
        XCTAssertTrue(shown.contains("Fri") && shown.contains("8:12"), shown)
        XCTAssertEqual(InboxFormatting.captured(date: nil, time: nil), nil)
    }

    func testTodayIsAnIsoDay() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let today = InboxFormatting.today(now: now)
        XCTAssertEqual(today, IsoDay.string(from: now))
        XCTAssertNotNil(today.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression))
    }
}
