import AppKit
import CoreKit
import MacKit
@testable import MacSemp
import UniformTypeIdentifiers
import XCTest

/// Files on their way into a message by paste, drop and the picker.
@MainActor
final class SempFileIntakeTests: XCTestCase {

    private var folder = URL.temporaryDirectory
    private var file = URL.temporaryDirectory

    override func setUp() async throws {
        folder = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        file = folder.appending(path: "notes.txt")
        try Data("hello".utf8).write(to: file)
    }

    override func tearDown() async throws {
        try FileManager.default.removeItem(at: folder)
    }

    // MARK: - Paste
    func testAPasteIsTakenForFilesOnlyWhenItIsNotText() async throws {
        let cases: [(String, (NSPasteboard) -> Void, (holdsFiles: Bool, read: [String]))] = [
            ("text", { $0.setString("hello", forType: .string) }, (false, [])),
            ("a file", { [file] in _ = $0.writeObjects([file as NSURL]) }, (true, ["notes.txt"])),
            ("a folder", { [folder] in _ = $0.writeObjects([folder as NSURL]) }, (true, [])),
            ("a picture", { $0.setData(Data([1, 2]), forType: .png) }, (true, ["png"])),
            ("a picture with text", {
                $0.setString("hello", forType: .string)
                $0.setData(Data([1, 2]), forType: .png)
            }, (false, ["png"]))
        ]
        for (name, fill, expected) in cases {
            let pasteboard = NSPasteboard.withUniqueName()
            defer { pasteboard.releaseGlobally() }
            pasteboard.clearContents()
            fill(pasteboard)

            XCTAssertEqual(SempFileIntake.holdsFiles(pasteboard), expected.holdsFiles, name)
            // A pasted picture is named for the moment, so only its extension is told apart.
            let read = await SempFileIntake.read(SempFileIntake.sources(pasteboard)).files.map {
                $0.name.hasPrefix("photo-") ? ($0.name as NSString).pathExtension : $0.name
            }
            XCTAssertEqual(read, expected.read, name)
        }
    }

    // MARK: - Drop
    func testADropGivesItsFilesAndPicturesAndLeavesFoldersOut() async throws {
        let picture = NSItemProvider()
        picture.suggestedName = "chart"
        picture.registerDataRepresentation(for: .png, visibility: .all) { done in
            done(Data([1, 2]), nil)
            return nil
        }
        let providers = [
            NSItemProvider(object: file as NSURL), NSItemProvider(object: folder as NSURL), picture
        ]

        let files = await SempDroppedFiles.read(providers)

        XCTAssertEqual(files, SempReadFiles(files: [
            SempPickedFile(name: "notes.txt", mimeType: "text/plain", data: Data("hello".utf8)),
            SempPickedFile(name: "chart.png", mimeType: "image/png", data: Data([1, 2]))
        ]))
    }

    func testADroppedPictureThatCannotBeReadIsReported() async {
        let picture = NSItemProvider()
        picture.registerDataRepresentation(for: .png, visibility: .all) { done in
            done(nil, CocoaError(.fileReadUnknown))
            return nil
        }

        let files = await SempDroppedFiles.read([picture])

        XCTAssertEqual(files, SempReadFiles(hasUnreadable: true))
    }

    // MARK: - One unreadable of three
    func testTheReadableFilesOfADropAPasteAndAPickAreKeptInTheirOrder() async throws {
        let (first, gone, third) = try three()
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.clearContents()
        pasteboard.writeObjects([first as NSURL, gone as NSURL, third as NSURL])
        var picked: [SempReadFiles] = []
        let reads = PendingReads()

        let dropped = await SempDroppedFiles.read([first, gone, third].map { NSItemProvider(object: $0 as NSURL) })
        let pasted = await SempFileIntake.read(SempFileIntake.sources(pasteboard))
        SempAttachButton(take: { picked.append($0) }, reads: reads).readFiles([first, gone, third])
        for _ in 0..<300 where picked.isEmpty { try await Task.sleep(for: .milliseconds(10)) }

        for read in [dropped, pasted] + picked {
            XCTAssertEqual(read.files.map(\.name), ["notes.txt", "third.txt"])
            XCTAssertTrue(read.hasUnreadable)
        }
        XCTAssertEqual(picked.count, 1)
    }

    func testTheReadablePhotosOfAPickAreKeptInTheirOrder() async throws {
        let load = { (number: Int) async throws -> Data? in
            if number == 2 { throw CocoaError(.fileReadUnknown) }
            return Data([UInt8(number)])
        }

        let sources = await SempAttachButton.sources(of: [1, 2, 3], type: { _ in .png }, load: load)

        let read = await SempFileIntake.read(sources)

        XCTAssertEqual(read.files.map(\.data), [Data([1]), Data([3])])
        XCTAssertTrue(read.hasUnreadable)
    }

    func testACancelledPickLoadsNoFurtherPhoto() async {
        var loaded = 0
        let load = { (_: Int) async throws -> Data? in
            loaded += 1
            return Data()
        }
        let task = Task { await SempAttachButton.sources(of: [1, 2], type: { _ in .png }, load: load) }
        task.cancel()

        let sources = await task.value

        XCTAssertTrue(sources.isEmpty)
        XCTAssertEqual(loaded, 0)
    }

    func testAPictureThePasteboardCannotHandOverIsUnreadable() async {
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.declareTypes([.png], owner: nil)

        let read = await SempFileIntake.read(SempFileIntake.sources(pasteboard))

        XCTAssertEqual(read, SempReadFiles(hasUnreadable: true))
    }

    func testAPastedFileArrivesInTheChatWithItsNameTypeAndBytes() async throws {
        let models = ScriptedScreenModelFactory()
        let model = ScriptedSempThreadScreenModel(state: SempThreadState(phase: .ready))
        models.sempThread = { _, _, _, _, _ in model }
        models.sempBubble = { ScriptedSempBubbleScreenModel(state: SempBubbleState()) }
        let page = try ShownPage(MacSempPages.view(for: .semp(.latest), models: models), placement: .panel)
        defer { page.close() }
        await page.until { !page.views(SempFieldTextView.self).isEmpty }
        let field = try XCTUnwrap(page.views(SempFieldTextView.self).first)
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.clearContents()
        pasteboard.writeObjects([file as NSURL])

        field.onPasteFiles?(pasteboard)
        await page.until { !self.attached(to: model).isEmpty }

        let sent = model.actions.filter { if case .attachFile = $0 { true } else { false } }
        XCTAssertEqual(sent, [.attachFile(name: "notes.txt", mimeType: "text/plain", data: Data("hello".utf8))])
        XCTAssertFalse(page.identifiers().contains(MacSempIdentifiers.unreadableFile))
    }

    func testTheBarShowsForAnUnreadableFileAndGoesWithTheNextReadableOnes() async throws {
        let (first, gone, third) = try three()
        let models = ScriptedScreenModelFactory()
        let model = ScriptedSempThreadScreenModel(state: SempThreadState(phase: .ready))
        models.sempThread = { _, _, _, _, _ in model }
        models.sempBubble = { ScriptedSempBubbleScreenModel(state: SempBubbleState()) }
        let page = try ShownPage(MacSempPages.view(for: .semp(.latest), models: models), placement: .panel)
        defer { page.close() }
        await page.until { !page.views(SempFieldTextView.self).isEmpty }
        let field = try XCTUnwrap(page.views(SempFieldTextView.self).first)
        let cases: [([URL], [String], Bool)] = [
            ([first, gone, third], ["notes.txt", "third.txt"], true), ([third], ["third.txt"], false)
        ]
        var attached: [String] = []
        for (urls, names, showsBar) in cases {
            let pasteboard = NSPasteboard.withUniqueName()
            defer { pasteboard.releaseGlobally() }
            pasteboard.clearContents()
            pasteboard.writeObjects(urls.map { $0 as NSURL })
            attached += names

            field.onPasteFiles?(pasteboard)
            await page.until { self.attached(to: model) == attached }
            await page.until { page.identifiers().contains(MacSempIdentifiers.unreadableFile) == showsBar }

            XCTAssertEqual(self.attached(to: model), attached)
            XCTAssertEqual(page.identifiers().contains(MacSempIdentifiers.unreadableFile), showsBar)
        }
    }

    fileprivate func three() throws -> (URL, URL, URL) {
        let third = folder.appending(path: "third.txt")
        try Data("third".utf8).write(to: third)
        return (file, folder.appending(path: "gone.txt"), third)
    }

    fileprivate func attached(to model: ScriptedSempThreadScreenModel) -> [String] {
        model.actions.compactMap { if case .attachFile(let name, _, _) = $0 { name } else { nil } }
    }

    // MARK: - Picker
    func testAReadOfPickedFilesIsCancelledWithTheConversationThatAsked() async throws {
        var reads: PendingReads? = PendingReads()
        weak var held = reads
        var taken = 0
        SempAttachButton(take: { _ in taken += 1 }, reads: try XCTUnwrap(reads)).readFiles([file])

        reads = nil

        XCTAssertNil(held)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(taken, 0)
    }
}

// MARK: - The bar over a shown chat
extension SempFileIntakeTests {

    func testAReadableDropAndAReadablePickTakeTheBarAway() async throws {
        let (first, gone, third) = try three()
        let models = ScriptedScreenModelFactory()
        let model = ScriptedSempThreadScreenModel(state: SempThreadState(phase: .ready))
        models.sempThread = { _, _, _, _, _ in model }
        models.sempBubble = { ScriptedSempBubbleScreenModel(state: SempBubbleState()) }
        let page = try ShownPage(MacSempPages.view(for: .semp(.latest), models: models), placement: .panel)
        defer { page.close() }
        await page.until { !page.views(SempFieldTextView.self).isEmpty }
        let field = try XCTUnwrap(page.views(SempFieldTextView.self).first)
        let attach = try XCTUnwrap(page.views(SempAttachControl.self).first)
        let target = try XCTUnwrap(page.views(NSView.self).first {
            !($0 is NSText) && $0.registeredDraggedTypes.contains(.fileURL)
        })
        let unreadable = NSPasteboard.withUniqueName()
        defer { unreadable.releaseGlobally() }
        unreadable.clearContents()
        unreadable.writeObjects([first as NSURL, gone as NSURL])
        let readable: [(String, () -> Void)] = [
            ("drop", {
                let drag = FileDrag(third, over: target)
                _ = target.draggingEntered(drag)
                XCTAssertTrue(target.performDragOperation(drag))
            }),
            ("pick", { attach.read([.file(third)]) })
        ]
        var attached = 0
        for (name, act) in readable {
            field.onPasteFiles?(unreadable)
            await page.until { page.identifiers().contains(MacSempIdentifiers.unreadableFile) }
            XCTAssertTrue(page.identifiers().contains(MacSempIdentifiers.unreadableFile), name)
            attached += 2

            act()
            await page.until { self.attached(to: model).count == attached }
            await page.until { !page.identifiers().contains(MacSempIdentifiers.unreadableFile) }

            XCTAssertEqual(self.attached(to: model).last, "third.txt", name)
            XCTAssertFalse(page.identifiers().contains(MacSempIdentifiers.unreadableFile), name)
        }
    }
}

/// A drag of a file from elsewhere, let go over the middle of `view`.
@MainActor
private final class FileDrag: NSObject, @MainActor NSDraggingInfo {

    // MARK: - Properties
    private let view: NSView
    let draggingPasteboard = NSPasteboard.withUniqueName()

    var draggingSourceOperationMask: NSDragOperation { .copy }
    var draggingLocation: NSPoint { view.convert(NSPoint(x: view.bounds.midX, y: view.bounds.midY), to: nil) }
    var draggingDestinationWindow: NSWindow? { view.window }
    var draggedImageLocation: NSPoint { draggingLocation }
    var draggedImage: NSImage? { nil }
    var draggingSource: Any? { nil }
    var draggingSequenceNumber: Int { 1 }
    var draggingFormation = NSDraggingFormation.default
    var animatesToDestination = false
    var numberOfValidItemsForDrop = 1
    var springLoadingHighlight: NSSpringLoadingHighlight { .none }

    // MARK: - Init
    init(_ file: URL, over view: NSView) {
        self.view = view
        super.init()
        draggingPasteboard.clearContents()
        draggingPasteboard.writeObjects([file as NSURL])
    }

    // MARK: - NSDraggingInfo
    func slideDraggedImage(to screenPoint: NSPoint) {}

    func enumerateDraggingItems(
        options: NSDraggingItemEnumerationOptions,
        for view: NSView?,
        classes: [AnyClass],
        searchOptions: [NSPasteboard.ReadingOptionKey: Any],
        using block: (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void
    ) {}

    func resetSpringLoading() {}
}
