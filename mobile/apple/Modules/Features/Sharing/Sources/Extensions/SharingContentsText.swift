import CoreKit
import Foundation

/// The texts of "Before you share the project", built from what the sharing would do, so that they are read without a
/// view. A piece whose count is 0 or whose flag is off is left out, and a section without a piece is not there.
struct SharingContentsText {

    enum Kind: String {
        case shared, copied, kept, unshared, limits
    }

    struct Section: Equatable, Identifiable {
        let kind: Kind
        let header: String?
        let text: String
        /// The sentences under the section, each on its own line.
        var footer: [String] = []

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
    func sections(_ contents: ProjectSharingContents) -> [Section] {
        [
            shared(contents.shared),
            copied(contents.copied),
            kept(contents.staysYours),
            unshared(contents.notShared),
            Section(
                kind: .limits,
                header: String(localized: "sharing.contents.limits", bundle: bundle),
                text: String(localized: "sharing.limits", bundle: bundle)
            )
        ].compactMap { $0 }
    }
}

// MARK: - Private
private extension SharingContentsText {

    func shared(_ parts: ProjectSharedParts) -> Section {
        var pieces: [String] = []
        pieces.append(contentsOf: counted("sharing.count.subprojects \(parts.subprojects)", parts.subprojects))
        pieces.append(contentsOf: counted("sharing.count.tasks \(parts.tasks)", parts.tasks))
        pieces.append(contentsOf: counted("sharing.count.pages \(parts.pages)", parts.pages))
        pieces.append(contentsOf: files(parts))
        pieces.append(contentsOf: counted("sharing.count.events \(parts.events)", parts.events))
        pieces.append(contentsOf: counted("sharing.count.recordings \(parts.recordings)", parts.recordings))
        pieces.append(contentsOf: counted("sharing.count.transcripts \(parts.transcripts)", parts.transcripts))
        pieces.append(contentsOf: counted("sharing.count.databases \(parts.databases)", parts.databases))
        pieces.append(contentsOf: counted("sharing.count.automations \(parts.heartbeats)", parts.heartbeats))
        pieces.append(contentsOf: counted("sharing.count.mails \(parts.mailThreads)", parts.mailThreads))
        if parts.hasAgentInstructions {
            pieces.append(String(localized: "sharing.instructions", bundle: bundle))
        }

        var footer: [String] = []
        if parts.mailThreads != 0 {
            footer.append(String(localized: "sharing.contents.mail", bundle: bundle))
        }
        if parts.lockedEvents != 0 {
            footer.append(localized("sharing.contents.lockedEvents \(parts.lockedEvents)"))
        }
        footer.append(String(localized: "sharing.contents.shared.footer", bundle: bundle))

        return Section(
            kind: .shared,
            header: String(localized: "sharing.contents.shared", bundle: bundle),
            text: pieces.isEmpty ? String(localized: "sharing.contents.empty", bundle: bundle) : joined(pieces),
            footer: footer
        )
    }

    func copied(_ parts: ProjectCopiedParts) -> Section? {
        var lines: [String] = []
        let count = parts.people + parts.companies
        if count != 0 {
            lines.append(localized("sharing.contents.copied \(count)"))
        }
        if parts.healthRecords != 0 {
            lines.append(localized("sharing.contents.health \(parts.healthRecords)"))
        }
        guard !lines.isEmpty else { return nil }
        return Section(kind: .copied, header: nil, text: lines.joined(separator: "\n"))
    }

    func kept(_ parts: ProjectKeptParts) -> Section? {
        var pieces: [String] = []
        let links = linkNames(parts.links)
        if !links.isEmpty {
            pieces.append(localized("sharing.kept.links \(links.joined(separator: ", "))"))
        }
        pieces.append(contentsOf: counted("sharing.kept.trashed \(parts.trashedItems)", parts.trashedItems))
        if parts.hasOlderPageVersions {
            pieces.append(String(localized: "sharing.kept.versions", bundle: bundle))
        }
        pieces.append(contentsOf: counted("sharing.kept.runs \(parts.agentRuns)", parts.agentRuns))
        pieces.append(contentsOf: counted("sharing.kept.tools \(parts.mcpTools)", parts.mcpTools))
        guard !pieces.isEmpty else { return nil }
        return Section(
            kind: .kept,
            header: String(localized: "sharing.contents.kept", bundle: bundle),
            text: joined(pieces)
        )
    }

    func unshared(_ parts: ProjectUnsharedParts) -> Section? {
        guard !parts.sharedSubprojects.isEmpty else { return nil }
        let names = joined(parts.sharedSubprojects.map(\.name))
        return Section(
            kind: .unshared,
            header: String(localized: "sharing.contents.unshared", bundle: bundle),
            text: localized("sharing.unshared.subprojects \(names)")
        )
    }

    /// "Diary (2)": the databases the app knows by name, the ones the person made by their own name, and every other
    /// system database added up as one, so that a new database of the server shows no raw key.
    func linkNames(_ links: [ProjectKeptLinks]) -> [String] {
        var totals: [(name: String, number: Int)] = []
        for link in links where link.count >= 1 {
            let name = databaseName(link)
            if let index = totals.firstIndex(where: { $0.name == name }) {
                totals[index].number += link.count
            } else {
                totals.append((name, link.count))
            }
        }
        return totals.map { "\($0.name) (\($0.number.formatted(.number.locale(locale))))" }
    }

    func databaseName(_ link: ProjectKeptLinks) -> String {
        if let name = link.databaseName { return name }
        return switch link.databaseKey {
        case "journal": String(localized: "sharing.database.journal", bundle: bundle)
        case "healthRecords": String(localized: "sharing.database.healthRecords", bundle: bundle)
        case "books": String(localized: "sharing.database.books", bundle: bundle)
        case "movies": String(localized: "sharing.database.movies", bundle: bundle)
        case "recipes": String(localized: "sharing.database.recipes", bundle: bundle)
        default: String(localized: "sharing.database.other", bundle: bundle)
        }
    }

    func files(_ parts: ProjectSharedParts) -> [String] {
        let count = counted("sharing.count.files \(parts.files)", parts.files)
        guard let files = count.first, parts.fileBytes > 0 else { return count }
        let size = parts.fileBytes.formatted(.byteCount(style: .file).locale(locale))
        return [localized("sharing.size \(files) \(size)")]
    }

    func counted(_ key: String.LocalizationValue, _ number: Int) -> [String] {
        number == 0 ? [] : [localized(key)]
    }

    func localized(_ key: String.LocalizationValue) -> String {
        String(localized: key, bundle: bundle, locale: locale)
    }

    func joined(_ pieces: [String]) -> String {
        pieces.formatted(.list(type: .and).locale(locale))
    }
}
