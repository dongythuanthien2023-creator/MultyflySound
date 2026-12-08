import Foundation
import AVFoundation

enum LibraryScanner {
    static let audioExts: Set<String> = ["wav", "mp3", "aif", "aiff", "m4a", "flac", "caf"]

    // "Key of C", "Key of F#_Gb", "Key Of A#_Bb"
    private static let keyDirRegex = try! NSRegularExpression(
        pattern: #"(?i)^key\s+of\s+([A-G][#b♯♭]?)(?:[_:/\-]([A-G][#b♯♭]?))?\s*$"#)

    // "Name (F#:Gb)", "Name (Am)", "Name (A#m:Bbm)", and a sloppy "Name (A#:Bb" (missing paren)
    private static let keySuffix = try! NSRegularExpression(
        pattern: #"^(.*?)\s*\(\s*([A-Ga-g][#b♯♭]?)(?:m|min)?(?:\s*[:/\-_]\s*([A-Ga-g][#b♯♭]?)(?:m|min)?)?\s*\)*\s*$"#)
    // Unparenthesised sharp/flat pair: "Name A#:Bb" or "Name A#_Bb"
    private static let keySuffixBare = try! NSRegularExpression(
        pattern: #"^(.*?)\s+([A-G][#♯])(?:m)?\s*[:/_]\s*([A-G][b♭])(?:m)?\s*$"#)
    // Unparenthesised with explicit mode: "Eternal Major C", "Fly Over Major A#_Bb"
    private static let keySuffixAfterMode = try! NSRegularExpression(
        pattern: #"^(.*?\b(?:Major|Minor))\s+([A-G][#b♯♭]?(?:[_:/\-][A-G][#b♯♭]?)?)\s*$"#)
    // Unparenthesised before explicit mode: "Wait C Minor", "Wait F#_Gb Minor"
    private static let keySuffixBeforeMode = try! NSRegularExpression(
        pattern: #"^(.*?)\s+([A-G][#b♯♭]?(?:[_:/\-][A-G][#b♯♭]?)?)\s+(Major|Minor)\s*$"#)

    // Supports "1. Pads:Drones", "14. 4 on Floor Kick", and 2-digit space-separated "01 Question", "26 Melancholy" (but NEVER "90 BPM")
    private static let numberPrefix = try! NSRegularExpression(
        pattern: #"(?i)^\s*(?:(\d+)\s*\.\s*|(0\d|[1-9]\d)\s+(?!bpm\b)(?=[A-Za-z]))"#)
    private static let bpmRegex = try! NSRegularExpression(pattern: #"(?i)(\d{2,3})\s*bpm"#)

    struct Context {
        let root: URL
        var items: [SoundItem] = []
    }

    static func packRank(_ pack: String) -> Int {
        let l = pack.lowercased()
        if l.hasSuffix("pt 1") { return 1 }
        if l.hasSuffix("pt 2") { return 2 }
        if l.contains("vol 3") || l.contains("vol. 3") { return 3 }
        if l.contains("chptrs") || l.contains("ambient") { return 4 }
        return 50
    }

    static func scan(root: URL) -> [SoundItem] {
        var ctx = Context(root: root)
        walk(dir: root, ancestors: [], ctx: &ctx)
        return ctx.items.sorted { a, b in
            if a.pack != b.pack {
                let ra = packRank(a.pack), rb = packRank(b.pack)
                if ra != rb { return ra < rb }
                return a.pack.localizedStandardCompare(b.pack) == .orderedAscending
            }
            if a.categoryOrder != b.categoryOrder { return a.categoryOrder < b.categoryOrder }
            if a.categoryID != b.categoryID { return a.categoryID < b.categoryID }
            if (a.subcategory ?? "") != (b.subcategory ?? "") {
                return (a.subcategory ?? "").localizedStandardCompare(b.subcategory ?? "") == .orderedAscending
            }
            if a.order != b.order { return a.order < b.order }
            if a.name != b.name { return a.name.localizedStandardCompare(b.name) == .orderedAscending }
            return a.tonality.rawValue < b.tonality.rawValue
        }
    }

    // MARK: Personal SFX & Music folders (auto-classified + auto key/BPM detection)

    /// Keyword → category used to auto-sort a user's own music & SFX folders (English + Vietnamese). Order matters.
    static let personalRules: [(String, [String])] = [
        ("Risers", ["riser", "rise", "uplift", "build up", "buildup", "ascend", "tension build", "suckback", "swell up", "dâng"]),
        ("Whooshes", ["whoosh", "swoosh", "swish", "sweep", "fly by", "flyby", "pass by", "wipe", "vút"]),
        ("Booms", ["boom", "sub drop", "bass drop", "braam", "bram", "explosion", "explode", "detonat", "thunder", "sấm", "cú nổ"]),
        ("Hits", ["hit", "impact", "slam", "thud", "stab", "punch", "smash", "stinger", "sting", "downer", "crash", "anvil"]),
        ("Transitions", ["transition", "reverse", "downlifter", "chuyển cảnh"]),
        ("Drums", ["drum", "perc", "taiko", "tom", "kick", "snare", "hihat", "hi hat", "clap", "shaker", "cymbal", "timpani", "breakbeat", "war beat", "trống"]),
        ("Rhythms", ["rhythm", "pulse", "arp", "ostinato", "bassline", "bass loop", "synth loop", "groove", "percussion loop", "nhịp"]),
        ("Clicks", ["click", "tick", "clock", "tap", "beep", "ui ", "heartbeat", "heart beat", "đồng hồ", "nhịp tim"]),
        ("Ambience", ["ambien", "atmos", "room tone", "roomtone", "wind", "rain", "forest", "foley", "crowd", "city", "ocean", "beach", "bird", "nature", "fire", "water", "môi trường", "mưa", "gió", "rừng", "biển"]),
        ("Drones", ["drone", "pad", "texture", "cinematic bed", "synth pad", "atmo pad", "sub bass", "nhạc nền trầm", "lớp nền"]),
        ("Music", ["loop", "melody", "riff", "piano", "guitar", "strings", "cello", "violin", "brass", "choir", "vocal", "flute", "harp", "orchestra", "music", "chord", "progression", "song", "track", "theme", "intro", "outro", "cue", "nhạc", "giai điệu", "hợp âm", "bài"]),
    ]

    private static let tonalPersonalCategories: Set<String> = ["Music", "Drones", "Rhythms"]

    // Matches explicit key tokens in filenames like "_Am_", "(C#m)", " - D Minor", "F#maj", "[Eb Major]"
    private static let explicitFilenameKeyRegex = try! NSRegularExpression(
        pattern: #"(?:^|[\s_\-\(\[\.])([A-G][#b♯♭]?)\s*(m|min|minor|maj|major)(?=$|[\s_\-\)\]\.])"#)

    static func classifyPersonal(name: String, folderHint: String = "") -> String? {
        let combined = (name + " " + folderHint)
            .lowercased()
            .replacingOccurrences(of: "_", with: " ")
            .replacingOccurrences(of: "-", with: " ")
        let n = " " + combined + " "
        if let extra = RemoteConfigStore.shared.current.extra_sfx_rules {
            for rule in extra where rule.keywords.contains(where: { n.contains($0.lowercased()) }) {
                return rule.category
            }
        }
        for (cat, words) in personalRules where words.contains(where: { n.contains($0) }) { return cat }
        return nil
    }

    static func parseExplicitSingleKey(_ text: String) -> MusicalKey? {
        let ns = text as NSString
        let range = NSRange(location: 0, length: ns.length)
        guard let m = explicitFilenameKeyRegex.firstMatch(in: text, range: range),
              m.range(at: 1).location != NSNotFound,
              m.range(at: 2).location != NSNotFound else { return nil }
        let noteStr = ns.substring(with: m.range(at: 1))
        let qualStr = ns.substring(with: m.range(at: 2)).lowercased()
        guard let root = PitchClass.parse(noteStr) else { return nil }
        let mode: KeyMode = (qualStr == "m" || qualStr.hasPrefix("min")) ? .minor : .major
        return MusicalKey(root: root, mode: mode)
    }

    private struct CachedAudioMeta: Codable {
        var root: Int?
        var minor: Bool?
        var bpm: Int?
    }

    private static var metaCacheURL: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
            .appendingPathComponent("ScoreStudio", isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base.appendingPathComponent("personal_audio_meta.json")
    }

    private static func loadMetaCache() -> [String: CachedAudioMeta] {
        guard let d = try? Data(contentsOf: metaCacheURL),
              let m = try? JSONDecoder().decode([String: CachedAudioMeta].self, from: d) else { return [:] }
        return m
    }

    private static func saveMetaCache(_ map: [String: CachedAudioMeta]) {
        guard let d = try? JSONEncoder().encode(map) else { return }
        try? d.write(to: metaCacheURL, options: [.atomic])
    }

    /// Scan one user-added folder:
    /// 1) Preserves any multi-key tonal sound sets (12-key folders / Key of C trees) inside the folder.
    /// 2) Auto-classifies all single music & SFX files, detecting musical key + BPM so AI Composer can harmonize them.
    static func scanPersonal(root: URL) -> [SoundItem] {
        let fm = FileManager.default
        let pack = root.lastPathComponent

        // 1) Check if the folder contains structured multi-key tonal sounds
        let structured = scan(root: root).filter { $0.variants.count >= 2 }
        var coveredURLs = Set<URL>()
        var items: [SoundItem] = []
        for s in structured {
            for u in s.variants.values { coveredURLs.insert(u.standardizedFileURL) }
            items.append(SoundItem(
                id: "my:" + root.path + "/" + s.id,
                name: s.name, rawName: s.rawName, pack: pack,
                categoryID: pack + "/" + s.category, category: s.category, subcategory: s.subcategory,
                order: s.order, categoryOrder: 880, tonality: s.tonality, bpm: s.bpm, isOneShot: s.isOneShot,
                variants: s.variants, singleURL: nil, duration: s.duration, sampleRate: s.sampleRate
            ))
        }

        // 2) Scan remaining individual audio files
        guard let en = fm.enumerator(at: root, includingPropertiesForKeys: [.isDirectoryKey, .fileSizeKey],
                                     options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { return items }
        let rootComps = root.standardizedFileURL.pathComponents.count
        var cache = loadMetaCache()
        var cacheDirty = false
        var analyzedBudget = 50

        for case let u as URL in en {
            let vals = try? u.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
            if vals?.isDirectory == true { continue }
            if coveredURLs.contains(u.standardizedFileURL) { continue }
            guard audioExts.contains(u.pathExtension.lowercased()), !isPromoJunk(u) else { continue }
            guard let f = try? AVAudioFile(forReading: u) else { continue }

            let stem = stripCJK(u.deletingPathExtension().lastPathComponent)
            let comps = u.standardizedFileURL.deletingLastPathComponent().pathComponents
            let folders = Array(comps.dropFirst(rootComps))
            let folderHint = folders.joined(separator: " ")
            let category = classifyPersonal(name: stem, folderHint: folderHint)
                ?? folders.first.map(cleanDisplay)
                ?? "Music"
            let dur = Double(f.length) / max(1, f.processingFormat.sampleRate)
            var bpm = parseBPM(stem) ?? parseBPM(folderHint)
            let oneShot = (dur < 6 && ["Booms", "Hits", "Clicks", "Whooshes"].contains(category))
                || (category == "Drums" && dur < 3.5)

            var detectedKey = parseExplicitSingleKey(stem) ?? parseExplicitSingleKey(folderHint)
            let mayBeTonalOrRhythmic = (tonalPersonalCategories.contains(category) || category == "Drums")
                && !oneShot && dur >= 3.5 && dur <= 300

            if mayBeTonalOrRhythmic && (detectedKey == nil || bpm == nil) {
                let cacheKey = "\(u.standardizedFileURL.path)|\(vals?.fileSize ?? 0)"
                if let hit = cache[cacheKey] {
                    if detectedKey == nil, let r = hit.root, let isMin = hit.minor, tonalPersonalCategories.contains(category) {
                        detectedKey = MusicalKey(root: r, mode: isMin ? .minor : .major)
                    }
                    if bpm == nil, let b = hit.bpm { bpm = b }
                } else if analyzedBudget > 0 {
                    analyzedBudget -= 1
                    if let res = try? KeyDetector.analyze(url: u, maxSeconds: 40) {
                        let bInt = res.bpm.map { Int($0.rounded()) }
                        let goodKey = res.confidence >= 0.28 && tonalPersonalCategories.contains(category)
                        let entry = CachedAudioMeta(
                            root: goodKey ? res.key.root : nil,
                            minor: goodKey ? (res.key.mode == .minor) : nil,
                            bpm: (bInt ?? 0) >= 55 && (bInt ?? 0) <= 190 ? bInt : nil
                        )
                        cache[cacheKey] = entry
                        cacheDirty = true
                        if detectedKey == nil, let r = entry.root, let isMin = entry.minor {
                            detectedKey = MusicalKey(root: r, mode: isMin ? .minor : .major)
                        }
                        if bpm == nil, let b = entry.bpm { bpm = b }
                    } else {
                        cache[cacheKey] = CachedAudioMeta(root: nil, minor: nil, bpm: nil)
                        cacheDirty = true
                    }
                }
            }

            let tonality: Tonality
            let variants: [Int: URL]
            let singleURL: URL?
            if let k = detectedKey, tonalPersonalCategories.contains(category) {
                tonality = k.mode == .minor ? .minor : .major
                variants = [k.root: u]
                singleURL = nil
            } else {
                tonality = .atonal
                variants = [:]
                singleURL = u
            }

            items.append(SoundItem(
                id: "my:" + root.path + "/" + relPath(u, root),
                name: cleanName(stem), rawName: stem, pack: pack,
                categoryID: pack + "/" + category, category: category, subcategory: nil,
                order: 999, categoryOrder: 900, tonality: tonality, bpm: bpm, isOneShot: oneShot,
                variants: variants, singleURL: singleURL, duration: dur, sampleRate: f.fileFormat.sampleRate
            ))
        }

        if cacheDirty { saveMetaCache(cache) }

        return items.sorted {
            if $0.category != $1.category { return $0.category.localizedStandardCompare($1.category) == .orderedAscending }
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }

    // MARK: Walk

    private static func walk(dir: URL, ancestors: [String], ctx: inout Context) {
        let fm = FileManager.default
        guard let contents = try? fm.contentsOfDirectory(
            at: dir, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles]) else { return }

        var audio: [URL] = []
        var subdirs: [URL] = []
        for u in contents {
            let isDir = (try? u.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            if isDir {
                subdirs.append(u)
            } else if audioExts.contains(u.pathExtension.lowercased()), !isPromoJunk(u) {
                audio.append(u)
            }
        }

        // Detect Key-first container ("Key of C", "Key of C#_Db", "Key Of A", ...)
        var keyDirs: [(url: URL, root: Int, token: String)] = []
        var normalSubdirs: [URL] = []
        for d in subdirs {
            if let (root, tok) = parseKeyDirName(d.lastPathComponent) {
                keyDirs.append((d, root, tok))
            } else {
                normalSubdirs.append(d)
            }
        }
        if keyDirs.count >= 2 {
            walkKeyFirstContainer(dir: dir, keyDirs: keyDirs, ancestors: ancestors, ctx: &ctx)
            subdirs = normalSubdirs
        }

        // Group files with a key suffix e.g. "Cloud Light (F#:Gb).wav", "Eternal Major C.wav", "Wait C Minor.wav"
        var keyed: [String: [Int: URL]] = [:]
        var unkeyed: [URL] = []
        for f in audio {
            let stem = stripCJK(f.deletingPathExtension().lastPathComponent)
            if let (base, root) = parseKeySuffix(stem) {
                keyed[base, default: [:]][root] = f
            } else {
                unkeyed.append(f)
            }
        }

        // A folder holding only key-variant files is one sound ("1. Cloud Light (Major)/Cloud Light (C).wav"…),
        // even if a few files were named inconsistently ("Upright Piano. High Ambient (G).wav").
        let keyedCount = keyed.values.reduce(0) { $0 + $1.count }
        let dedicated = keyedCount >= 2 && unkeyed.isEmpty && subdirs.isEmpty && !ancestors.isEmpty
        if dedicated {
            var merged: [Int: URL] = [:]
            for (_, vars) in keyed.sorted(by: { $0.value.count > $1.value.count }) {
                for (r, u) in vars where merged[r] == nil { merged[r] = u }
            }
            addItem(rawName: dir.lastPathComponent, id: relPath(dir, ctx.root), ancestors: Array(ancestors.dropLast()),
                    variants: merged, single: nil, orderOverride: nil, ctx: &ctx)
            return
        }
        for (base, vars) in keyed where vars.count < 2 {
            unkeyed.append(contentsOf: vars.values)
            keyed.removeValue(forKey: base)
        }
        for (base, vars) in keyed {
            addItem(rawName: base, id: relPath(dir, ctx.root) + "#" + base, ancestors: ancestors,
                    variants: vars, single: nil, orderOverride: nil, ctx: &ctx)
        }
        for f in unkeyed {
            addItem(rawName: f.deletingPathExtension().lastPathComponent, id: relPath(f, ctx.root),
                    ancestors: ancestors, variants: [:], single: f, orderOverride: nil, ctx: &ctx)
        }
        for d in subdirs {
            walk(dir: d, ancestors: ancestors + [d.lastPathComponent], ctx: &ctx)
        }
    }

    // MARK: Key-first container ("Key of C/<Category>/<Sound>.wav")

    private struct KeyGroupKey: Hashable {
        let relSubdir: [String]
        let nameKey: String
        let tonality: Tonality
    }

    private struct KeyBucket {
        var displayName: String
        var rawSample: String
        var minOrder: Int
        var variants: [Int: URL]
    }

    private static func walkKeyFirstContainer(
        dir: URL,
        keyDirs: [(url: URL, root: Int, token: String)],
        ancestors: [String],
        ctx: inout Context
    ) {
        let fm = FileManager.default
        var buckets: [KeyGroupKey: KeyBucket] = [:]

        for kd in keyDirs {
            let baseComponents = kd.url.standardizedFileURL.pathComponents
            let tokNoUnderscore = kd.token.replacingOccurrences(of: "_", with: "")
            let tokCandidates = Array(Set([kd.token, tokNoUnderscore])).sorted { $0.count > $1.count }
            let tokPattern = tokCandidates.map(NSRegularExpression.escapedPattern(for:)).joined(separator: "|")
            let tailRegex = try? NSRegularExpression(
                pattern: #"(?i)\s+(?:"# + tokPattern + #")(?:[- ](\d+|Hi|Lo))?\s*$"#)

            guard let en = fm.enumerator(
                at: kd.url,
                includingPropertiesForKeys: [.isDirectoryKey],
                options: [.skipsHiddenFiles]
            ) else { continue }

            for case let u as URL in en {
                let isDir = (try? u.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                if isDir { continue }
                guard audioExts.contains(u.pathExtension.lowercased()), !isPromoJunk(u) else { continue }

                let fileComps = u.standardizedFileURL.deletingLastPathComponent().pathComponents
                let relSubdir = Array(fileComps.dropFirst(baseComponents.count))

                let rawStem = stripCJK(u.deletingPathExtension().lastPathComponent)
                let fileOrder = numberPrefixValue(rawStem) ?? 999
                let withoutOrder = stripNumberPrefix(rawStem)

                let stemWithoutKey: String
                if let re = tailRegex,
                   let m = re.firstMatch(in: withoutOrder, range: NSRange(location: 0, length: (withoutOrder as NSString).length)) {
                    let ns = withoutOrder as NSString
                    let prefix = ns.substring(to: m.range.location)
                    if m.range(at: 1).location != NSNotFound {
                        let suffix = ns.substring(with: m.range(at: 1))
                        stemWithoutKey = prefix + " " + suffix
                    } else {
                        stemWithoutKey = prefix
                    }
                } else {
                    stemWithoutKey = withoutOrder
                }

                let tonality = parseTonality(stemWithoutKey, hasVariants: true)
                let disp = cleanName(stemWithoutKey)
                let gk = KeyGroupKey(relSubdir: relSubdir, nameKey: disp.lowercased(), tonality: tonality)

                if var existing = buckets[gk] {
                    existing.minOrder = min(existing.minOrder, fileOrder)
                    existing.variants[kd.root] = u
                    buckets[gk] = existing
                } else {
                    buckets[gk] = KeyBucket(
                        displayName: disp,
                        rawSample: stemWithoutKey,
                        minOrder: fileOrder,
                        variants: [kd.root: u]
                    )
                }
            }
        }

        // Merge disjoint "<Name>" and "<Name> 1" sets (e.g. "Studio Piano Lo" [11 keys] + "Studio Piano Lo C-1" [C],
        // or "Swells Studio Piano A-1" [10 keys] + "Swells Studio Piano D#_Eb" [2 keys]).
        let allKeys = Array(buckets.keys)
        for k1 in allKeys where k1.nameKey.hasSuffix(" 1") {
            let baseKey = String(k1.nameKey.dropLast(2))
            let k0 = KeyGroupKey(relSubdir: k1.relSubdir, nameKey: baseKey, tonality: k1.tonality)
            guard let b1 = buckets[k1], let b0 = buckets[k0] else { continue }
            guard Set(b1.variants.keys).isDisjoint(with: Set(b0.variants.keys)) else { continue }
            var mergedVars = b0.variants
            for (r, u) in b1.variants { mergedVars[r] = u }
            let preferOne = b1.variants.count > b0.variants.count
            let targetKey = preferOne ? k1 : k0
            let dropKey = preferOne ? k0 : k1
            buckets[targetKey] = KeyBucket(
                displayName: preferOne ? b1.displayName : b0.displayName,
                rawSample: preferOne ? b1.rawSample : b0.rawSample,
                minOrder: min(b0.minOrder, b1.minOrder),
                variants: mergedVars
            )
            buckets.removeValue(forKey: dropKey)
        }

        let containerRel = relPath(dir, ctx.root)
        for (gk, b) in buckets {
            let subJoined = gk.relSubdir.joined(separator: "/")
            let itemID = [containerRel, subJoined, "\(b.displayName)#\(gk.tonality.rawValue)"]
                .filter { !$0.isEmpty }
                .joined(separator: "/")
            addItem(
                rawName: b.rawSample,
                displayNameOverride: b.displayName,
                id: itemID,
                ancestors: ancestors + gk.relSubdir,
                variants: b.variants,
                single: nil,
                orderOverride: b.minOrder,
                tonalityOverride: gk.tonality,
                ctx: &ctx
            )
        }
    }

    // MARK: Item creation

    private static func addItem(
        rawName: String,
        displayNameOverride: String? = nil,
        id: String,
        ancestors: [String],
        variants: [Int: URL],
        single: URL?,
        orderOverride: Int?,
        tonalityOverride: Tonality? = nil,
        ctx: inout Context
    ) {
        // Pack = top-most unnumbered ancestor under root (or root's own name if scanning a single pack directly)
        let pack: String
        if let first = ancestors.first, numberPrefixValue(first) == nil {
            pack = first
        } else {
            pack = ctx.root.lastPathComponent
        }

        let numbered = ancestors.enumerated().compactMap { i, a -> (Int, Int)? in
            guard let v = numberPrefixValue(a) else { return nil }
            return (i, v)
        }

        let categoryRaw: String
        let categoryOrder: Int
        var sub: String? = nil
        if numbered.count >= 2 {
            // e.g. CHPTRS "01 Tonal Sounds" (1) -> "01 Textures & Drones" (1..5)
            let outer = numbered[0], inner = numbered[1]
            categoryRaw = ancestors[inner.0]
            categoryOrder = outer.1 * 100 + inner.1
            let rest = ancestors.dropFirst(inner.0 + 1)
            if !rest.isEmpty { sub = rest.map(cleanDisplay).joined(separator: " / ") }
        } else if let firstNum = numbered.first {
            categoryRaw = ancestors[firstNum.0]
            categoryOrder = firstNum.1 * 100
            let rest = ancestors.dropFirst(firstNum.0 + 1)
            if !rest.isEmpty { sub = rest.map(cleanDisplay).joined(separator: " / ") }
        } else {
            categoryRaw = ancestors.last ?? pack
            categoryOrder = 99900
        }

        let category = cleanDisplay(categoryRaw)
        let categoryID = pack + "/" + categoryRaw

        let context = ([rawName] + ancestors).joined(separator: " ")
        let tonality = tonalityOverride ?? parseTonality(rawName, hasVariants: !variants.isEmpty)

        // Duration from representative file
        let rep = single ?? variants[variants.keys.sorted().first ?? 0]
        var duration = 0.0
        var sr = 0.0
        if let rep, let f = try? AVAudioFile(forReading: rep) {
            sr = f.fileFormat.sampleRate
            duration = Double(f.length) / max(1, f.processingFormat.sampleRate)
        } else if single != nil {
            // Skip unreadable / corrupt single files (such as distributor junk 音效.mp3)
            return
        }

        var bpm = parseBPM(rawName) ?? parseBPM(context)
        if bpm == nil, category.lowercased() == "story loops", duration > 5 {
            bpm = inferStoryLoopBPM(duration: duration)
        }

        let subLower = (sub ?? "").lowercased()
        let nameLower = rawName.lowercased()
        let oneShot = context.lowercased().contains("one shot")
            || subLower == "booms"
            || (subLower.contains("drums & perc") && (
                nameLower.hasPrefix("hit ") || nameLower.contains(" hit ")
                || nameLower.hasPrefix("kick ") || nameLower.hasPrefix("roll ")
            ))

        let finalName = displayNameOverride ?? cleanName(rawName)
        let item = SoundItem(
            id: id,
            name: finalName,
            rawName: rawName,
            pack: pack,
            categoryID: categoryID,
            category: category,
            subcategory: sub,
            order: orderOverride ?? numberPrefixValue(rawName) ?? 999,
            categoryOrder: categoryOrder,
            tonality: tonality,
            bpm: bpm,
            isOneShot: oneShot,
            variants: variants,
            singleURL: single,
            duration: duration,
            sampleRate: sr
        )
        ctx.items.append(item)
    }

    // MARK: Parsing

    static func isPromoJunk(_ url: URL) -> Bool {
        let ext = url.pathExtension.lowercased()
        guard ext != "wav" else { return false }
        let stem = url.deletingPathExtension().lastPathComponent
        return stem.range(of: #"^\s*[\p{Han}]"#, options: .regularExpression) != nil
    }

    static func parseKeyDirName(_ name: String) -> (Int, String)? {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        let ns = trimmed as NSString
        guard let m = keyDirRegex.firstMatch(in: trimmed, range: NSRange(location: 0, length: ns.length)),
              m.range(at: 1).location != NSNotFound else { return nil }
        let k1 = ns.substring(with: m.range(at: 1))
        guard let root = PitchClass.parse(k1) else { return nil }
        let token = trimmed.replacingOccurrences(of: #"(?i)^key\s+of\s+"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        return (root, token)
    }

    static func parseKeySuffix(_ stem: String) -> (String, Int)? {
        let ns = stem as NSString
        let range = NSRange(location: 0, length: ns.length)
        if let m = keySuffix.firstMatch(in: stem, range: range) ?? keySuffixBare.firstMatch(in: stem, range: range),
           m.range(at: 2).location != NSNotFound {
            let base = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespaces)
            let key = ns.substring(with: m.range(at: 2))
            if let root = PitchClass.parse(key) { return (base, root) }
        }
        if let m = keySuffixAfterMode.firstMatch(in: stem, range: range),
           m.range(at: 2).location != NSNotFound {
            let base = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespaces)
            let key = ns.substring(with: m.range(at: 2))
            if let root = PitchClass.parse(key) { return (base, root) }
        }
        if let m = keySuffixBeforeMode.firstMatch(in: stem, range: range),
           m.range(at: 2).location != NSNotFound, m.range(at: 3).location != NSNotFound {
            let p1 = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespaces)
            let key = ns.substring(with: m.range(at: 2))
            let mode = ns.substring(with: m.range(at: 3))
            if let root = PitchClass.parse(key) { return ("\(p1) \(mode)", root) }
        }
        return nil
    }

    static func numberPrefixValue(_ s: String) -> Int? {
        let ns = s as NSString
        guard let m = numberPrefix.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return nil }
        for g in [1, 2] where m.range(at: g).location != NSNotFound {
            if let v = Int(ns.substring(with: m.range(at: g))) { return v }
        }
        return nil
    }

    static func stripNumberPrefix(_ s: String) -> String {
        let ns = s as NSString
        guard let m = numberPrefix.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return s }
        return ns.substring(from: m.range.upperBound).trimmingCharacters(in: .whitespaces)
    }

    static func stripCJK(_ s: String) -> String {
        let stripped = s.replacingOccurrences(of: #"[\p{Han}].*$"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        return stripped.isEmpty ? s : stripped
    }

    static func parseBPM(_ s: String) -> Int? {
        let ns = s as NSString
        guard let m = bpmRegex.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return Int(ns.substring(with: m.range(at: 1)))
    }

    /// Vol 3 Story Loops are 16-bar cues (42.67s = 90 BPM, 32.0s = 120 BPM, 24.0s = 120 BPM in 3/4, 21.33s = 90 BPM).
    static func inferStoryLoopBPM(duration: Double) -> Int? {
        if abs(duration - 42.667) < 0.15 || abs(duration - 21.333) < 0.15 { return 90 }
        if abs(duration - 32.0) < 0.15 || abs(duration - 24.0) < 0.15 { return 120 }
        let est16 = (64.0 * 60.0) / duration
        let folded = est16 > 150 ? est16 / 2.0 : est16
        if folded >= 60, folded <= 160, abs(folded - folded.rounded()) < 0.2 {
            return Int(folded.rounded())
        }
        return nil
    }

    static func parseTonality(_ raw: String, hasVariants: Bool) -> Tonality {
        let s = stripCJK(raw)
        let l = s.lowercased()
        if l.contains("any key") || l.contains("all keys") { return .anyKey }
        if l.range(of: #"\b(maj_min|major_minor)\b"#, options: .regularExpression) != nil {
            return .both
        }
        let hasMaj = l.range(of: #"(?:\bmajor\b|[-–]\s*maj\b)"#, options: .regularExpression) != nil
        let hasMin = l.range(of: #"(?:\bminor\b|[-–]\s*min\b)"#, options: .regularExpression) != nil
        if hasMaj && hasMin { return .both }
        if hasMaj { return .major }
        if hasMin { return .minor }
        return hasVariants ? .unspecified : .atonal
    }

    static func cleanDisplay(_ s: String) -> String {
        var r = stripCJK(s)
        r = stripNumberPrefix(r)
        r = r.replacingOccurrences(of: ":", with: "/")
        return r.trimmingCharacters(in: .whitespaces)
    }

    static func cleanName(_ raw: String) -> String {
        var s = stripCJK(raw)
        s = stripNumberPrefix(s)
        s = s.replacingOccurrences(of: #"(?i)\([^)]*(major|minor|any key|all keys|one shot|bpm)[^)]*\)"#,
                                   with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(?i)\s*[-–]\s*(maj_min|major_minor|maj|min)\b"#,
                                   with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(?i)\b(major_minor|maj_min)\b"#,
                                   with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(?i)\s+\b(major|minor)\b\s*$"#,
                                   with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: #"(?i)\d{2,3}\s*bpm\)?"#, with: "", options: .regularExpression)
        if !s.contains("(") {
            s = s.replacingOccurrences(of: ")", with: "")
        }
        s = s.replacingOccurrences(of: ":", with: "/")
        s = s.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        let t = s.trimmingCharacters(in: .whitespaces)
        return t.isEmpty ? raw : t
    }

    private static func relPath(_ u: URL, _ root: URL) -> String {
        let r = root.standardizedFileURL.path
        let p = u.standardizedFileURL.path
        if p.hasPrefix(r) { return String(p.dropFirst(r.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/")) }
        return p
    }
}
