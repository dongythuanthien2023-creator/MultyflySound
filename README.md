# FCXP x Multiplysound (macOS)

Ứng dụng macOS gốc (SwiftUI + AVAudioEngine + Accelerate + Apple Vision) dành cho quản lý, dò tông, xếp lớp (Stack), soạn nhạc AI và tự động nhận diện Video ghép SFX trên bộ thư viện âm thanh điện ảnh **Multiply Sound** & kho cá nhân:

- `FILM SCORE SOUND PACK pt 1` & `FILM SCORE SOUND PACK pt 2`
- `Multiply Sound - Film Score Collection Vol 3`
- `Multiply Sound CHPTRS Film` (`Film Score Collection - Ambient`)

![FCXP x Multiplysound](screenshots/overview.png)

## 📥 Link Tải Ứng Dụng & Bộ Thư Viện Âm Thanh

- **Tải ứng dụng `FCXP x Multiplysound.app` cho macOS 14+ (Releases):**
  https://github.com/ntvmedia35/fcxp-x-multiplysound/releases/latest
- **Tải trọn bộ Thư viện âm thanh (Dropbox):**
  https://www.dropbox.com/scl/fo/x7ndrzqnxi4uiz7d2x65d/ANbvfmSrHQKRP1kUSYkmgvk?rlkey=xsv5a65b0ffw4zum3pgpl8to2&st=tgqk1ucd&dl=0
  *(Sau khi tải về, mở app → chọn **Giải nén** hoặc trỏ tới thư mục vừa giải nén là dùng ngay).*

---

## Tính năng mới (phiên bản này)

- **Tự cập nhật ngay trong App (OTA Auto-Update) & Cấu hình nóng từ xa (Remote Config)**:
  - **Không cần tải lại app thủ công**: Menu *FCXP x Multiplysound → Kiểm tra cập nhật…* (hoặc mục *Kiểm tra cập nhật…* ở thanh bên / tab *Cập nhật & Đám mây* trong Cài đặt `⌘,`). Khi có bản mới trên **GitHub Releases** (`ntvmedia35/fcxp-x-multiplysound`), thanh công cụ hiện nút **`Cập nhật vX.Y.Z`** — bấm 1 chạm là app tự tải gói ~3 MB, kiểm tra bảo mật `SHA-256`, tự ghi đè `FCXP x Multiplysound.app` và tự khởi động lại, **giữ nguyên 100% API key, thư viện và dự án**. Hỗ trợ cả cập nhật ngoại tuyến từ file `.zip`.
  - **Cập nhật nóng không cần khởi động lại (`remote_config.json`)**: Tự động đồng bộ thêm model AI mới (ChatGPT / DeepSeek / Gemini), thêm preset gợi ý soạn nhạc mới, tinh chỉnh prompt và từ khoá phân loại SFX ngay khi mở app.
  - **Phát hành bản mới bằng 1 lệnh**: Chạy `./scripts/publish_release.sh 1.3.0 "Nội dung bản mới" ntvmedia35/fcxp-x-multiplysound --upload` để tự động tăng số phiên bản, biên dịch, tạo gói `.zip` + `SHA-256` + `version.json` và đẩy lên GitHub Releases.
- **Video AI SFX & Stack trực quan ngay dưới Video (`Video AI SFX`)**:
  - Kéo thả video (`.mp4`, `.mov`, `.m4v`) vào cửa sổ hoặc vào mục **Video AI SFX** ở thanh bên (phím tắt `⌃⌘O`).
  - **Tự động nhận dạng video**: dùng `AVFoundation` + `Apple Vision` + Audio DSP để quét điểm chuyển cảnh (`cut`), cao trào chuyển động (`motionPeak`), chớp sáng (`flash`), nhận diện bối cảnh hình ảnh & chữ/logo xuất hiện trên màn hình (`titleCard`), trích xuất dải khung hình (`filmstrip`) và sóng âm gốc.
  - **AI Phân tích & Ghép SFX khớp khung hình**: hỗ trợ **ChatGPT Vision (OpenAI)**, **Gemini Vision** (xem trực tiếp ảnh khung hình + mốc sự kiện), **DeepSeek 4.1 Flash / V4 / V3** và **Video AI Offline** với 3 chế độ (*Chỉ thêm SFX*, *SFX + Không gian*, *SFX + Nhạc nền*), tự động căn đỉnh Riser trúng điểm cắt/logo, căn Whoosh lướt qua điểm cắt và đặt Hit/Boom đúng khung hình (kết hợp cả kho Multiply Sound lẫn kho cá nhân bạn thêm vào).
  - **Dòng thời gian Stack nằm ngay bên dưới Video**: phát đồng bộ thời gian thực Video + các lớp Stack, dải phim kèm ghim sự kiện bấm để nhảy khung hình, kéo chỉnh lớp có tự hút vào điểm cắt video (*Bắt điểm cắt*), chèn nhanh SFX tại con trỏ và xuất thẳng ra **Video MP4/MOV kèm SFX** (`⌃⌘E`), **FCPXML** (có cả clip video trên spine) hoặc **WAV**.
- **AI Soạn nhạc đa kho (kết hợp Multiply Sound + Kho nhạc/SFX cá nhân)**:
  - Ngay trong màn hình *AI Soạn nhạc*, mục **Kho nhạc khi soạn** cho phép chọn: **Kết hợp tất cả kho**, **Chỉ kho thêm vào**, hoặc **Chọn từng kho…** (bật/tắt từng bộ độc lập), kèm nút **Thêm kho nhạc / SFX…** (hoặc kéo thả thư mục trực tiếp vào khung).
  - Bộ quét kho cá nhân tự động phân loại cả nhạc nền (Music, Drones, Rhythms, Drums) lẫn SFX (Booms, Risers, Whooshes, Hits, Transitions, Clicks, Ambience) và tự nhận diện Tông (Key) + BPM (lưu cache trên ổ đĩa) để AI (DeepSeek 4.1 Flash, Gemini & Offline) phối hoà âm chuẩn xác không bị lệch tông.
  - Kết quả bản phối hiển thị rõ số lớp lấy từ kho thêm vào và gắn nhãn tên kho trên từng lớp âm.
- **Ẩn/hiện từng bộ (Vol)**: bấm biểu tượng mắt ở tiêu đề mỗi bộ trong thanh bên; bộ bị ẩn nằm ở mục *Đã ẩn* và bật lại bằng nút *Hiện*. Không xoá file.
- **Xuất FCPXML**: Stack → nút *FCPXML* (hoặc `⌥⌘E`). Mỗi lớp là một clip trên timeline (kèm âm lượng + fade), trỏ tới file gốc. Dùng cho Final Cut Pro / DaVinci Resolve.
- **Cài đặt lần đầu**: khi chưa có thư viện, app hiện hướng dẫn mở trang tải, giải nén file .zip/.rar/.7z đã tải, hoặc chọn thư mục có sẵn.

---

## Cấu trúc thư mục đóng gói

```text
FCXP-x-Multiplysound-Package/
├── FCXP x Multiplysound.app/      # Ứng dụng macOS đã biên dịch sẵn (chạy trực tiếp)
├── README.md                      # Tài liệu hướng dẫn & kiến trúc mã nguồn
└── SourceCode/                    # Toàn bộ mã nguồn SwiftPM đầy đủ
    ├── Package.swift              # Khai báo Swift Package (macOS 14+)
    ├── Sources/
    │   └── ScoreStudio/
    │       ├── ScoreStudioApp.swift   # Điểm vào ứng dụng, Menu lệnh & Snapshot
    │       ├── Models.swift           # Mô hình Nhạc lý (Tông, Vòng quãng 5, Camelot, SoundItem)
    │       ├── LibraryScanner.swift   # Bộ quét đa cấu trúc (Sound-first & Key-first, lọc CJK)
    │       ├── LibraryStore.swift     # Quản lý trạng thái toàn cục, Stack & điều phối đa AI
    │       ├── AudioManager.swift     # AVAudioEngine phát thử, phát Stack & xuất WAV 24-bit/48kHz
    │       ├── KeyDetector.swift      # Dò tông (Temperley chroma FFT) & ước tính BPM bài tham chiếu
    │       ├── Waveform.swift         # Tính toán & lưu đệm dạng sóng + RealFFT (Accelerate/vDSP)
    │       ├── Composer.swift         # AI Soạn nhạc (ChatGPT OpenAI, DeepSeek 4.1 Flash, Gemini & Offline)
    │       ├── QuotaMonitor.swift     # Theo dõi hạn mức, số dư & kiểm tra độ trễ các model AI
    │       ├── ContentView.swift      # Bố cục chính, Thanh bên, Thanh chọn tông & Bộ lọc
    │       ├── SoundListView.swift    # Danh sách âm thanh, phím tắt & kéo thả sang phần mềm dựng
    │       ├── InspectorView.swift    # Bảng chi tiết, đàn Piano chọn tông & gợi ý dựng phim
    │       ├── StackView.swift        # Bàn dựng nhiều lớp (offset, trim, fade in/out, xuất WAV)
    │       ├── ComposerView.swift     # Giao diện AI Soạn nhạc & Cài đặt API (ChatGPT / DeepSeek / Gemini)
    │       ├── VideoAnalyzer.swift    # Tự nhận dạng Video (cắt cảnh, chuyển động, Apple Vision & chữ/logo)
    │       ├── VideoSFXComposer.swift # AI Phân tích & Ghép SFX khớp khung hình + Xuất Video MP4/MOV
    │       ├── VideoStudioView.swift  # Bàn dựng Video ở trên + Filmstrip & các lớp Stack ngay bên dưới
    │       ├── Updater.swift          # Tự cập nhật OTA trong app (SHA-256, đổi .app tự động) & Remote Config
    │       ├── UpdaterView.swift      # Cửa sổ Cập nhật 1 chạm & Tab cài đặt nguồn GitHub / Server
    │       ├── ReferenceDock.swift    # Thanh nhạc tham chiếu dưới đáy cửa sổ
    │       ├── DoctorView.swift       # Kiểm tra sức khoẻ thư viện & dọn file rác/WAV giả
    │       ├── Components.swift       # Thành phần UI dùng chung, Vòng quãng 5 & AppKitKeyField
    │       ├── SelfTest.swift         # Các lệnh kiểm thử CLI (--scan, --detect, --compose, --personal, --fcpxml...)
    │       ├── FCPXMLExport.swift     # Xuất Stack sang FCPXML 1.9
    │       └── SetupView.swift        # Màn hình cài đặt lần đầu (giải nén pack, chọn thư mục)
    ├── update_config.json         # Khai báo phiên bản, build & nguồn GitHub Repo / URL cập nhật OTA
    ├── remote_config.json         # Cấu hình nóng từ xa (model AI, preset gợi ý, từ khoá SFX)
    └── scripts/
        ├── build_app.sh           # Script biên dịch Release và đóng gói thành FCXP x Multiplysound.app
        ├── publish_release.sh     # Đóng gói bản cập nhật OTA (.zip + SHA-256 + version.json) & đẩy GitHub Releases
        ├── make_icon.swift        # Sinh bộ ảnh biểu tượng ứng dụng bằng CoreGraphics
        └── pack_icns.py           # Đóng gói biểu tượng thành chuẩn AppIcon.icns của macOS
```

---

## Cách chạy ngay

Mở trực tiếp file **`FCXP x Multiplysound.app`** trong thư mục này (hoặc kéo vào `/Applications`).

Mặc định ứng dụng tự quét thư mục `/Volumes/Lexar/Tai Nguyen/SFX`. Bạn có thể đổi sang bất kỳ thư mục nào qua menu **Tệp → Chọn thư mục thư viện… (`⌘O`)**.

---

## Cách tự biên dịch lại từ mã nguồn (`SourceCode`)

Yêu cầu: macOS 14.0+ đã cài Xcode hoặc Xcode Command Line Tools (`swift --version` >= 5.9).

```bash
cd SourceCode
chmod +x scripts/build_app.sh
./scripts/build_app.sh
```

Sau khi chạy xong, gói ứng dụng mới sẽ nằm tại `SourceCode/dist/FCXP x Multiplysound.app`.

### Một số lệnh kiểm tra nhanh qua Terminal

```bash
# Quét thử thư viện và in thống kê
"./dist/FCXP x Multiplysound.app/Contents/MacOS/ScoreStudio" --scan "/Volumes/Lexar/Tai Nguyen/SFX"

# Dò tông và BPM của một bài nhạc bất kỳ
"./dist/FCXP x Multiplysound.app/Contents/MacOS/ScoreStudio" --detect "/đường/dẫn/bài_nhạc.mp3"

# Soạn thử một bản phối từ mô tả tiếng Việt
"./dist/FCXP x Multiplysound.app/Contents/MacOS/ScoreStudio" --compose "/Volumes/Lexar/Tai Nguyen/SFX" "Intro hành động 30 giây kịch tính"
```
