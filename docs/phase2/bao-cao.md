# Báo cáo pha 2: trước và sau

Khung của P2-05. Mỗi con số dẫn về một lượt chạy Kaggle cụ thể, mỗi cải tiến dẫn về một ADR đã duyệt. Ô nào chưa có thì ghi "chưa đo" hoặc "chưa có" và lý do.

## 1. Cách đo

- Phần cứng, phần mềm, cấu hình: theo [giao-thuc-do.md](giao-thuc-do.md), protocol `sa-bank-phase2-kaggle-v2`.
- k6, Node và Postgres chạy chung 4 vCPU trên một notebook. Số tuyệt đối thấp hơn khi tách máy, nhưng trước và sau so sánh được vì cùng cách chạy.
- Các lượt đo:

| Lượt | Commit | Ngày | Notebook Kaggle | Bảng |
| --- | --- | --- | --- | --- |
| Baseline v2 | `b6d07cd` | 25/11/2026 | `sa-bank-load-full` bản 1 | [phase2-baseline.md](../performance/phase2-baseline.md) |
| Sau P2-02 (R1) | `ba9c5bc` | 10/12/2026 | `sa-bank-load-full` bản 2 | [phase2-p2-02.md](../performance/phase2-p2-02.md) |
| Sau P2-03 | chưa đo, chờ P2-03 | | | |
| `main` có cả hai, chạy qua nginx | chưa có số | | | |

R1 đo `main` đã merge cả P2-02 và P2-03, nhưng chạy một tiến trình app, không qua nginx. P2-03 chỉ đổi nginx và docker-compose nên R1 không phản ánh P2-03. Hai kernel đang để riêng tư trên Kaggle.

## 2. Vấn đề 1: tranh chấp ghi trên tài khoản nóng (P2-02)

### Vấn đề

Khi nhiều người cùng rút tiền từ một tài khoản, độ trễ tăng vọt dù máy còn rảnh. Ở 20 VU, rút trên một tài khoản có p95 216 ms, rải ra 20 tài khoản chỉ 22 ms, trong khi CPU của hai ô gần bằng nhau (app khoảng 60%, Postgres khoảng 29%, với 100% là một vCPU). Tăng từ 20 lên 50 VU, throughput đứng quanh 122 đến 126 req/s. Thời gian mất vào việc chờ khoá dòng.

Nguyên nhân nằm ở cách ghi cũ: một lệnh rút mở transaction rồi đi qua năm lượt trao đổi giữa Node.js và Postgres (`BEGIN`, `SELECT ... FOR UPDATE`, `UPDATE`, `INSERT`, `COMMIT`). Khoá dòng bị giữ từ lượt thứ hai tới khi commit, gồm cả thời gian chờ Node.js chạy tiếp.

### Phương án

[ADR 0003](adr/0003-giam-tranh-chap-tai-khoan-nong.md) so sánh ba phương án:

| Phương án | Kết quả | Lý do |
| --- | --- | --- |
| A. Xếp hàng theo `accountId` trong bộ nhớ Node.js | Loại | Mỗi giao dịch vẫn tốn năm lượt trao đổi, và hàng đợi không dùng chung được giữa nhiều tiến trình |
| B. Hàng đợi thông điệp, trả `202` | Loại | Đổi hợp đồng API đang trả `201` hoặc `409` ngay |
| C. Một câu SQL gộp kiểm tra số dư, cập nhật và ghi sổ cái | Chọn | Còn một lượt trao đổi, không giữ trạng thái trong app |

Câu SQL chỉ trừ tiền khi tài khoản đúng chủ, còn hoạt động và đủ số dư. Dòng sổ cái được chèn từ chính kết quả của phép trừ, nên hai việc cùng thành công hoặc cùng không xảy ra. SQL nằm trong `PrismaUnitOfWork` ở lớp `infrastructure`; lớp `application` chỉ gọi qua `UnitOfWorkPort`. Chuyển khoản giữ cách khoá cũ.

### Số trước và sau

Trung vị của 3 lần chạy, mỗi lần 60 giây. Lỗi 0% ở mọi ô.

| Ô | req/s trước | req/s sau | p95 trước (ms) | p95 sau (ms) | p99 trước (ms) | p99 sau (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| Một tài khoản, 5 VU | 44.94 | 46.57 | 11.95 | 8.62 | 19.26 | 14.46 |
| Một tài khoản, 20 VU | 125.74 | 186.51 | 215.90 | 9.28 | 426.96 | 16.88 |
| Một tài khoản, 50 VU | 122.15 | 395.69 | 359.46 | 64.48 | 394.42 | 98.81 |
| Rải 20 tài khoản, 20 VU | 175.07 | 180.72 | 22.08 | 14.37 | 29.50 | 19.84 |

Ở 20 VU, p95 giảm khoảng 23 lần. Ở 50 VU, throughput tăng 3.2 lần và p95 giảm 5.6 lần. Mục tiêu của task (giảm rõ p95 ở 20 và 50 VU, lỗi 0%, đối soát khớp) đã đạt.

### Vì sao khác biệt

Khoá dòng giờ chỉ giữ trong lúc Postgres chạy và commit một câu lệnh, không còn chờ Node.js. Số đo khớp với cách giải thích này: ở 20 VU, rút trên một tài khoản không còn chậm hơn rải ra 20 tài khoản. Nhóm không đo trực tiếp thời gian giữ khoá.

Khác biệt này không đến từ việc gặp máy Kaggle nhanh hơn. Code đăng nhập không đổi giữa hai commit, vậy mà trần đăng nhập ở R1 thấp hơn baseline khoảng 26% (8.6 so với 11.5 req/s), tức phiên R1 chạy tải CPU chậm hơn. Vì hai phiên lệch nhau cỡ đó, báo cáo chỉ kết luận từ ô một tài khoản ở 20 và 50 VU; chênh lệch ở 5 VU và ở ô rải tài khoản quá nhỏ để khẳng định.

Ở 50 VU độ trễ vẫn cao hơn 20 VU (p95 64 so với 9 ms). Các lệnh ghi vào cùng một dòng vẫn phải lần lượt commit, nên hàng chờ có thể vẫn còn. CPU app và Postgres cộng lại khoảng 114% trên trần 400%, chưa đủ để nói máy hết CPU. Điểm nghẽn tiếp theo chưa được xác định.

### Đánh đổi chấp nhận

- SQL viết tay phụ thuộc tên cột và kiểu enum của schema. Đổi schema phải sửa cả câu lệnh này, và cần integration test trên Postgres thật để giữ an toàn.
- Lệnh rút hoặc nạp bị từ chối tốn thêm một câu `SELECT` để biết trả `404`, `409` hay `400`.
- Test tràn 18 chữ số khi nạp mới chạy với bản giả lập, chưa có integration test trên Postgres.

### Kiểm tra tính đúng

R1 đủ 60/60 lượt, số dư và sổ cái khớp ở mọi lượt. Bài 20 lệnh rút 10.000 cùng lúc trên số dư 100.000 cho đúng 10 lần `201`, 10 lần `409`, số dư 0 và 10 dòng `DEBIT`. [CI của `ba9c5bc`](https://github.com/datdooo/SA_BankAccount/actions/runs/48334255613) xanh cả unit, integration, e2e và docker build.

## 3. Vấn đề 2: tải đăng nhập (P2-03)

- Vấn đề và số trước: chưa có, lấy ô `login` và `mixed` từ baseline v2.
- Phương án và ADR: chưa có.
- Số sau: chưa đo.
- Vì sao khác biệt: chưa có.
- Đánh đổi chấp nhận: chưa có.

## 4. Giám sát (P2-04)

### Vấn đề

Healthcheck cũ của Docker gọi `/api/v1/accounts` không kèm token và coi mã `401` là khoẻ. Cách này chỉ cho biết Nest đã nhận request. Nếu Postgres hỏng, endpoint vẫn trả `401` và container vẫn được báo là khoẻ.

### Phương án

[ADR 0001](adr/0001-health-endpoints.md) chọn tách hai endpoint công khai thay vì giữ cách cũ:

| Endpoint | Kiểm tra | Khoẻ | Hỏng |
| --- | --- | --- | --- |
| `GET /api/v1/health/live` | Tiến trình còn trả lời | `200` | Không trả lời |
| `GET /api/v1/health/ready` | Chạy được `SELECT 1` trên Postgres | `200` | `503` |

Healthcheck trong `Dockerfile` giờ gọi `ready` mỗi 10 giây và chỉ nhận `200`. Trong `docker-compose.yml`, nginx đợi `auth-api` và `core-api` khoẻ rồi mới khởi động, nên thứ tự khởi động cũng dựa vào endpoint này.

### Trước và sau

| Tình huống | Trước | Sau |
| --- | --- | --- |
| App chạy, Postgres truy vấn được | Khoẻ | Khoẻ |
| App chạy, Postgres không truy vấn được | Vẫn báo khoẻ | `ready` trả `503`, container bị báo không khoẻ |
| App không trả lời | Không khoẻ | Không khoẻ |

Bảng này suy ra từ mã nguồn và lệnh healthcheck. Task không nhằm tăng hiệu năng nên không có ô đo tải riêng.

### Bằng chứng

E2E gọi cả hai endpoint và nhận `ok`. [CI của `77c21a1`](https://github.com/datdooo/SA_BankAccount/actions/runs/45649261233) xanh, gồm e2e và docker build. Code vào `main` qua [PR datdooo/SA_BankAccount#6](https://github.com/datdooo/SA_BankAccount/pull/6) ngày 25/11/2026.

### Đánh đổi và phần còn thiếu

- Mỗi lần gọi `ready` tốn một truy vấn nhẹ.
- Postgres hỏng thì mọi container API cùng bị báo không khoẻ, dù bản thân app không lỗi. `live` giúp phân biệt hai trường hợp, nhưng hiện chưa có gì tự động gọi nó.
- Chưa có test tắt Postgres để xác nhận `ready` trả `503`.

## 5. Khi có cả hai cải tiến

Hai cải tiến cùng tranh 4 vCPU nên có thể ảnh hưởng nhau. So `main` có cả hai với từng nhánh riêng. Chưa đo.

## 6. Tính đúng của tiền

Baseline v2 và R1 đều đủ 60/60 lượt, số dư khớp sổ cái, bài rút vượt số dư ra 10 lần `201` và 10 lần `409`. Lượt chạy qua nginx chưa có số.

## 7. Còn lại và hướng tiếp

Chưa có.
