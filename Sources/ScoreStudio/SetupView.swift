import SwiftUI
import AppKit

/// First-run screen: get the packs (open download page), extract downloaded archives, or point at an existing folder.
struct SetupView: View {
    @EnvironmentObject var store: LibraryStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack(spacing: 14) {
                    Image(systemName: "externaldrive.badge.plus").font(.system(size: 40)).foregroundStyle(Theme.accent)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Cài đặt lần đầu").font(.title.bold())
                        Text(store.libraryExists
                             ? "Thư viện đã sẵn sàng."
                             : "Chưa thấy thư viện tại:\n\(store.rootPath)")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                }

                stepCard("1", "Tải pack", "Tải các pack Multiply Sound (file .zip) từ trang chính thức về máy.") {
                    Button { NSWorkspace.shared.open(URL(string: "https://multiplysound.com/")!) } label: {
                        Label("Mở multiplysound.com", systemImage: "safari")
                    }
                }

                stepCard("2", "Giải nén", "Chọn các file nén đã tải (.zip, .rar, .7z) và thư mục đích – app tự giải nén rồi nạp vào thư viện.") {
                    HStack {
                        Button { store.chooseArchivesAndExtract() } label: {
                            Label("Chọn file nén & giải nén…", systemImage: "archivebox")
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(store.isExtracting)
                        if store.isExtracting { ProgressView().controlSize(.small) }
                    }
                    if !store.setupLog.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(Array(store.setupLog.suffix(8).enumerated()), id: \.offset) { _, l in
                                Text(l).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                    }
                }

                stepCard("3", "Chọn thư mục", "Đã có sẵn thư mục chứa các pack (ví dụ ổ Lexar)? Chọn thẳng thư mục đó.") {
                    HStack {
                        Button { store.chooseLibraryFolder() } label: {
                            Label("Chọn thư mục thư viện…", systemImage: "folder")
                        }
                        Button("Quét lại") { store.rescan() }
                    }
                }

                stepCard("4", "Kho SFX riêng (tuỳ chọn)", "Thêm thư mục SFX của bạn – app tự phân loại Booms, Risers, Whooshes… và dùng chung với AI Soạn nhạc.") {
                    Button { store.addPersonalFolder() } label: {
                        Label("Thêm thư mục SFX…", systemImage: "plus.circle")
                    }
                }

                Text("Mọi thứ chạy trên máy bạn; chỉ phần AI Soạn nhạc (nếu bật) mới gửi lời mô tả + tên âm thanh lên dịch vụ AI.")
                    .font(.caption).foregroundStyle(.tertiary)
            }
            .padding(30)
            .frame(maxWidth: 720, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
    }

    private func stepCard<C: View>(_ n: String, _ title: String, _ detail: String, @ViewBuilder content: () -> C) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Text(n).font(.headline).frame(width: 28, height: 28)
                .background(Circle().fill(Theme.accent.opacity(0.25)))
            VStack(alignment: .leading, spacing: 8) {
                Text(title).font(.headline)
                Text(detail).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                content()
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .panel()
    }
}
