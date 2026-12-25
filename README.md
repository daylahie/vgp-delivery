# VGP Delivery Route

App cá nhân tính lộ trình giao hàng ngắn nhất trong Vinhomes Grand Park (PWA, chạy offline trên iPhone).
Giao diện tối giản tông be, font Be Vietnam Pro (lưu sẵn trong `app/fonts/`, giấy phép SIL OFL). Bản đồ tự vẽ từ dữ liệu OSM, không cần mạng.

## Giai đoạn 1 – Tải dữ liệu OSM

Yêu cầu: Python 3 trên Mac (không cần cài thêm thư viện).

```bash
cd "~/Documents/VGP Delivery Route"
python3 pipeline/01_fetch_osm.py
```

Tùy chọn:

- `--bbox nam,tây,bắc,đông` – đổi khung bao (mặc định `10.828,106.820,10.860,106.860`).
- `--from-file` – dựng lại báo cáo và preview từ `raw/vgp_osm.json` đã tải, không gọi Overpass.

Đầu ra trong `raw/`:

- `vgp_osm.json` – dữ liệu thô.
- `vgp_report.txt` – thống kê đường, tòa nhà, mã tòa, S3.03, lối vào, phân khu.
- `preview.html` – mở bằng Safari/Chrome (cần mạng để tải nền bản đồ). Có ô tìm mã tòa, bật/tắt từng lớp, bấm vào đối tượng để xem tag.

Nếu Python báo lỗi chứng chỉ SSL, script tự chuyển sang dùng `curl`.

## Giai đoạn 2 – Danh mục điểm giao và sảnh

```bash
python3 pipeline/02_build_buildings.py          # tạo/cập nhật data/buildings.csv + tools/editor_context.js
python3 pipeline/02_build_buildings.py --check  # kiểm tra nghiệm thu
```

1. Mở `tools/lobby_editor.html` bằng Safari/Chrome (bản nháp tự nạp).
2. Kéo ghim sảnh, bấm điểm gợi ý, "✓ Đã kiểm tra & sang điểm kế". Thêm dãy thấp tầng bằng "+ Thêm điểm".
3. "Xuất CSV" → chép đè file tải về vào `data/buildings.csv`.

Chạy lại script không làm mất dòng đã kiểm tra, dòng chỉnh tay và dòng thấp tầng.

### Nguồn vị trí sảnh

Từ 23/12/2026, sảnh lấy theo **lối vào trên bản vẽ mặt bằng** của từng tòa (đăng trên vinhomesgpark.vn), đưa lên toạ độ bằng cách
khớp hình khối trong bản vẽ với khối nhà OSM. Nguồn và độ khớp của từng tòa ghi ở `raw/entrances_report.txt`. Điểm cần xác nhận tại chỗ: S2.01 (đông hay tây).
Bản vẽ là thiết kế, thực tế có thể khác; sửa trên điện thoại bằng nút "Sửa vị trí" khi đang giao, app cũng tự học từ các lần
bấm "Đã giao xong" (từ 4 lần, lấy trung vị, và chỉ khi lệch hẳn từ 30 m vì sảnh theo bản vẽ chính xác hơn GPS). Để đưa các vị trí đó vào dữ liệu gốc:

```bash
# Điện thoại: Cài đặt → Nâng cao → Sao lưu ra file
python3 pipeline/06_apply_learned.py giao-vgp-….json           # xem trước
python3 pipeline/06_apply_learned.py giao-vgp-….json --write   # ghi vào data/buildings.csv
sh pipeline/build_all.sh
```

### Sửa vị trí sảnh trực tiếp trên máy tính

1. Mở `tools/lobby_editor.html` bằng Chrome/Safari (cần mạng để tải ảnh vệ tinh Esri; bản nháp tự nạp, hoặc "Mở CSV…" chọn `data/buildings.csv`).
2. Pin tô màu theo nguồn: xanh lá = sảnh OSM, cam = điểm OSM, đỏ = ước lượng, xanh dương = đặt tay, tím = bản vẽ mặt bằng; viền nét đứt = chưa bấm "Đã kiểm tra".
   Tích "chưa đặt tay" để chỉ xem các điểm chưa ai xác nhận.
3. Chọn một tòa, kéo ghim tới đúng chỗ dừng xe/lối vào trên ảnh vệ tinh (hoặc bấm một điểm gợi ý OSM), sửa tên phân khu/ghi chú nếu cần,
   rồi bấm "Đã kiểm tra & sang điểm kế". Thêm tòa còn thiếu bằng "+ Thêm điểm" (đổi Loại thành Cao tầng).
4. "Xuất CSV" → chép đè file tải về vào `data/buildings.csv` → `sh pipeline/build_all.sh` (tự kiểm tra chéo, dựng lại đường và ma trận) →
   `git add -A && git commit -m "Sửa sảnh" && git push`.

## Giai đoạn 3 – Mạng đường

```bash
python3 pipeline/03_build_graph.py
```

- Đầu ra: `data/graph_moto.json`, `data/graph_walk.json`, `raw/graph_report.txt`, `raw/graph_preview.html`.
- Hiệu chỉnh trong `raw/graph_preview.html` (bấm đường để chặn/đổi chiều/cho phép, "Vẽ lối tắt") → "Tải overrides.json" → chép đè `data/overrides.json` → chạy lại script.

## Giai đoạn 4–5 – Ma trận khoảng cách và bộ giải

```bash
sh pipeline/build_all.sh      # chạy lại 02 --check, 05 (kiểm tra chéo), 03, 04 và các test
```

- `pipeline/05_audit.py` đối chiếu `data/buildings.csv` với khối nhà OSM và số tòa theo nguồn công khai
  (Rainbow 17, Origami 21, Glory Heights 5): sảnh phải sát khối nhà của chính nó và không gần tòa khác hơn,
  khối lớn không tên (nghi tòa còn thiếu) được báo. Có lỗi thì `build_all.sh` dừng. Báo cáo ở `raw/audit_report.txt`.
- Khối OSM chưa gắn tên nhưng đã xác định được mã (vd. S5.02) khai trong `MANUAL_IDS` ở `pipeline/02_build_buildings.py`.
- Cổng ra vào hầm xe (các tòa dùng chung một hầm) khai trong `GATES` ở `pipeline/04_build_matrix.py`
  (xe máy: hai miệng dốc hầm `Hầm S3.03`, `Hầm S3.01`, là các dòng `type=ham` trong `buildings.csv`; đi bộ: sảnh `S3.03`, `S3.01`; mục đầu là mặc định). App thử mọi cặp cổng đi/về và chọn cặp ngắn nhất;
  nút "Đổi cổng" trong màn lộ trình cho chọn tay, Cài đặt có công tắc "Tự chọn / Chỉ S3.03".

- `app/data/data.json`: danh sách tòa, ma trận 2 chế độ, hình dạng tuyến, lớp nền bản đồ (~0,6 MB).
- `raw/matrix_report.txt`: 10 cặp ngẫu nhiên để đối chiếu thực tế + các cặp chênh lệch đi/về.
- `app/solver.js`: ≤ 12 điểm dùng Held–Karp (tối ưu tuyệt đối); nhiều hơn dùng NN + Or-opt + 2-opt + ILS, kết quả xác định.
- Test: `node tests/solver.test.js` (bộ giải, cổng ra vào) và `node tests/track.test.js` (chiếu vị trí lên tuyến) – cần Node.

## Giai đoạn 6–7 – App (PWA)

Thư mục `app/` là toàn bộ app. Thử trên Mac:

```bash
cd app && python3 -m http.server 8000     # mở http://localhost:8000
```

### Thêm bớt tòa

- Màn "Chọn tòa": các tòa đã chọn hiện thành chip phía trên danh sách khu, chạm một chip để bỏ tòa đó.
- Màn lộ trình (trước khi giao): vuốt trái một tòa rồi bấm "Bỏ" để loại khỏi lộ trình; đường đi tính lại ngay.
- Khi đang giao: vuốt trái một tòa chưa giao rồi bấm "Bỏ" (vd. khách báo bận). Tòa đang giao giữ nguyên ở đầu, các tòa còn lại
  được sắp lại cho ngắn nhất rồi về cổng đã chọn. Tòa đã bỏ nằm ở mục "Đã bỏ khỏi chuyến" với nút "Thêm lại";
  nút "+ Thêm tòa" thêm tòa mới vào chuyến (có ô tìm, chọn được nhiều tòa).

### Vị trí trực tiếp

Khi bấm "Bắt đầu giao" app bật GPS (tắt ngay khi kết thúc chuyến). Chấm xanh có hướng khi đang di chuyển, xám khi mất tín hiệu.
Khoảng cách còn lại tính theo đường đi thật, phần đã đi của chặng tô xám, lệch tuyến hơn 40 m liên tục 10 giây thì gợi ý
"Tính lại đường", cách sảnh dưới 25 m thì nút "Đã giao xong" sáng lên và rung nhẹ (không tự đánh dấu đã giao).
Bản đồ toàn màn hình tự bám theo vị trí và giữ sáng màn hình khi đang giao. Vị trí chỉ dùng trên máy, không lưu và không gửi đi đâu.
Đang ở sát tuyến thì chấm được đặt lên đúng mặt đường: trong mô phỏng với GPS trôi cỡ 10 m, sai số trung vị giảm từ khoảng 10 m
còn 5–6 m. Tuyến chạy qua một chỗ hai lần cũng không bị nhảy nhánh. Sai số trên 35 m hoặc mất tín hiệu thì bản đồ hiện nhãn báo.
Tới sảnh thì bản đồ toàn màn hình có sẵn nút "Đã giao …"; bấm nhầm thì có "Hoàn tác" ngay trong thông báo.
Tính toán nằm ở `app/track.js`. `app/router.js` tìm đường ngay trên máy từ đúng vị trí GPS (tính lại đường, lệch tuyến, sảnh vừa sửa).

## Giai đoạn 8 – Đưa lên iPhone (GitHub Pages)

Lần đầu:

1. Tạo repo mới trên github.com (vd. `vgp-delivery`, để Public; Private cần gói trả phí mới dùng được Pages).
2. Trên Mac, trong thư mục dự án:
   ```bash
   git init -b main
   git add -A && git commit -m "Giao VGP"
   git remote add origin https://github.com/<tài-khoản>/vgp-delivery.git
   git push -u origin main
   ```
3. Trên GitHub: Settings → Pages → Source: **GitHub Actions**. Chờ tab Actions chạy xong (~1 phút).
4. Link app: `https://<tài-khoản>.github.io/vgp-delivery/`
5. iPhone: mở link bằng **Safari** → nút Chia sẻ → **Thêm vào MH chính**. Mở app từ màn hình chính một lần khi có mạng; sau đó chạy offline.

Cập nhật dữ liệu (sửa sảnh, chặn đường…): sửa `data/buildings.csv` / `data/overrides.json` → `sh pipeline/build_all.sh` → `git add -A && git commit -m "Cập nhật" && git push`. Lần mở app kế tiếp có mạng sẽ hiện thanh "Có dữ liệu mới – chạm để cập nhật". Khi đổi code app thì tăng `APP_VERSION` (`app/app.js`) và `VER` (`app/sw.js`); app hiện thanh "Có bản mới · chạm để cập nhật".

Sửa giao diện (app.js, index.html…): tăng `VER` trong `app/sw.js` trước khi push để iPhone tải bản mới.
