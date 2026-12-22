# Báo cáo pha 2: trước và sau

Mỗi con số dẫn về một lượt chạy Kaggle ở bảng mục 1, mỗi cải tiến dẫn về một ADR. ADR 0001 và 0003 đã được duyệt; ADR 0002 còn ở trạng thái "Đề xuất".

## 1. Cách đo

- Phần cứng, phần mềm, cấu hình: theo [giao-thuc-do.md](giao-thuc-do.md), protocol `sa-bank-phase2-kaggle-v2`.
- k6, Node và Postgres chạy chung 4 vCPU trên một notebook. Số tuyệt đối thấp hơn khi tách máy, nhưng trước và sau so sánh được vì cùng cách chạy.
- Các lượt đo:

| Lượt | Commit | Ngày | Notebook Kaggle | Bảng |
| --- | --- | --- | --- | --- |
| Baseline v2 | `b6d07cd` | 25/11/2026 | `sa-bank-load-full` bản 1 | [phase2-baseline.md](../performance/phase2-baseline.md) |
| Sau P2-02 (R1) | `ba9c5bc` | 10/12/2026 | `sa-bank-load-full` bản 2 | [phase2-p2-02.md](../performance/phase2-p2-02.md) |
| Đối chứng P2-03 (R2, một tiến trình) | `a9e1756` | 10/12/2026 | `sa-bank-load-nginx` bản 2 | [phase2-p2-03.md](../performance/phase2-p2-03.md) |
| Cả hai cải tiến, qua nginx (R2) | `a9e1756` | 10/12/2026 | `sa-bank-load-nginx` bản 2 | [phase2-p2-03.md](../performance/phase2-p2-03.md) |

R1 đo `main` đã merge cả P2-02 và P2-03, nhưng chạy một tiến trình app, không qua nginx. P2-03 chỉ đổi nginx và docker-compose nên R1 không phản ánh P2-03. Commit `a9e1756` là `main` cộng công cụ đo, không đổi code ứng dụng; R2 chạy cả hai cách trong cùng một phiên Kaggle. Hai kernel đang để riêng tư trên Kaggle.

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
- Khi nhiều lệnh cùng ghi một tài khoản, sao kê sắp theo `created_at` có thể lệch thứ tự so với số dư từng dòng. Số tiền không sai. Cách ghi cũ cũng bị, nên P2-02 không tạo ra lỗi này nhưng cũng chưa sửa.
- Lệnh rút hoặc nạp bị từ chối tốn thêm một câu `SELECT` để biết trả `404`, `409` hay `400`.

### Kiểm tra tính đúng

R1 đủ 60/60 lượt, số dư và sổ cái khớp ở mọi lượt. Bài 20 lệnh rút 10.000 cùng lúc trên số dư 100.000 cho đúng 10 lần `201`, 10 lần `409`, số dư 0 và 10 dòng `DEBIT`. Integration test trên Postgres cũng kiểm tra nạp vượt 18 chữ số bị từ chối và không ghi sổ cái. [CI của `ba9c5bc`](https://github.com/datdooo/SA_BankAccount/actions/runs/48334255613) xanh cả unit, integration, e2e và docker build.

## 3. Vấn đề 2: tải đăng nhập (P2-03)

### Vấn đề

Mỗi lần đăng nhập phải băm bcrypt cost 12, tốn gần 0.3 giây CPU. Một tiến trình app đạt trần khoảng 12 đăng nhập mỗi giây và lúc đó dùng gần hết 4 vCPU. Khi quá tải, mọi client đều phải chờ: ở 40 VU, p95 là 3.3 giây.

Tải này còn làm chậm phần khác. Xem danh sách ở 20 VU có p95 6.6 ms khi chạy riêng, nhưng lên 36.9 ms khi có thêm 40 VU đăng nhập.

### Phương án

[ADR 0002](adr/0002-cach-ly-dang-nhap.md) so sánh ba phương án:

| Phương án | Kết quả | Lý do |
| --- | --- | --- |
| 1. Tách hẳn dịch vụ xác thực | Loại | Phải tái cấu trúc nhiều, vượt phạm vi bài |
| 2. Nginx, hai nhóm container và giới hạn tốc độ | Chọn | Tách tài nguyên mà không sửa code nghiệp vụ |
| 3. Giới hạn tốc độ trong app | Loại | Request bị từ chối vẫn đi qua Node.js, và đăng nhập vẫn chung CPU với giao dịch |

Nginx chuyển `/api/v1/auth/login` sang `auth-api` (tối đa 1.5 CPU, hai luồng băm) và phần còn lại sang `core-api`. Mỗi IP được 4 lần đăng nhập mỗi giây, cho dồn thêm 5; vượt mức thì nhận `429` kèm `Retry-After: 1`. `BCRYPT_ROUNDS` giữ nguyên 12.

### Số trước và sau

Trước và sau đo trong cùng một phiên Kaggle. Trung vị của 3 lần chạy.

| Ô | Chỉ số | Trước | Sau |
| --- | --- | --- | --- |
| 40 VU đăng nhập và 20 VU xem danh sách | p95 xem danh sách | 36.89 ms | 12.42 ms |
| | req/s xem danh sách | 162.40 | 186.93 |
| Đăng nhập 40 VU | p95 của request được nhận | 3301.50 ms | 297.53 ms |
| | p99 của request được nhận | 3350.90 ms | 755.56 ms |
| | Đăng nhập thành công mỗi giây | 11.99 | 4.07 |
| | Tỉ lệ bị trả `429` | 0% | 98.93% |

P2-03 đạt ba trong bốn mục tiêu của task: endpoint khác nhanh hơn khi có tải đăng nhập, request được nhận không còn chờ nhiều giây, và request bị từ chối nhận `429` với p95 khoảng 2 ms.

**Mục tiêu còn lại không đạt.** Task yêu cầu số đăng nhập thành công không giảm, nhưng con số này giảm 66%.

### Vì sao khác biệt

Nginx từ chối phần lớn request đăng nhập trước khi chúng tới bcrypt, nên `core-api` có CPU để phục vụ việc khác và hàng chờ đăng nhập không dài ra. Số đo không tách được phần nào nhờ chia tiến trình, phần nào nhờ giới hạn tốc độ.

Throughput đăng nhập giảm vì giới hạn 4 r/s, không phải vì `auth-api` hết CPU: lúc đó nó dùng khoảng 1.1 vCPU. Tuy vậy, tăng giới hạn cũng khó giữ được mức cũ. Đạt 12 đăng nhập mỗi giây cần gần hết 4 vCPU, còn `auth-api` chỉ được cấp 1.5. Trên cùng một máy, nhóm phải chọn giữa giữ throughput đăng nhập và chừa CPU cho giao dịch.

Tỉ lệ `429` trong bài đo cao hơn thực tế, vì client của k6 gửi lại sau 0.1 giây thay vì chờ 1 giây theo `Retry-After`. Mọi VU cũng dùng chung một IP nên cùng chia một hạn mức.

### Đánh đổi chấp nhận

- Đăng nhập thành công mỗi giây ít hơn, đổi lấy độ trễ ổn định cho phần còn lại.
- Đi qua nginx tốn thêm chi phí ở tải cao: xem danh sách 100 VU giảm từ 568 xuống 476 req/s, p95 tăng từ 97 lên 140 ms. Ở 20 VU gần như không đổi.
- Chạy hai tiến trình Node.js tốn thêm bộ nhớ.

### Lỗi đã sửa sau khi đo

- Giới hạn từng bị lách: Nginx chỉ khớp đúng `/api/v1/auth/login`, còn Nest nhận cả `/api/v1/auth/login/` và `/api/v1/auth/LOGIN`. Hai cách viết đó đi vào `core-api` và không bị giới hạn. Giờ cả ba đều vào `auth-api` và bị giới hạn như nhau.
- Phản hồi `429` từng thiếu `meta.requestId`. Giờ có, và khớp header `X-Request-Id`.

Hai bản vá không đổi giới hạn hay CPU. Bài đo R2 chỉ gọi `/api/v1/auth/login`, nên số ở trên vẫn dùng được. Test e2e `login-isolation` chạy Nginx với chính file cấu hình của repo; [CI trên Linux](https://github.com/datdooo/SA_BankAccount/actions/runs/50954329641) cho thấy cả ba cách viết đều nhận `429` khi gọi dồn. Lượt `smoke` qua Nginx trên Kaggle ngày 22/12/2026 (commit `19c2ff8`) đủ 6/6 lượt, đối soát khớp, mọi request đăng nhập được nhận đều vào `auth-api`. `smoke` chạy ngắn và chỉ một lần mỗi ô nên không dùng để so hiệu năng.

### Giới hạn còn lại

- Giới hạn tính theo từng IP. Nhiều IP cùng đăng nhập vẫn có thể làm đầy hàng chờ của `auth-api`, còn nhiều người chung một IP phải chia nhau 4 lần mỗi giây.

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

E2E đã kiểm mã `200` và `503` của `ready`; phần còn lại suy ra từ mã nguồn và lệnh healthcheck. Task không nhằm tăng hiệu năng nên không có ô đo tải riêng.

### Bằng chứng

E2E gọi cả hai endpoint và nhận `ok`. Test `health-ready` ngắt kết nối tới Postgres: `ready` trả `503`, `live` vẫn `200`, nối lại thì `ready` về `200`. [CI của `77c21a1`](https://github.com/datdooo/SA_BankAccount/actions/runs/45649261233) xanh, gồm e2e và docker build. Code vào `main` qua [PR datdooo/SA_BankAccount#6](https://github.com/datdooo/SA_BankAccount/pull/6) ngày 25/11/2026.

### Đánh đổi và phần còn thiếu

- Mỗi lần gọi `ready` tốn một truy vấn nhẹ.
- Postgres hỏng thì mọi container API cùng bị báo không khoẻ, dù bản thân app không lỗi. `live` giúp phân biệt hai trường hợp, nhưng hiện chưa có gì tự động gọi nó.

## 5. Khi có cả hai cải tiến

Đi qua nginx, kết quả của P2-02 vẫn giữ được. Rút trên một tài khoản ở 20 VU có p95 10.66 ms, ở 50 VU đạt 355 req/s với p95 87 ms; baseline tương ứng là 216 ms, 122 req/s và 359 ms.

Ở 50 VU, số này thấp hơn R1 (396 req/s, p95 64 ms). Hai lượt chạy ở hai phiên Kaggle khác nhau nên không tính được phần nào do nginx.

Chưa có ô đo nào cho rút tiền chạy cùng lúc với đăng nhập, và P2-03 chưa được đo riêng khi không có P2-02.

## 6. Tính đúng của tiền

Baseline v2, R1 và R2 qua nginx đều đủ 60/60 lượt; đối chứng của R2 đủ 33/33 lượt. Số dư khớp sổ cái ở mọi lượt, bài rút vượt số dư luôn ra 10 lần `201` và 10 lần `409`.

## 7. Còn lại và hướng tiếp

- Nhóm chốt mục tiêu throughput đăng nhập của P2-03. ADR 0002 đề xuất chấp nhận giảm; cách khác là cấp thêm CPU cho `auth-api`.
- Đo thêm một lượt chia tiến trình nhưng không giới hạn tốc độ, để biết mỗi phần đóng góp bao nhiêu.
- ADR 0002 còn ở trạng thái "Đề xuất", cần Chiến hoặc Hải duyệt.
- Sửa thứ tự sao kê khi nhiều lệnh cùng ghi một tài khoản: lấy thời gian sau khi đã giữ khoá, cho cả rút, nạp và chuyển khoản.
