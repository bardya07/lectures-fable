import Foundation

@main
struct StoreMigrationTests {
    static func main() throws {
        let fm = FileManager.default
        let base = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let legacy = base.appendingPathComponent("Lectures Fable", isDirectory: true)
        let legacyBackups = legacy.appendingPathComponent("Backups", isDirectory: true)
        let legacyFile = legacy.appendingPathComponent("data.json")
        let backup = legacyBackups.appendingPathComponent("data-2026-11-01.json")
        let original = #"{"classes":[],"items":[],"settings":{"theme":"dark"}}"#
        let backupData = Data(#"{"classes":[],"items":[]}"#.utf8)
        try fm.createDirectory(at: legacyBackups, withIntermediateDirectories: true)
        try Data(original.utf8).write(to: legacyFile)
        try backupData.write(to: backup)

        let store = Store(applicationSupportDirectory: base)
        let grod = base.appendingPathComponent("Grod", isDirectory: true)
        precondition(store.directory == grod, "Store should use the Grod directory")
        precondition(store.notice == nil, "Migration should succeed")
        try expectContents(Data(original.utf8), at: store.file)
        try expectContents(backupData, at: store.backups.appendingPathComponent(backup.lastPathComponent))
        precondition(store.savedTheme() == "dark", "Launch should read the migrated theme")

        let updated = #"{"classes":[],"items":[],"settings":{"theme":"light"}}"#
        try store.save(updated)
        let laterBackup = "data-2026-11-02.json"
        try backupData.write(to: legacyBackups.appendingPathComponent(laterBackup))

        let reopened = Store(applicationSupportDirectory: base)
        try expectContents(Data(updated.utf8), at: reopened.file)
        precondition(!fm.fileExists(atPath: reopened.backups.appendingPathComponent(laterBackup).path),
                     "Migration should skip the legacy backups when Grod has a data file")
        try expectContents(Data(original.utf8), at: legacyFile)
        try expectContents(backupData, at: backup)
        let corrupt = Data("corrupt Grod data".utf8)
        try corrupt.write(to: reopened.file)
        precondition(reopened.load() == nil && reopened.notice != nil)
        let afterQuarantine = Store(applicationSupportDirectory: base)
        precondition(afterQuarantine.load() == nil && afterQuarantine.notice?.contains("data.unreadable-") == true,
                     "Reopening after quarantine must not silently restore stale legacy data")
        precondition(!fm.fileExists(atPath: afterQuarantine.file.path))
        try expectContents(Data(original.utf8), at: legacyFile)
        try testWriters(in: base.appendingPathComponent("writers"), original: original, updated: updated)
        try testBackups(in: base.appendingPathComponent("snapshots"), original: original)
        try testReset(in: base.appendingPathComponent("reset"))
        let encoded = Store(applicationSupportDirectory: base.appendingPathComponent("encoded"))
        try fm.createDirectory(at: encoded.directory, withIntermediateDirectories: true)
        for (prefix, encoding): ([UInt8], String.Encoding) in [([0xef, 0xbb, 0xbf], .utf8), ([0xff, 0xfe], .utf16LittleEndian)] {
            let data = Data(prefix) + original.data(using: encoding)!
            try data.write(to: encoded.file)
            precondition(encoded.load() == original)
            let imported = try Store.readBackup(at: encoded.file)
            precondition(imported == original)
        }
        let large = "{\"app\":\"lectures-fable\",\"classes\":[],\"items\":[],\"padding\":\"" + String(repeating: "a", count: 20_000_000) + "\"}"
        try encoded.save(large)
        let imported = try Store.readBackup(at: encoded.file)
        precondition(imported == large, "Exported backups must remain readable at their original size")
        try Data([0xff]).write(to: encoded.file)
        do { _ = try Store.readBackup(at: encoded.file); preconditionFailure("Silently replaced malformed text") }
        catch CocoaError.fileReadInapplicableStringEncoding { }

        let backupsOnly = base.appendingPathComponent("backups-only")
        let old = backupsOnly.appendingPathComponent("Lectures Fable/Backups")
        try fm.createDirectory(at: old, withIntermediateDirectories: true)
        try backupData.write(to: old.appendingPathComponent("old.json"))
        let migrated = Store(applicationSupportDirectory: backupsOnly)
        try expectContents(backupData, at: migrated.backups.appendingPathComponent("old.json"))
        precondition(migrated.load() == nil)
        print("Store migration, competing writers, quarantine, reset and backup retention tests passed.")
    }

    private static func testWriters(in base: URL, original: String, updated: String) throws {
        let stores = [Store(applicationSupportDirectory: base), Store(applicationSupportDirectory: base)]
        precondition(stores.allSatisfy { $0.load() == nil })
        let lock = NSLock()
        var successes = 0
        DispatchQueue.concurrentPerform(iterations: 2) { i in
            do {
                try stores[i].save(i == 0 ? original : updated)
                lock.lock()
                successes += 1
                lock.unlock()
            } catch Store.Failure.changed { }
            catch { preconditionFailure("Unexpected save error: \(error)") }
        }
        precondition(successes == 1, "Only the first writer may replace the observed file")
        let reader = Store(applicationSupportDirectory: base)
        precondition(reader.load() != nil)
        try FileManager.default.removeItem(at: reader.file)
        do { try reader.save(updated); preconditionFailure("Replaced an externally removed file") }
        catch Store.Failure.changed { }
    }

    private static func testBackups(in base: URL, original: String) throws {
        let store = Store(applicationSupportDirectory: base)
        let fm = FileManager.default
        try fm.createDirectory(at: store.backups, withIntermediateDirectories: true)
        let personal = store.backups.appendingPathComponent("before-import-000-personal.json")
        try Data(original.utf8).write(to: personal)
        let folder = store.backups.appendingPathComponent("before-import-2000-01-01-000000.json")
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        var revisions = [String]()
        for i in 0..<7 {
            let text = "{\"classes\":[],\"items\":[],\"revision\":\(i)}"
            try store.save(text)
            try store.backUpBeforeImport()
            revisions.append(text)
        }
        let copies = try fm.contentsOfDirectory(at: store.backups, includingPropertiesForKeys: nil)
            .filter { $0.lastPathComponent != personal.lastPathComponent && $0.lastPathComponent != folder.lastPathComponent }
        let contents = try copies.map { try String(contentsOf: $0, encoding: .utf8) }
        precondition(Set(contents) == Set(revisions.suffix(5)))
        try expectContents(Data(original.utf8), at: personal)
        precondition(fm.fileExists(atPath: folder.path))
        for i in 1...5 {
            let future = store.backups.appendingPathComponent("before-import-9999-01-0\(i)-000000.json")
            try Data().write(to: future)
        }
        try store.save(original)
        try store.backUpBeforeImport()
        let retained = try fm.contentsOfDirectory(at: store.backups, includingPropertiesForKeys: [.isRegularFileKey])
            .filter { $0.lastPathComponent != personal.lastPathComponent && $0.lastPathComponent != folder.lastPathComponent }
        let retainedData = try retained.map { try Data(contentsOf: $0) }
        precondition(retained.count == 5 && retainedData.contains(Data(original.utf8)),
                     "Retention must keep the new backup even if older backups have future timestamps")
        for _ in 0..<2 {
            try Data("broken".utf8).write(to: store.file)
            precondition(store.load() == nil && store.notice != nil)
        }
        let aside = try fm.contentsOfDirectory(atPath: store.directory.path).filter { $0.hasPrefix("data.unreadable-") }
        precondition(aside.count == 2 && !fm.fileExists(atPath: store.file.path))
        try store.save(original)
        precondition(store.load() == original && store.notice == nil, "Loading recovered data clears a stale quarantine notice")
    }

    private static func expectContents(_ expected: Data, at url: URL) throws {
        let contents = try Data(contentsOf: url)
        precondition(contents == expected, "Unexpected contents at \(url.path)")
    }

    private static func testReset(in base: URL) throws {
        let fm = FileManager.default
        let legacy = base.appendingPathComponent("Lectures Fable", isDirectory: true)
        let original = #"{"classes":[{"id":"a","name":"Course","archivedAt":"2026-11-18"}],"items":[]}"#
        let empty = #"{"classes":[],"items":[],"calendars":[],"calendarUnmatched":[],"calendarSkipped":[],"calendarTombstones":[],"settings":{"view":"compact","theme":"dark"}}"#
        try fm.createDirectory(at: legacy, withIntermediateDirectories: true)
        try Data(original.utf8).write(to: legacy.appendingPathComponent("data.json"))
        let store = Store(applicationSupportDirectory: base)
        precondition(store.load() == original)
        var imports = [String]()
        var resets = [String]()
        for i in 0..<7 {
            let imported = #"{"classes":[],"items":[],"importFixture":"# + String(i) + "}"
            let current = #"{"classes":[{"id":"a","name":"Course"}],"items":[],"resetFixture":"# + String(i) + "}"
            try store.save(imported)
            try store.backUpBeforeImport()
            try store.save(current)
            try store.reset(empty, current: original)
            try expectContents(Data(empty.utf8), at: store.file)
            imports.append(imported)
            resets.append(current)
        }
        func copies(_ prefix: String) throws -> [String] {
            let files = try fm.contentsOfDirectory(at: store.backups, includingPropertiesForKeys: nil)
            return try files.filter { $0.lastPathComponent.hasPrefix(prefix) }.map { try Store.readBackup(at: $0) }
        }
        let importCopies = try copies("before-import-")
        let resetCopies = try copies("before-reset-")
        precondition(importCopies.count == 5 && Set(importCopies) == Set(imports.suffix(5)))
        precondition(resetCopies.count == 5 && Set(resetCopies) == Set(resets.suffix(5)),
                     "Reset keeps the five most recent checked copies of data.json")

        // Force a fresh daily backup and retention pass.
        for file in try fm.contentsOfDirectory(at: store.backups, includingPropertiesForKeys: nil)
            where file.lastPathComponent.hasPrefix("data-") { try fm.removeItem(at: file) }
        for i in 1...16 {
            let daily = String(format: "data-2000-01-%02d.json", i)
            try Data(original.utf8).write(to: store.backups.appendingPathComponent(daily))
        }
        let reopened = Store(applicationSupportDirectory: base)
        precondition(reopened.load() == empty, "Reset must leave a data file so legacy migration cannot run again")
        let dailyCopies = try copies("data-")
        let importsAfterDaily = try copies("before-import-")
        let resetsAfterDaily = try copies("before-reset-")
        precondition(dailyCopies.count == 14 && Set(importsAfterDaily) == Set(importCopies) && Set(resetsAfterDaily) == Set(resetCopies))

        try store.save(original)
        do { try reopened.reset(empty, current: empty); preconditionFailure("Reset an externally changed file") }
        catch Store.Failure.changed { }
        try expectContents(Data(original.utf8), at: store.file)

        let failing = Store(applicationSupportDirectory: base.appendingPathComponent("unwritable-backups"))
        try failing.save(original)
        try Data("file in place of Backups directory".utf8).write(to: failing.backups)
        do { try failing.reset(empty, current: original); preconditionFailure("Reset succeeded without a backup") }
        catch { }
        try expectContents(Data(original.utf8), at: failing.file)

        let fresh = Store(applicationSupportDirectory: base.appendingPathComponent("fresh"))
        precondition(fresh.load() == nil)
        try fresh.reset(empty, current: empty)
        try expectContents(Data(empty.utf8), at: fresh.file)
        let freshCopies = try fm.contentsOfDirectory(at: fresh.backups, includingPropertiesForKeys: nil)
        precondition(freshCopies.count == 1 && freshCopies[0].lastPathComponent.hasPrefix("before-reset-"))
        try expectContents(Data(empty.utf8), at: freshCopies[0])
    }
}
