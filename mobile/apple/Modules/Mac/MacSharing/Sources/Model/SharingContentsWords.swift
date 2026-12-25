import CoreKit
import Foundation

/// What goes along with a shared project, in words, so that it is read without a view. A count of 0 is not told and a
/// group without a line is not there.
struct SharingContentsWords {

    struct Group: Equatable, Identifiable {

        enum Kind: String {
            case shared, copied, kept, notShared
        }

        let kind: Kind
        let heading: String?
        let lines: [String]

        var id: Kind { kind }
    }

    // MARK: - Dependencies
    private let bundle: Bundle
    private let locale: Locale

    // MARK: - Init
    init(bundle: Bundle = .module, locale: Locale = .current) {
        self.bundle = bundle
        self.locale = locale
    }

    // MARK: - Methods
    func groups(_ contents: ProjectSharingContents) -> [Group] {
        [
            shared(contents.shared),
            copied(contents.copied),
            kept(contents.staysYours),
            notShared(contents.notShared)
        ].compactMap { $0 }
    }
}

// MARK: - Private
private extension SharingContentsWords {

    func shared(_ parts: ProjectSharedParts) -> Group {
        let sentence = [
            counted("sharing.contents.subprojects \(parts.subprojects)", parts.subprojects),
            counted("sharing.contents.tasks \(parts.tasks)", parts.tasks),
            counted("sharing.contents.pages \(parts.pages)", parts.pages),
            files(parts),
            counted("sharing.contents.events \(parts.events)", parts.events),
            counted("sharing.contents.recordings \(parts.recordings)", parts.recordings),
            counted("sharing.contents.transcripts \(parts.transcripts)", parts.transcripts),
            counted("sharing.contents.databases \(parts.databases)", parts.databases),
            parts.hasAgentInstructions ? text("sharing.contents.instructions") : nil,
            counted("sharing.contents.heartbeats \(parts.heartbeats)", parts.heartbeats),
            counted("sharing.contents.mails \(parts.mailThreads)", parts.mailThreads)
        ].compactMap { $0 }
        guard !sentence.isEmpty else {
            return Group(kind: .shared, heading: nil, lines: [text("sharing.contents.empty")])
        }
        var lines = [joined(sentence)]
        if parts.mailThreads != 0 { lines.append(text("sharing.contents.mail")) }
        if parts.lockedEvents != 0 {
            lines.append(localized("sharing.contents.lockedEvents \(parts.lockedEvents)"))
        }
        return Group(kind: .shared, heading: text("sharing.contents.shared"), lines: lines)
    }

    func copied(_ parts: ProjectCopiedParts) -> Group? {
        var lines: [String] = []
        let contacts = parts.people + parts.companies
        if contacts != 0 { lines.append(formatted("sharing.contents.copied", contacts)) }
        if parts.healthRecords != 0 {
            lines.append(localized("sharing.contents.health \(parts.healthRecords)"))
        }
        return lines.isEmpty ? nil : Group(kind: .copied, heading: nil, lines: lines)
    }

    func kept(_ parts: ProjectKeptParts) -> Group? {
        let sentence = [
            links(parts.links),
            parts.trashedItems == 0 ? nil : formatted("sharing.contents.trashed", parts.trashedItems),
            parts.hasOlderPageVersions ? text("sharing.contents.versions") : nil,
            parts.agentRuns == 0 ? nil : formatted("sharing.contents.runs", parts.agentRuns),
            parts.mcpTools == 0 ? nil : formatted("sharing.contents.tools", parts.mcpTools)
        ].compactMap { $0 }
        guard !sentence.isEmpty else { return nil }
        return Group(kind: .kept, heading: text("sharing.contents.kept"), lines: [joined(sentence)])
    }

    func notShared(_ parts: ProjectUnsharedParts) -> Group? {
        guard !parts.sharedSubprojects.isEmpty else { return nil }
        return Group(
            kind: .notShared,
            heading: text("sharing.contents.notShared"),
            lines: parts.sharedSubprojects.map {
                String(format: text("sharing.contents.sharedApart"), locale: locale, $0.name)
            }
        )
    }

    /// The links as one part: the names of their databases, each once, and how many there are.
    func links(_ links: [ProjectKeptLinks]) -> String? {
        var names: [String] = []
        var total = 0
        for link in links where link.count >= 1 {
            let name = databaseName(link)
            if !names.contains(name) { names.append(name) }
            total += link.count
        }
        guard total > 0 else { return nil }
        return String(format: text("sharing.contents.links"), locale: locale, joined(names), total)
    }

    func databaseName(_ link: ProjectKeptLinks) -> String {
        if let name = link.databaseName { return name }
        return switch link.databaseKey {
        case "journal": text("sharing.contents.link.journal")
        case "healthRecords": text("sharing.contents.link.health")
        default: text("sharing.contents.link.other")
        }
    }

    func files(_ parts: ProjectSharedParts) -> String? {
        guard let files = counted("sharing.contents.files \(parts.files)", parts.files) else { return nil }
        guard parts.fileBytes > 0 else { return files }
        let size = parts.fileBytes.formatted(.byteCount(style: .file).locale(locale))
        return "\(files) (\(size))"
    }

    func counted(_ key: String.LocalizationValue, _ number: Int) -> String? {
        number == 0 ? nil : localized(key)
    }

    func formatted(_ key: String.LocalizationValue, _ number: Int) -> String {
        String(format: text(key), locale: locale, number)
    }

    func text(_ key: String.LocalizationValue) -> String {
        String(localized: key, bundle: bundle)
    }

    func localized(_ key: String.LocalizationValue) -> String {
        String(localized: key, bundle: bundle, locale: locale)
    }

    func joined(_ pieces: [String]) -> String {
        pieces.formatted(.list(type: .and).locale(locale))
    }
}
