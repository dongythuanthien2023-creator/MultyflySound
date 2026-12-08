import SwiftUI
import AVFoundation

struct DoctorReport {
    var appleDouble: [URL] = []
    var dsStore: [URL] = []
    var promoJunk: [URL] = []
    var corruptAudio: [URL] = []
    var fakeWav: [URL] = []
    var sampleRates: [Double: Int] = [:]
    var totalAudio = 0
    var totalBytes: Int64 = 0
    var trailingSpaceDirs: [URL] = []

    var allJunk: [URL] { appleDouble + dsStore + promoJunk + corruptAudio }
}

struct DoctorView: View {
    @EnvironmentObject var store: LibraryStore
    @Environment(\.dismiss) var dismiss
    @State private var report: DoctorReport?
    @State private var working = false
    @State private var confirmClean = false
    @State private var log: [String] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Image(systemName: "stethoscope").font(.title).foregroundStyle(Theme.accent)
                VStack(alignment: .leading) {
                    Text("Sức khoẻ thư viện").font(.title2.bold())
                    Text(store.rootPath).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                }
                Spacer()
                Button("Đóng") { dismiss() }.keyboardShortcut(.cancelAction)
            }

            if let r = report {
                Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 10) {
                    GridRow {
                        stat("\(r.totalAudio)", "file âm thanh")
                        stat(ByteCountFormatter.string(fromByteCount: r.totalBytes, countStyle: .file), "dung lượng")
                        stat("\(r.allJunk.count)", "file rác / lỗi")
                        stat("\(r.fakeWav.count)", "WAV giả (thực ra MP3)")
                    }
                }

                GroupBox {
                    VStack(alignment: .leading, spacing: 10) {
                        issue(ok: r.appleDouble.isEmpty && r.dsStore.isEmpty,
                              title: "File rác ._* và .DS_Store",
                              detail: "\(r.appleDouble.count) file ._* + \(r.dsStore.count) .DS_Store. Do macOS tạo trên ổ exFAT; hiện lộn xộn khi mở trên Windows/phần mềm dựng.") {
                            Button("Dọn dẹp…") { confirmClean = true }
                                .disabled(r.allJunk.isEmpty)
                        }
                        Divider()
                        issue(ok: r.promoJunk.isEmpty && r.corruptAudio.isEmpty,
                              title: "File quảng cáo đính kèm & âm thanh hỏng",
                              detail: (r.promoJunk.isEmpty && r.corruptAudio.isEmpty)
                                ? "Không có."
                                : "\(r.promoJunk.count) file quảng cáo (.url / video rác) + \(r.corruptAudio.count) file âm thanh hỏng không đọc được (\((r.promoJunk + r.corruptAudio).prefix(5).map { $0.lastPathComponent }.joined(separator: ", "))). Bộ quét đã tự bỏ qua để không làm bẩn thư viện.") {
                            if !r.promoJunk.isEmpty || !r.corruptAudio.isEmpty {
                                Button("Xoá cùng file rác…") { confirmClean = true }
                            }
                        }
                        Divider()
                        issue(ok: r.fakeWav.isEmpty,
                              title: "File .wav nhưng nội dung là MP3",
                              detail: r.fakeWav.isEmpty ? "Không có." : r.fakeWav.map { $0.lastPathComponent }.joined(separator: ", ") + " – một số phần mềm sẽ không mở được.") {
                            Button("Chuyển thành WAV thật") { fixFakeWav(r.fakeWav) }
                                .disabled(r.fakeWav.isEmpty)
                        }
                        Divider()
                        issue(ok: r.sampleRates.count <= 1,
                              title: "Sample rate không đồng nhất",
                              detail: r.sampleRates.sorted { $0.key < $1.key }
                                .map { "\(String(format: "%.1f", $0.key / 1000)) kHz: \($0.value)" }
                                .joined(separator: " · ") + ". Phần mềm dựng tự chuyển đổi, chỉ cần lưu ý khi xuất.") { EmptyView() }
                        Divider()
                        issue(ok: r.trailingSpaceDirs.isEmpty,
                              title: "Tên thư mục có dấu cách thừa ở cuối",
                              detail: r.trailingSpaceDirs.isEmpty ? "Không có." : r.trailingSpaceDirs.map { "“\($0.lastPathComponent)”" }.joined(separator: ", ") + " – dễ làm lỗi script/đường dẫn.") { EmptyView() }
                    }
                    .padding(6)
                }
            } else {
                HStack { ProgressView(); Text("Đang kiểm tra…").foregroundStyle(.secondary) }
                    .frame(maxWidth: .infinity, minHeight: 200)
            }

            if !log.isEmpty {
                ScrollView {
                    VStack(alignment: .leading) {
                        ForEach(Array(log.enumerated()), id: \.offset) { _, l in
                            Text(l).font(.caption.monospaced()).foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(height: 80)
            }

            HStack {
                if working { ProgressView().controlSize(.small) }
                Spacer()
                Button("Kiểm tra lại") { runCheck() }
            }
        }
        .padding(20)
        .frame(width: 640)
        .onAppear { runCheck() }
        .confirmationDialog("Xoá \(report?.allJunk.count ?? 0) file rác / lỗi?",
                            isPresented: $confirmClean) {
            Button("Xoá", role: .destructive) { clean() }
        } message: {
            Text("Chỉ xoá các file ._*, .DS_Store, shortcut .url quảng cáo và file âm thanh 0-byte/hỏng không đọc được. Các file WAV âm thanh thật được giữ nguyên. Không thể hoàn tác.")
        }
    }

    private func stat(_ v: String, _ l: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(v).font(.system(size: 22, weight: .bold, design: .rounded)).foregroundStyle(Theme.accent)
            Text(l).font(.caption).foregroundStyle(.secondary)
        }
    }

    private func issue<A: View>(ok: Bool, title: String, detail: String, @ViewBuilder action: () -> A) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                .foregroundStyle(ok ? .green : .orange)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.callout.weight(.semibold))
                Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
            action()
        }
    }

    private func runCheck() {
        report = nil
        let root = URL(fileURLWithPath: store.rootPath)
        Task.detached(priority: .userInitiated) {
            let r = DoctorView.check(root: root)
            await MainActor.run { report = r }
        }
    }

    nonisolated static func check(root: URL) -> DoctorReport {
        var r = DoctorReport()
        let fm = FileManager.default
        guard let en = fm.enumerator(at: root, includingPropertiesForKeys: [.isDirectoryKey, .fileSizeKey], options: []) else { return r }
        for case let u as URL in en {
            let name = u.lastPathComponent
            let vals = try? u.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
            if vals?.isDirectory == true {
                if name.hasSuffix(" ") { r.trailingSpaceDirs.append(u) }
                continue
            }
            if name.hasPrefix("._") { r.appleDouble.append(u); continue }
            if name == ".DS_Store" { r.dsStore.append(u); continue }
            let ext = u.pathExtension.lowercased()
            if ext == "url" || (ext == "mov" && name.range(of: #"^\s*[\p{Han}]"#, options: .regularExpression) != nil) {
                r.promoJunk.append(u)
                continue
            }
            guard LibraryScanner.audioExts.contains(ext) else { continue }
            if let f = try? AVAudioFile(forReading: u) {
                r.totalAudio += 1
                r.totalBytes += Int64(vals?.fileSize ?? 0)
                r.sampleRates[f.fileFormat.sampleRate, default: 0] += 1
            } else {
                r.corruptAudio.append(u)
                continue
            }
            if ext == "wav", let h = try? FileHandle(forReadingFrom: u) {
                let d = h.readData(ofLength: 4)
                try? h.close()
                let magic = String(data: d, encoding: .ascii) ?? ""
                if magic != "RIFF" && magic != "RF64" && magic != "BW64" { r.fakeWav.append(u) }
            }
        }
        return r
    }

    private func clean() {
        guard let r = report else { return }
        working = true
        let files = r.allJunk
        Task.detached {
            var n = 0
            for f in files { if (try? FileManager.default.removeItem(at: f)) != nil { n += 1 } }
            let removed = n
            await MainActor.run {
                working = false
                log.append("Đã xoá \(removed)/\(files.count) file rác.")
                runCheck()
            }
        }
    }

    private func fixFakeWav(_ urls: [URL]) {
        working = true
        Task.detached {
            var msgs: [String] = []
            for u in urls {
                let tmp = u.deletingLastPathComponent().appendingPathComponent(".tmp-" + u.lastPathComponent)
                let backup = u.deletingLastPathComponent()
                    .appendingPathComponent(".backup-" + u.deletingPathExtension().lastPathComponent + ".mp3")
                do {
                    try AudioManager.convertToWav(src: u, dst: tmp)
                    try FileManager.default.moveItem(at: u, to: backup)
                    try FileManager.default.moveItem(at: tmp, to: u)
                    msgs.append("✓ \(u.lastPathComponent) → WAV thật (bản gốc lưu thành \(backup.lastPathComponent))")
                } catch {
                    try? FileManager.default.removeItem(at: tmp)
                    msgs.append("✗ \(u.lastPathComponent): \(error.localizedDescription)")
                }
            }
            let done = msgs
            await MainActor.run {
                working = false
                log.append(contentsOf: done)
                runCheck()
                store.rescan()
            }
        }
    }
}

struct SettingsView: View {
    @EnvironmentObject var store: LibraryStore
    @State private var keyInput = ""
    @State private var deepSeekKeyInput = ""
    @State private var openAIKeyInput = ""

    var body: some View {
        TabView {
            ScrollView {
                AISettingsForm(
                    keyInput: $keyInput,
                    deepSeekKeyInput: $deepSeekKeyInput,
                    openAIKeyInput: $openAIKeyInput
                )
                .padding(18)
            }
            .tabItem { Label("AI Soạn nhạc", systemImage: "sparkles") }

            Form {
                Section("Thư viện") {
                    LabeledContent("Thư mục") {
                        HStack {
                            Text(store.rootPath).lineLimit(1).truncationMode(.middle).foregroundStyle(.secondary)
                            Button("Chọn…") { store.chooseLibraryFolder() }
                        }
                    }
                    LabeledContent("Số âm thanh") { Text("\(store.items.count)") }
                    Button("Quét lại thư viện") { store.rescan() }
                }
                Section("Nghe thử") {
                    Toggle("Tự phát khi chọn âm thanh", isOn: $store.autoPlayOnSelect)
                    Toggle("Lặp khi nghe thử", isOn: Binding(get: { store.audio.loopPreview }, set: { store.audio.loopPreview = $0 }))
                }
                Section("Tông") {
                    Toggle("Khớp tông tương đối (Major ⇄ Minor)", isOn: $store.relativeMatch)
                    Toggle("Tự áp dụng tông dò được từ bài tham chiếu", isOn: $store.autoApplyDetectedKey)
                }
                Section("Bộ nhớ đệm") {
                    Button("Xoá cache dạng sóng") {
                        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
                        try? FileManager.default.removeItem(at: base.appendingPathComponent("ScoreStudio/waveforms"))
                        try? FileManager.default.createDirectory(at: base.appendingPathComponent("ScoreStudio/waveforms"), withIntermediateDirectories: true)
                    }
                }
            }
            .formStyle(.grouped)
            .tabItem { Label("Thư viện & Chung", systemImage: "slider.horizontal.3") }

            UpdateSettingsTab()
                .tabItem { Label("Cập nhật & Đám mây", systemImage: "arrow.triangle.2.circlepath.circle") }
        }
        .frame(width: 660, height: 740)
    }
}
