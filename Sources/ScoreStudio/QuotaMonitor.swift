import Foundation
import SwiftUI

struct UsageEvent: Codable, Identifiable, Hashable {
    var id = UUID()
    var date: Date
    var model: String
    var kind: String      // compose | ping
    var ok: Bool
    var tokens: TokenUsage?
    var quota: QuotaInfo?
    var error: String?
}

struct PingResult: Identifiable {
    var id: String { model }
    let model: String
    let date: Date
    let ok: Bool
    let latencyMs: Int?
    let inputTokenLimit: Int?
    let outputTokenLimit: Int?
    let error: String?
    let quota: QuotaInfo?
}

struct UsageSummary {
    var minuteRequests = 0
    var minuteTokens = 0
    var dayRequests = 0
    var dayTokens = 0
    var dayErrors = 0
    var avgTokensPerCompose: Int? = nil
    var lastQuota: QuotaInfo? = nil
    var lastQuotaDate: Date? = nil

    var retryAt: Date? {
        guard let q = lastQuota, let d = lastQuotaDate else { return nil }
        if q.kind == "RPD" || q.kind == "TPD" { return QuotaMonitor.nextReset }
        if let r = q.retryAfter { return d.addingTimeInterval(r) }
        return d.addingTimeInterval(60)
    }
}

/// Tracks Gemini API usage made by this app and what we can learn about quota limits.
/// Google does not expose "remaining quota" through the API, so we combine:
///  - local counting of requests/tokens (per model, per minute and per Pacific-time day),
///  - limits learned from 429 errors (QuotaFailure.quotaValue) or entered by the user,
///  - an explicit availability check (tiny request) per model.
@MainActor
final class QuotaMonitor: ObservableObject {
    static let shared = QuotaMonitor()

    @Published private(set) var events: [UsageEvent] = []
    @Published var userLimits: [String: [String: Int]] = [:] { didSet { save() } }
    @Published private(set) var learnedLimits: [String: [String: Int]] = [:]
    @Published var pingResults: [String: PingResult] = [:]
    @Published var isPinging = false
    @Published var pingProgress: String?
    /// Models that answered 404 "no longer available" – hidden from suggestions.
    @Published private(set) var deadModels: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "deadModels") ?? [])

    private var defaults: UserDefaults {
        LibraryStore.suspendPersistence ? (UserDefaults(suiteName: "scorestudio.snapshot") ?? .standard) : .standard
    }

    private init() {
        let d = defaults
        if let data = d.data(forKey: "usageEvents"), let e = try? JSONDecoder().decode([UsageEvent].self, from: data) { events = e }
        if let data = d.data(forKey: "userLimits"), let u = try? JSONDecoder().decode([String: [String: Int]].self, from: data) { userLimits = u }
        if let data = d.data(forKey: "learnedLimits"), let l = try? JSONDecoder().decode([String: [String: Int]].self, from: data) { learnedLimits = l }
        prune()
    }

    private func save() {
        let d = defaults
        if let data = try? JSONEncoder().encode(events) { d.set(data, forKey: "usageEvents") }
        if let data = try? JSONEncoder().encode(userLimits) { d.set(data, forKey: "userLimits") }
        if let data = try? JSONEncoder().encode(learnedLimits) { d.set(data, forKey: "learnedLimits") }
    }

    private func prune() {
        let cutoff = Date().addingTimeInterval(-8 * 86400)
        events.removeAll { $0.date < cutoff }
        if events.count > 3000 { events = Array(events.suffix(3000)) }
    }

    func record(model: String, kind: String, ok: Bool, tokens: TokenUsage?, error: Error?) {
        var quota: QuotaInfo? = nil
        if case .http(404, _)? = error as? GeminiError {
            deadModels.insert(model)
            defaults.set(Array(deadModels), forKey: "deadModels")
        }
        if case .quota(let q)? = error as? GeminiError {
            quota = q
            if let lim = q.limit, q.kind != "?" { learnedLimits[model, default: [:]][q.kind] = lim }
        }
        events.append(UsageEvent(date: Date(), model: model, kind: kind, ok: ok, tokens: tokens, quota: quota,
                                 error: error.map { OpenAIError.describe($0) }))
        prune()
        save()
    }

    func clearHistory() {
        events.removeAll()
        learnedLimits.removeAll()
        pingResults.removeAll()
        save()
    }

    // MARK: Day boundaries (Gemini daily quotas reset at midnight Pacific time)

    nonisolated static var pacific: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/Los_Angeles")!
        return c
    }
    nonisolated static var dayStart: Date { pacific.startOfDay(for: Date()) }
    nonisolated static var nextReset: Date { pacific.date(byAdding: .day, value: 1, to: dayStart)! }

    // MARK: Summaries

    func summary(for model: String) -> UsageSummary {
        var s = UsageSummary()
        let now = Date()
        let dayStart = QuotaMonitor.dayStart
        var composeTokens: [Int] = []
        for e in events where e.model == model {
            if e.date >= dayStart {
                s.dayRequests += 1
                s.dayTokens += e.tokens?.total ?? 0
                if !e.ok { s.dayErrors += 1 }
                if e.kind == "compose", let t = e.tokens?.total { composeTokens.append(t) }
            }
            if now.timeIntervalSince(e.date) < 60 {
                s.minuteRequests += 1
                s.minuteTokens += e.tokens?.total ?? 0
            }
            if let q = e.quota { s.lastQuota = q; s.lastQuotaDate = e.date }
        }
        if !composeTokens.isEmpty { s.avgTokensPerCompose = composeTokens.reduce(0, +) / composeTokens.count }
        return s
    }

    func limit(_ model: String, _ kind: String) -> (value: Int, learned: Bool)? {
        if let u = userLimits[model]?[kind], u > 0 { return (u, false) }
        if let l = learnedLimits[model]?[kind] { return (l, true) }
        return nil
    }

    func setUserLimit(_ model: String, _ kind: String, _ value: Int?) {
        var m = userLimits[model] ?? [:]
        m[kind] = (value ?? 0) > 0 ? value : nil
        userLimits[model] = m.isEmpty ? nil : m
    }

    var modelsWithUsage: [String] {
        Array(Set(events.map(\.model))).sorted()
    }

    // MARK: Availability check

    func ping(models: [String], apiKey: String) async {
        guard !isPinging, !apiKey.isEmpty else { return }
        isPinging = true
        defer { isPinging = false; pingProgress = nil }
        for (i, m) in models.enumerated() {
            pingProgress = "Đang kiểm tra \(m) (\(i + 1)/\(models.count))…"
            let client = GeminiClient(apiKey: apiKey, model: m)
            let info = try? await client.modelInfo(m)
            let t0 = Date()
            do {
                let usage = try await client.ping()
                let ms = Int(Date().timeIntervalSince(t0) * 1000)
                record(model: m, kind: "ping", ok: true, tokens: usage, error: nil)
                pingResults[m] = PingResult(model: m, date: Date(), ok: true, latencyMs: ms,
                                            inputTokenLimit: info?.inputTokenLimit, outputTokenLimit: info?.outputTokenLimit,
                                            error: nil, quota: nil)
            } catch {
                record(model: m, kind: "ping", ok: false, tokens: nil, error: error)
                var q: QuotaInfo? = nil
                if case .quota(let qi)? = error as? GeminiError { q = qi }
                pingResults[m] = PingResult(model: m, date: Date(), ok: false, latencyMs: nil,
                                            inputTokenLimit: info?.inputTokenLimit, outputTokenLimit: info?.outputTokenLimit,
                                            error: GeminiError.describe(error), quota: q)
            }
        }
    }

    func pingDeepSeek(models: [String], apiKey: String, baseURL: String = "") async {
        guard !isPinging, !apiKey.isEmpty else { return }
        isPinging = true
        defer { isPinging = false; pingProgress = nil }
        for (i, m) in models.enumerated() {
            pingProgress = "Đang kiểm tra \(m) (\(i + 1)/\(models.count))…"
            let client = DeepSeekClient(apiKey: apiKey, model: m, baseURL: baseURL, thinking: false)
            let ctx = DeepSeekClient.contextLimits(for: m)
            let t0 = Date()
            do {
                let usage = try await client.ping()
                let ms = Int(Date().timeIntervalSince(t0) * 1000)
                record(model: m, kind: "ping", ok: true, tokens: usage, error: nil)
                pingResults[m] = PingResult(model: m, date: Date(), ok: true, latencyMs: ms,
                                            inputTokenLimit: ctx.input, outputTokenLimit: ctx.output,
                                            error: nil, quota: nil)
            } catch {
                record(model: m, kind: "ping", ok: false, tokens: nil, error: error)
                pingResults[m] = PingResult(model: m, date: Date(), ok: false, latencyMs: nil,
                                            inputTokenLimit: ctx.input, outputTokenLimit: ctx.output,
                                            error: DeepSeekError.describe(error), quota: nil)
            }
        }
    }

    func pingOpenAI(models: [String], apiKey: String, baseURL: String = "") async {
        guard !isPinging, !apiKey.isEmpty else { return }
        isPinging = true
        defer { isPinging = false; pingProgress = nil }
        for (i, m) in models.enumerated() {
            pingProgress = "Đang kiểm tra \(m) (\(i + 1)/\(models.count))…"
            let client = OpenAIClient(apiKey: apiKey, model: m, baseURL: baseURL)
            let ctx = OpenAIClient.contextLimits(for: m)
            let t0 = Date()
            do {
                let usage = try await client.ping()
                let ms = Int(Date().timeIntervalSince(t0) * 1000)
                record(model: m, kind: "ping", ok: true, tokens: usage, error: nil)
                pingResults[m] = PingResult(model: m, date: Date(), ok: true, latencyMs: ms,
                                            inputTokenLimit: ctx.input, outputTokenLimit: ctx.output,
                                            error: nil, quota: nil)
            } catch {
                record(model: m, kind: "ping", ok: false, tokens: nil, error: error)
                pingResults[m] = PingResult(model: m, date: Date(), ok: false, latencyMs: nil,
                                            inputTokenLimit: ctx.input, outputTokenLimit: ctx.output,
                                            error: OpenAIError.describe(error), quota: nil)
            }
        }
    }
}

// MARK: - UI

struct QuotaPanel: View {
    @EnvironmentObject var store: LibraryStore
    @ObservedObject var monitor = QuotaMonitor.shared
    @State private var now = Date()
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        let model = store.geminiModel
        let s = monitor.summary(for: model)
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Hạn mức & sử dụng").font(.headline)
                Spacer()
                Link(destination: URL(string: "https://aistudio.google.com/usage?tab=rate-limit")!) {
                    Label("Xem hạn mức chính xác trên AI Studio", systemImage: "arrow.up.right.square")
                }
                .font(.caption)
            }

            if model.isEmpty {
                Text("Lưu API key để chọn model trước.").font(.caption).foregroundStyle(.secondary)
            } else {
                // Status line
                HStack(spacing: 8) {
                    statusDot(s)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(model).font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                        Text(statusText(s)).font(.caption).foregroundStyle(statusColor(s))
                    }
                    Spacer()
                    Button {
                        Task { await monitor.ping(models: [model], apiKey: Keychain.get("gemini") ?? "") }
                    } label: { Label("Kiểm tra ngay", systemImage: "bolt.horizontal.circle") }
                    .disabled(monitor.isPinging || !store.hasGeminiKey)
                    .help("Gửi 1 yêu cầu rất nhỏ để xem model có dùng được ngay không (tốn 1 yêu cầu)")
                }

                // Meters
                Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 8) {
                    meterRow("Yêu cầu / phút", value: s.minuteRequests, kind: "RPM", model: model)
                    meterRow("Yêu cầu / ngày", value: s.dayRequests, kind: "RPD", model: model)
                    meterRow("Token / phút", value: s.minuteTokens, kind: "TPM", model: model)
                }

                HStack(spacing: 14) {
                    Label("Hôm nay: \(s.dayTokens.formatted()) token", systemImage: "number")
                    if let a = s.avgTokensPerCompose { Label("~\(a.formatted()) token / lần soạn", systemImage: "wand.and.stars") }
                    if s.dayErrors > 0 { Label("\(s.dayErrors) lỗi", systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
                }
                .font(.caption)
                .foregroundStyle(.secondary)

                Text("Hạn mức ngày reset lúc \(QuotaMonitor.nextReset.formatted(date: .omitted, time: .shortened)) (giờ VN) – còn \(countdown(QuotaMonitor.nextReset)).")
                    .font(.caption2).foregroundStyle(.tertiary)
            }

            Divider()

            // Multi-model check
            HStack {
                Text("So sánh các model phù hợp").font(.subheadline.weight(.semibold))
                Spacer()
                if let p = monitor.pingProgress {
                    ProgressView().controlSize(.small)
                    Text(p).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
                Button("Kiểm tra \(min(6, candidates.count)) model") {
                    Task { await monitor.ping(models: Array(candidates.prefix(6)), apiKey: Keychain.get("gemini") ?? "") }
                }
                .disabled(monitor.isPinging || !store.hasGeminiKey || candidates.isEmpty)
                .controlSize(.small)
            }
            if !monitor.pingResults.isEmpty {
                VStack(spacing: 4) {
                    ForEach(monitor.pingResults.values.sorted { ($0.ok ? 0 : 1, $0.latencyMs ?? 99999) < ($1.ok ? 0 : 1, $1.latencyMs ?? 99999) }) { r in
                        pingRow(r)
                    }
                }
            } else {
                Text("Gửi 1 yêu cầu nhỏ tới từng model để xem model nào đang dùng được, nhanh hay chậm, và bị giới hạn gì.")
                    .font(.caption).foregroundStyle(.secondary)
            }

            Text("Lưu ý: Google không cho xem “hạn mức còn lại” qua API. App đếm các yêu cầu do chính app gửi, và tự học con số giới hạn khi Google báo lỗi 429. Hạn mức tính theo project trên AI Studio (dùng chung giữa các key/app cùng project). Bạn có thể nhập giới hạn thật lấy từ trang AI Studio vào các ô bên phải.")
                .font(.caption2).foregroundStyle(.tertiary).fixedSize(horizontal: false, vertical: true)

            HStack {
                Spacer()
                Button("Xoá lịch sử đếm", role: .destructive) { monitor.clearHistory() }.controlSize(.small)
            }
        }
        .onReceive(tick) { now = $0 }
    }

    private var candidates: [String] {
        let all = GeminiClient.arrangerModels(store.geminiModels).filter { !monitor.deadModels.contains($0) }
        var list = all
        if let i = list.firstIndex(of: store.geminiModel) { list.remove(at: i) }
        if !store.geminiModel.isEmpty { list.insert(store.geminiModel, at: 0) }
        return list
    }

    // MARK: pieces

    private func statusDot(_ s: UsageSummary) -> some View {
        Circle().fill(statusColor(s)).frame(width: 10, height: 10)
    }

    private func blocked(_ s: UsageSummary) -> Bool {
        if let r = s.retryAt, r > now { return true }
        return false
    }

    private func statusColor(_ s: UsageSummary) -> Color {
        if blocked(s) { return .orange }
        if let p = monitor.pingResults[store.geminiModel], !p.ok, p.quota == nil { return .red }
        if let rpd = monitor.limit(store.geminiModel, "RPD"), Double(s.dayRequests) >= Double(rpd.value) * 0.9 { return .yellow }
        return .green
    }

    private func statusText(_ s: UsageSummary) -> String {
        if blocked(s), let r = s.retryAt {
            let q = s.lastQuota
            return "Đang bị giới hạn\(q.map { $0.kind != "?" ? " (\($0.kindLabel))" : "" } ?? "") – thử lại sau \(countdown(r))"
        }
        if let p = monitor.pingResults[store.geminiModel] {
            if p.ok { return "Dùng được · phản hồi \(p.latencyMs ?? 0) ms · kiểm tra lúc \(p.date.formatted(date: .omitted, time: .shortened))" }
            return p.error ?? "Lỗi"
        }
        return s.dayRequests == 0 ? "Chưa dùng hôm nay" : "Hoạt động bình thường"
    }

    @ViewBuilder
    private func meterRow(_ title: String, value: Int, kind: String, model: String) -> some View {
        let lim = monitor.limit(model, kind)
        GridRow {
            Text(title).font(.caption).frame(width: 96, alignment: .leading)
            if let l = lim {
                let frac = min(1, Double(value) / Double(max(1, l.value)))
                ProgressView(value: frac)
                    .tint(frac > 0.9 ? .red : frac > 0.7 ? .orange : Theme.accent)
                    .frame(width: 150)
                Text("\(value.formatted()) / \(l.value.formatted())\(l.learned ? " (tự học)" : "")")
                    .font(.caption.monospacedDigit())
                    .frame(width: 140, alignment: .leading)
            } else {
                ProgressView(value: 0).frame(width: 150).opacity(0.3)
                Text("\(value.formatted()) / ?").font(.caption.monospacedDigit()).frame(width: 140, alignment: .leading)
            }
            LimitField(model: model, kind: kind)
        }
    }

    private func pingRow(_ r: PingResult) -> some View {
        HStack(spacing: 8) {
            Image(systemName: r.ok ? "checkmark.circle.fill" : r.quota != nil ? "hourglass.circle.fill" : "xmark.circle.fill")
                .foregroundStyle(r.ok ? .green : r.quota != nil ? .orange : .red)
            Text(r.model).font(.system(size: 11.5, design: .monospaced)).lineLimit(1)
            Spacer()
            if let ms = r.latencyMs, ms > 8000 {
                Image(systemName: "tortoise.fill").foregroundStyle(.orange).font(.caption)
                    .help("Model rất chậm – soạn nhạc có thể mất vài phút. Nên dùng model Flash cho nhanh.")
            }
            if let ms = r.latencyMs { Text("\(ms) ms").font(.caption.monospacedDigit()).foregroundStyle(ms < 1500 ? .green : ms < 4000 ? .yellow : .orange) }
            if let ctx = r.inputTokenLimit { Text("ngữ cảnh \(ctx >= 1_000_000 ? "\(ctx / 1_000_000)M" : "\(ctx / 1000)K")").font(.caption2).foregroundStyle(.secondary) }
            if let e = r.error, !r.ok { Text(e).font(.caption2).foregroundStyle(.orange).lineLimit(1).help(e) }
            if r.ok && r.model != store.geminiModel {
                Button("Dùng") { store.geminiModel = r.model }.controlSize(.mini)
            } else if r.model == store.geminiModel {
                Text("đang dùng").font(.caption2).foregroundStyle(Theme.accent)
            }
        }
        .padding(.vertical, 2)
    }

    private func countdown(_ d: Date) -> String {
        let s = max(0, Int(d.timeIntervalSince(now)))
        if s >= 3600 { return "\(s / 3600) giờ \((s % 3600) / 60) phút" }
        if s >= 60 { return "\(s / 60) phút \(s % 60)s" }
        return "\(s)s"
    }
}

private struct LimitField: View {
    let model: String
    let kind: String
    @ObservedObject var monitor = QuotaMonitor.shared
    @State private var text = ""

    var body: some View {
        TextField("giới hạn", text: $text)
            .textFieldStyle(.roundedBorder)
            .font(.caption.monospacedDigit())
            .frame(width: 80)
            .help("Nhập giới hạn \(QuotaInfo.label(kind)) thật (xem trên AI Studio). Để trống = dùng số tự học từ lỗi 429.")
            .onAppear { text = monitor.userLimits[model]?[kind].map(String.init) ?? "" }
            .onChange(of: model) { _, m in text = monitor.userLimits[m]?[kind].map(String.init) ?? "" }
            .onSubmit { monitor.setUserLimit(model, kind, Int(text.filter(\.isNumber))) }
            .onChange(of: text) { _, t in monitor.setUserLimit(model, kind, Int(t.filter(\.isNumber))) }
    }
}

struct DeepSeekQuotaPanel: View {
    @EnvironmentObject var store: LibraryStore
    @ObservedObject var monitor = QuotaMonitor.shared

    var body: some View {
        let model = store.deepSeekModel
        let s = monitor.summary(for: model)
        let dsModels = store.deepSeekModels.isEmpty ? DeepSeekClient.defaultModels : store.deepSeekModels
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Số dư & sử dụng DeepSeek").font(.headline)
                Spacer()
                Link(destination: URL(string: "https://platform.deepseek.com/usage")!) {
                    Label("Xem chi tiết trên DeepSeek", systemImage: "arrow.up.right.square")
                }
                .font(.caption)
            }

            HStack(spacing: 10) {
                let avail = store.deepSeekBalance?.isAvailable ?? true
                Circle()
                    .fill(avail ? Color.green : Color.orange)
                    .frame(width: 10, height: 10)
                VStack(alignment: .leading, spacing: 2) {
                    if let bal = store.deepSeekBalance {
                        Text(bal.isAvailable ? "Số dư khả dụng: \(bal.formatted)" : "Hết số dư (\(bal.formatted)) – cần nạp thêm")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(bal.isAvailable ? Color.primary : Color.orange)
                    } else {
                        Text("Chưa kiểm tra số dư").font(.callout).foregroundStyle(.secondary)
                    }
                    if let p = monitor.pingResults[model] {
                        Text(p.ok ? "\(model) phản hồi \(p.latencyMs ?? 0) ms · lúc \(p.date.formatted(date: .omitted, time: .shortened))" : (p.error ?? "Lỗi"))
                            .font(.caption)
                            .foregroundStyle(p.ok ? .green : .orange)
                    }
                }
                Spacer()
                Button {
                    Task {
                        await store.verifyDeepSeek()
                        await monitor.pingDeepSeek(models: [model], apiKey: Keychain.get("deepseek") ?? "", baseURL: store.deepSeekBaseURL)
                    }
                } label: { Label("Kiểm tra ngay", systemImage: "bolt.horizontal.circle") }
                .disabled(monitor.isPinging || !store.hasDeepSeekKey)
                .controlSize(.small)
            }

            HStack(spacing: 14) {
                Label("Hôm nay: \(s.dayRequests) yêu cầu · \(s.dayTokens.formatted()) token", systemImage: "number")
                if let a = s.avgTokensPerCompose {
                    Label("~\(a.formatted()) token / lần soạn", systemImage: "wand.and.stars")
                }
                if s.dayErrors > 0 {
                    Label("\(s.dayErrors) lỗi", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)

            Divider()

            HStack {
                Text("So sánh tốc độ model DeepSeek").font(.subheadline.weight(.semibold))
                Spacer()
                if let p = monitor.pingProgress, p.contains("deepseek") {
                    ProgressView().controlSize(.small)
                    Text(p).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
                Button("Kiểm tra \(dsModels.count) model") {
                    Task { await monitor.pingDeepSeek(models: dsModels, apiKey: Keychain.get("deepseek") ?? "", baseURL: store.deepSeekBaseURL) }
                }
                .disabled(monitor.isPinging || !store.hasDeepSeekKey)
                .controlSize(.small)
            }

            let dsResults = dsModels.compactMap { monitor.pingResults[$0] }
            if !dsResults.isEmpty {
                VStack(spacing: 4) {
                    ForEach(dsResults) { r in
                        HStack(spacing: 8) {
                            Image(systemName: r.ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                                .foregroundStyle(r.ok ? .green : .red)
                            Text(r.model).font(.system(size: 11.5, design: .monospaced))
                            Spacer()
                            if let ms = r.latencyMs {
                                Text("\(ms) ms").font(.caption.monospacedDigit())
                                    .foregroundStyle(ms < 2000 ? .green : ms < 6000 ? .yellow : .orange)
                            }
                            if let ctx = r.inputTokenLimit {
                                Text("ngữ cảnh \(ctx >= 1_000_000 ? "\(ctx / 1_000_000)M" : "\(ctx / 1000)K")")
                                    .font(.caption2).foregroundStyle(.secondary)
                            }
                            if let e = r.error, !r.ok {
                                Text(e).font(.caption2).foregroundStyle(.orange).lineLimit(1)
                            }
                            if r.ok && r.model != store.deepSeekModel {
                                Button("Dùng") { store.deepSeekModel = r.model }.controlSize(.mini)
                            } else if r.model == store.deepSeekModel {
                                Text("đang dùng").font(.caption2).foregroundStyle(Theme.accent)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }
        }
    }
}

struct OpenAIQuotaPanel: View {
    @EnvironmentObject var store: LibraryStore
    @ObservedObject var monitor = QuotaMonitor.shared

    var body: some View {
        let model = store.openAIModel
        let s = monitor.summary(for: model)
        let oaModels = Array((store.openAIModels.isEmpty ? OpenAIClient.defaultModels : store.openAIModels).prefix(6))
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Sử dụng & kiểm tra tốc độ ChatGPT").font(.headline)
                Spacer()
                Link(destination: URL(string: "https://platform.openai.com/usage")!) {
                    Label("Xem chi tiết trên OpenAI", systemImage: "arrow.up.right.square")
                }
                .font(.caption)
            }

            HStack(spacing: 10) {
                Circle()
                    .fill(store.openAIQuotaOk ? Color.green : Color.orange)
                    .frame(width: 10, height: 10)
                VStack(alignment: .leading, spacing: 2) {
                    Text(store.openAIQuotaOk ? "Model đang chọn: \(model)" : "Tài khoản hết tín dụng API – cần nạp thêm trên OpenAI")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(store.openAIQuotaOk ? Color.primary : Color.orange)
                    if let p = monitor.pingResults[model] {
                        Text(p.ok ? "\(model) phản hồi \(p.latencyMs ?? 0) ms · lúc \(p.date.formatted(date: .omitted, time: .shortened))" : (p.error ?? "Lỗi"))
                            .font(.caption)
                            .foregroundStyle(p.ok ? .green : .orange)
                    }
                }
                Spacer()
                Button {
                    Task {
                        await store.verifyOpenAI()
                        await monitor.pingOpenAI(models: [model], apiKey: Keychain.get("openai") ?? "", baseURL: store.openAIBaseURL)
                    }
                } label: { Label("Kiểm tra ngay", systemImage: "bolt.horizontal.circle") }
                .disabled(monitor.isPinging || !store.hasOpenAIKey)
                .controlSize(.small)
            }

            HStack(spacing: 14) {
                Label("Hôm nay: \(s.dayRequests) yêu cầu · \(s.dayTokens.formatted()) token", systemImage: "number")
                if let a = s.avgTokensPerCompose {
                    Label("~\(a.formatted()) token / lần soạn", systemImage: "wand.and.stars")
                }
                if s.dayErrors > 0 {
                    Label("\(s.dayErrors) lỗi", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)

            Divider()

            HStack {
                Text("So sánh tốc độ model ChatGPT").font(.subheadline.weight(.semibold))
                Spacer()
                if let p = monitor.pingProgress, (p.contains("gpt") || p.contains("o4") || p.contains("o3")) {
                    ProgressView().controlSize(.small)
                    Text(p).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
                Button("Kiểm tra \(oaModels.count) model") {
                    Task { await monitor.pingOpenAI(models: oaModels, apiKey: Keychain.get("openai") ?? "", baseURL: store.openAIBaseURL) }
                }
                .disabled(monitor.isPinging || !store.hasOpenAIKey)
                .controlSize(.small)
            }

            let oaResults = oaModels.compactMap { monitor.pingResults[$0] }
            if !oaResults.isEmpty {
                VStack(spacing: 4) {
                    ForEach(oaResults) { r in
                        HStack(spacing: 8) {
                            Image(systemName: r.ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                                .foregroundStyle(r.ok ? .green : .red)
                            Text(r.model).font(.system(size: 11.5, design: .monospaced))
                            Spacer()
                            if let ms = r.latencyMs {
                                Text("\(ms) ms").font(.caption.monospacedDigit())
                                    .foregroundStyle(ms < 2000 ? .green : ms < 6000 ? .yellow : .orange)
                            }
                            if let ctx = r.inputTokenLimit {
                                Text("ngữ cảnh \(ctx >= 1_000_000 ? "\(ctx / 1_000_000)M" : "\(ctx / 1000)K")")
                                    .font(.caption2).foregroundStyle(.secondary)
                            }
                            if let e = r.error, !r.ok {
                                Text(e).font(.caption2).foregroundStyle(.orange).lineLimit(1)
                            }
                            if r.ok && r.model != store.openAIModel {
                                Button("Dùng") { store.openAIModel = r.model }.controlSize(.mini)
                            } else if r.model == store.openAIModel {
                                Text("đang dùng").font(.caption2).foregroundStyle(Theme.accent)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }
        }
    }
}
