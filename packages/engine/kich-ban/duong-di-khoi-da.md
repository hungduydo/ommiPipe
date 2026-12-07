# Kịch bản: Đường đi của một khối đá (bản 2, chia cảnh)

- **Dạng:** kể chuyện có người dẫn (giọng ngoài khung hình).
- **Thời lượng:** 62 giây, khổ dọc 1080×1920.
- **Cách render:** 4 cảnh render riêng rồi ghép. Kịch bản nguồn: `kich-ban/duong-di-khoi-da.story.json`.
- **Lệnh:**
  ```bash
  python3 tools/story.py build kich-ban/duong-di-khoi-da.story.json
  python3 tools/story.py render kich-ban/duong-di-khoi-da.story.json
  ```

## Sửa theo phản hồi bản 1

| Phản hồi | Cách sửa |
|---|---|
| Nên chia theo cảnh để render rồi ghép | Mỗi cảnh là một file JSON riêng, render song song; cảnh nào không đổi thì dùng lại; ghép bằng ffmpeg (hòa hình 0,5 giây, hòa tiếng nền) rồi trộn lời dẫn |
| Lạm dụng một nhân vật: cảnh thuyền vẫn là Ahmose đứng y hệt | Ahmose chỉ xuất hiện ở mỏ đá. Cảnh thuyền là thanh tra Merer cầm cuộn giấy và hai người chèo đang chèo; cảnh đêm là Merer viết nhật ký; cảnh cuối không có người |
| Hai cảnh trông giống nhau | 4 cảnh khác nhau ở cả bối cảnh, ánh sáng, diễn viên lẫn góc máy (bảng dưới) |

## Bảng cảnh

| # | Cảnh | Bối cảnh / ánh sáng | Diễn viên và hành động | Góc máy | Lời dẫn |
|---|---|---|---|---|---|
| 1 | `mo-da` (0–17 s) | Mỏ đá Tura / bình minh | Ahmose đục đá, rồi nhìn khối đá | Cận cảnh nhát đục, lùi ra cỡ trung | 1. Khối đá này rồi sẽ nằm trên kim tự tháp của vua Khufu. 2. **Nhưng** trước hết, Ahmose phải tách được nó ra khỏi vách đá Tura. 3. Đá vôi Tura trắng và mịn, được chọn để ốp mặt ngoài kim tự tháp. 4. Mỗi khối nặng hai đến ba tấn. |
| 2 | `tren-thuyen` (17–32 s) | Trên boong thuyền / ban ngày, nước, buồm, khối đá hàng | Hai người chèo (lệch nhịp); Merer cầm cuộn giấy, nhìn ra sông rồi ghi chép | Toàn boong, đẩy nhẹ vào Merer | 5. **Vì vậy**, đá được chở bằng thuyền gỗ, xuôi theo sông Nile. 6. Một đội khoảng bốn mươi người chèo; mỗi chuyến khứ hồi mất chừng bốn ngày. 7. Cứ mười ngày, họ chạy hai, ba chuyến. Khoảng hai trăm khối đá mỗi tháng. |
| 3 | `dem-ben-song` (32–54 s) | Bờ sông / đêm trăng | Merer một mình, cuộn giấy cuộn trong tay, rồi viết nhật ký | Đẩy dần từ toàn thân vào cuộn giấy (zoom 1,9) | 8. **Nhưng** làm sao ta biết chính xác những con số này? 9. **Vì** người chỉ huy đội thuyền, thanh tra Merer, đã ghi nhật ký trên giấy cói. 10. Năm 2013, các nhà khảo cổ tìm thấy nhật ký ấy ở Wadi al-Jarf, bên bờ Biển Đỏ. 11. Đó là những cuộn giấy cói có chữ cổ nhất mà ta từng biết. |
| 4 | `toan-canh-giza` (54–62 s) | Toàn cảnh kim tự tháp đang xây / hoàng hôn | Không có nhân vật cận cảnh; các nhóm người nhỏ kéo đá lên dốc | Lùi ra từ đỉnh xuống toàn cảnh | 12. Và kim tự tháp khi ấy có một cái tên: Chân trời của Khufu. *Phụ đề cuối:* Nguồn: Nhật ký Merer (Papyrus Jarf A, B), tìm thấy năm 2013 |

## Kiểm tra theo quy tắc

- **Mở đầu:** cận cảnh nhát đục kèm câu 1, nêu ngay điều được–mất.
- **Khung Nhưng – Vì vậy:** câu 2, 5, 8, 9. Mỗi lần chuyển cảnh trùng một nhịp (2→5 sang thuyền, 8 sang đêm).
- **Nguyên liệu thô:** khối 2–3 tấn, đội khoảng 40 người, khứ hồi khoảng 4 ngày, 2–3 chuyến mỗi khoảng 10 ngày, khoảng 200 khối mỗi tháng, năm 2013 tìm thấy ở Wadi al-Jarf, tên Akhet-Khufu.
- **Đa dạng cảnh:** hai cảnh liền nhau luôn khác nhau ở ít nhất 3/4 yếu tố (bối cảnh, ánh sáng, diễn viên, góc máy). Hai cảnh sông nước (thuyền / bờ sông) khác nhau về ánh sáng, diễn viên, hành động và cỡ cảnh.
- **Nội dung:** lịch sử cổ đại nước ngoài, không mô-típ nô lệ, có nguồn; khi đăng gắn nhãn nội dung hoạt hình / AI theo nền tảng.
- **Chưa đưa vào vì chưa kiểm chứng:** cách trả công cho thợ, quãng đường Tura–Giza theo km, chi tiết kênh đào mùa lũ.

## Nguồn

- Diary of Merer (Wikipedia, tổng hợp công bố của P. Tallet): https://en.wikipedia.org/wiki/Diary_of_Merer
- National Geographic: Red Sea Scrolls: https://www.nationalgeographic.com/premium/article/red-sea-scrolls-pyramids-egypt
- History Today: Monumental record: https://www.historytoday.com/archive/history-matters/monumental-record

## Nhật ký chạy (01/12/2026, Mac M4 Pro)

- **Build:** giọng đọc 12 câu, canh giờ, 4 file cảnh và `manifest.json`.
- **Render:** 4 cảnh song song mất 19,7 giây, ghép mất 8,3 giây; tổng 28 giây cho 62 giây video, file 47 MB. Chạy lại khi không đổi gì: các cảnh được dùng lại, chỉ ghép, 8 giây.
- **Xem trước:** phát hiện cuộn giấy lơ lửng khi Merer không viết. Đã sửa: không viết thì cuộn giấy cuộn lại trong tay.
- **Giọng:** "Linh" của macOS là giọng nữ, đọc máy, chỉ dùng làm bản nháp. Bản đăng thay bằng giọng thật cùng tên file rồi chạy lại build + render.
