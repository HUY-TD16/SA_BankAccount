# 0003. Giảm tranh chấp khoá dòng trên tài khoản nóng bằng câu lệnh SQL CTE nguyên tử

- Trạng thái: Chấp nhận
- Task: P2-02
- Người viết: Chiến
- Người duyệt: Đạt, 22/12/2026

## Bối cảnh

Trong hệ thống hiện tại, hai luồng ghi đơn tài khoản là rút tiền (`WithdrawMoneyUseCase`) và nạp tiền (`DepositMoneyUseCase`) thực thi qua interactive transaction của Prisma (`PrismaUnitOfWork.execute`), gồm chuỗi thao tác tuần tự giữa Node.js và PostgreSQL:

1. `BEGIN` mở transaction.
2. `SELECT ... FROM bank_accounts WHERE id = $1 FOR UPDATE` — bắt đầu giữ khoá dòng (`ROW SHARE` / `FOR UPDATE`) trên bản ghi tài khoản.
3. Trả kết quả về Node.js để kiểm tra quyền sở hữu (`userId`), trạng thái (`ACTIVE`) và số dư (`Money`), tính `newBalance`.
4. `UPDATE bank_accounts SET current_balance = ... WHERE id = $1`.
5. `INSERT INTO financial_transactions ...` ghi bút toán sổ cái.
6. `COMMIT` kết thúc transaction và giải phóng khoá dòng.

### Số liệu đo Baseline v2

Theo kết quả đo trên Kaggle CPU (4 vCPU Intel Xeon 2.20 GHz, 31 GiB RAM, protocol `sa-bank-phase2-kaggle-v2`) tại [phase2-baseline.md](../../performance/phase2-baseline.md) (commit `b6d07cd`):

| Kịch bản                             | VU | Throughput (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | Lỗi (%) | CPU App (%) | CPU Postgres (%) |
| -------------------------------------- | -: | -----------------: | -------: | -------: | -------: | -------: | ----------: | ---------------: |
| `debit` (1 tài khoản nóng)        |  5 |              44.94 |     9.82 |    11.95 |    19.26 |     0.00 |       22.34 |             7.92 |
| `debit` (1 tài khoản nóng)        | 20 |             125.74 |    28.42 |   215.90 |   426.96 |     0.00 |       63.48 |            28.35 |
| `debit` (1 tài khoản nóng)        | 50 |             122.15 |   313.33 |   359.46 |   394.42 |     0.00 |       61.26 |            28.41 |
| `debit_spread` (rải 20 tài khoản) | 20 |             175.07 |    11.62 |    22.08 |    29.50 |     0.00 |       59.46 |            29.90 |

### Phân tích nguyên nhân nghẽn

- Ở cùng mức tải **20 VU**, CPU của ứng dụng (~60%) và PostgreSQL (~29%) gần như ngang nhau giữa `debit` và `debit_spread` (còn rất xa ngưỡng bão hoà 400% của 4 vCPU), nhưng khi cùng rút trên một tài khoản nóng, **`p95` vọt từ `22.08 ms` lên `215.90 ms` (gấp ~9.8 lần)** và **`p99` lên `426.96 ms`**.
- Khi tăng từ **20 VU lên 50 VU**, thông lượng không tăng thêm mà đi ngang quanh `122–126 req/s`, trong khi `p50` nhảy vọt từ `28.42 ms` lên `313.33 ms`.
- Điều này chứng minh điểm nghẽn nằm ở **thời gian giữ khoá dòng (lock hold time)** chứ không phải CPU hay băng thông ghi đĩa: trong lúc một transaction giữ khoá `FOR UPDATE` trên dòng `bank_accounts`, PostgreSQL phải chờ Node.js thực hiện thêm 3 vòng khứ hồi qua socket và chờ Event Loop (vốn đang bận xử lý HTTP/JSON/JWT của các VU khác) lập lịch chạy tiếp `UPDATE`, `INSERT` rồi mới `COMMIT`. Mọi request đồng thời khác vào cùng tài khoản phải xếp hàng chờ khoá, làm phình độ trễ đuôi (`p95`, `p99`).

Thuộc tính chất lượng bị ảnh hưởng: **Performance (Latency & Throughput dưới tải tranh chấp cao)** trên cùng một tài khoản nóng (ví dụ tài khoản tổng, tài khoản ví doanh nghiệp/merchant).

## Các phương án

### A. Xếp hàng tuần tự theo `accountId` ở tầng ứng dụng 

- **Cách làm**: Đặt một bảng băm `Map<accountId, Promise>` trong bộ nhớ tiến trình Node.js để các thao tác nạp/rút cùng `accountId` chạy nối đuôi nhau từng request một trước khi mở transaction xuống PostgreSQL.
- **Ảnh hưởng tới bất biến tiền**: Giữ nguyên vì bên dưới vẫn dùng transaction DB như cũ.
- **Ưu điểm**: Giảm số kết nối PostgreSQL bị treo chờ row lock cùng lúc trong một tiến trình.
- **Nhược điểm & Rủi ro**:
  - **Không rút ngắn thời gian phục vụ mỗi giao dịch**: Mỗi lượt rút/nạp vẫn tốn 5 round-trip (`BEGIN` → `SELECT FOR UPDATE` → `UPDATE` → `INSERT` → `COMMIT`). Theo định luật Little, khi thời gian phục vụ $S$ của phần tuần tự không giảm thì trần thông lượng tối đa ($1/S$) trên một tài khoản nóng không cải thiện đáng kể; thời gian chờ chỉ chuyển từ hàng đợi lock của PostgreSQL sang hàng đợi Promise trong RAM của Node.js.
  - **Phá tính không trạng thái (stateless) khi mở rộng ngang**: Khi triển khai nhiều container API sau Nginx (như hướng tách cụm tại [ADR 0002](0002-cach-ly-dang-nhap.md) hoặc nhân bản `core-api`), hàng đợi nội bộ từng tiến trình không điều phối được giữa các container, tranh chấp khoá dưới DB vẫn xảy ra.
  - Phải quản lý vòng đời xoá khoá khỏi `Map` để tránh rò rỉ bộ nhớ khi số lượng tài khoản lớn.

### B. Chuyển sang xử lý bất đồng bộ qua hàng đợi thông điệp 

- **Cách làm**: API nhận lệnh rút/nạp, đẩy vào hàng đợi phân vùng theo `accountId`, trả ngay `202 Accepted` kèm mã theo dõi; worker nền xử lý tuần tự vào DB.
- **Đánh giá**: **Loại bỏ** vì làm thay đổi hợp đồng API đồng bộ hiện hành (`POST /api/v1/accounts/:accountId/transactions` phải trả ngay `201` kèm `balanceAfter` hoặc `409 INSUFFICIENT_FUNDS`), vi phạm quy tắc giữ nguyên hợp đồng API trong `AGENTS.md` và vượt quá phạm vi cần thiết.

### C. Gộp kiểm tra điều kiện, cập nhật số dư và ghi sổ cái vào 1 câu lệnh SQL CTE nguyên tử 

- **Cách làm**:
  - Mở rộng `UnitOfWorkPort` ở lớp `application` với các phương thức nguyên tử `atomicWithdraw`, `atomicDeposit` và truy vấn đọc nhẹ `findAccountById` (giữ nguyên `execute` cho luồng chuyển khoản 2 tài khoản).
  - Tại `PrismaUnitOfWork` (lớp `infrastructure`), hiện thực `atomicWithdraw` và `atomicDeposit` bằng **một câu lệnh SQL Data-Modifying CTE duy nhất** qua `this.prisma.$queryRaw` (không bọc trong interactive `$transaction` nhiều bước):
    - Phần `WITH updated AS (UPDATE "bank_accounts" ...)`: kiểm tra đồng thời `id`, `user_id`, `status = 'ACTIVE'` và điều kiện số dư (`current_balance >= amount` khi rút; `current_balance + amount <= 999999999999999999` khi nạp), cập nhật luôn `current_balance` cùng `updated_at = CURRENT_TIMESTAMP`, trả về `RETURNING id, current_balance`.
    - Phần `INSERT INTO "financial_transactions" ... SELECT ... FROM updated RETURNING ...`: chỉ chèn đúng 1 dòng sổ cái với `balance_after` lấy trực tiếp từ `updated.current_balance` nếu và chỉ nếu bước `UPDATE` cập nhật được 1 dòng.
  - **Xử lý đường lỗi**: Khi câu CTE trả về `0` dòng (rơi vào trường hợp lỗi nghiệp vụ), use case mới gọi `findAccountById` (1 câu `SELECT` không khoá) để xác định nguyên nhân và ném đúng mã lỗi theo thứ tự cũ: `404 ACCOUNT_NOT_FOUND` (không tồn tại hoặc khác chủ sở hữu) → `409 ACCOUNT_CLOSED` → `409 INSUFFICIENT_FUNDS` (hoặc `400 VALIDATION_ERROR` `amount_out_of_range` khi nạp tràn 18 chữ số). Nếu lúc đọc lại thấy tài khoản vẫn thoả mãn mọi điều kiện (trường hợp hiếm khi một lệnh nạp tiền đồng thời vừa commit xen vào giữa câu CTE và câu `SELECT`), use case thử lại câu CTE tối đa 2 lần (tương tự mô hình `closeIfZeroBalance` đã áp dụng tại `CloseAccountUseCase`).
- **Ảnh hưởng tới bất biến tiền**:
  - Giữ nguyên tuyệt đối mọi bất biến trong `AGENTS.md`: trong PostgreSQL, toàn bộ câu lệnh CTE chạy trong một implicit single-statement transaction nguyên tử — việc trừ/cộng `bank_accounts` và ghi dòng `financial_transactions` luôn cùng commit hoặc cùng không xảy ra, kết hợp với các ràng buộc `CHECK` dưới DB (`current_balance >= 0`, `balance_after >= 0`, `amount > 0`).
  - Dưới chế độ `READ COMMITTED` mặc định của PostgreSQL, khi nhiều câu `UPDATE` cùng nhắm vào một dòng `bank_accounts`, PostgreSQL tự khoá dòng khi cập nhật, chờ câu trước commit rồi **đánh giá lại mệnh đề `WHERE` trên phiên bản dòng mới nhất (EvalPlanQual)** trước khi trừ tiền — đảm bảo không bao giờ mất cập nhật (lost update) hay âm tiền.

## Quyết định

Chọn **Phương án C** (Gộp cập nhật có điều kiện và ghi sổ cái bằng một câu SQL CTE nguyên tử qua `UnitOfWorkPort`).

Lý do chọn:

1. **Đánh trúng gốc điểm nghẽn**: Giảm đường thành công từ **5 round-trip xuống còn 1 round-trip duy nhất** giữa Node.js và PostgreSQL. Quan trọng hơn, PostgreSQL chỉ giữ khoá dòng trong lúc thực thi và commit một câu lệnh SQL, **không còn giữ khoá trong lúc chờ mạng và chờ Node.js Event Loop**.
2. **Hoàn toàn không trạng thái (stateless)**: An toàn tuyệt đối ngay cả khi chạy nhiều tiến trình/container `core-api` song song.
3. **Giữ sạch kiến trúc và hợp đồng**: `domain` và `application` không phụ thuộc Prisma hay SQL (`npm run check:harness` giữ nguyên); hợp đồng HTTP API, mã lỗi và định dạng tiền tệ (`bigint` / `DECIMAL(18,0)` / chuỗi JSON) không thay đổi.

## Hệ quả

### Đạt được

- Thời gian giữ row lock trên tài khoản nóng ngắn đi đáng kể, giảm nghẽn dây chuyền ở phân vị đuôi (`p95`, `p99`) và nâng trần thông lượng cho các giao dịch nạp/rút đồng thời trên cùng tài khoản.
- Đường thành công nhẹ hơn cho cả Node.js lẫn connection pool của PostgreSQL (mỗi request chỉ mượn kết nối DB trong 1 câu lệnh đơn thay vì giữ kết nối suốt phiên interactive transaction).

### Đánh đổi & Cần theo dõi

- **Mã SQL thuần trong tầng Infrastructure**: Câu lệnh CTE dùng `Prisma.sql` trong `PrismaUnitOfWork` thay cho Prisma Client builder, nên phải gắn chặt với tên cột/kiểu enum thực tế của schema (`AccountStatus`, `TransactionType`, `ReferenceType`, tự cấp `id` UUID cho `financial_transactions` và cập nhật `updated_at`) và phải được bảo vệ chặt bằng bộ integration test trên PostgreSQL thật.
- **Đường lỗi tốn thêm 1 câu `SELECT` chẩn đoán**: Khi rút vượt số dư hoặc sai tài khoản, hệ thống chạy câu CTE (0 dòng bị sửa, không giữ khoá) rồi chạy thêm 1 câu `SELECT` đọc trạng thái để trả đúng lỗi `404`/`409`/`400`. Đây là đánh đổi hợp lý vì tối ưu tối đa cho đường giao dịch hợp lệ mà vẫn giữ nguyên ngữ nghĩa lỗi của API.
- **Các lệnh ghi cùng một dòng vẫn phải lần lượt commit**: Ở 50 VU, p95 vẫn cao hơn 20 VU (64 so với 9 ms). Chuyển khoản chưa đổi, vẫn dùng cách khoá cũ.
- **Thứ tự sao kê khi nhiều lệnh cùng ghi một tài khoản**: `created_at` là thời điểm câu lệnh bắt đầu, trước khi chờ khoá, nên sao kê sắp theo `created_at` có thể lệch thứ tự so với `balance_after`. Số dư và từng dòng sổ cái vẫn đúng. Cách ghi cũ cũng bị như vậy, nên đây không phải lỗi do phương án này tạo ra. Cập nhật 24/12/2026 (chờ review): rút, nạp và chuyển khoản lấy `created_at` bằng `clock_timestamp()` sau khi đã giữ khoá, nên giao dịch mới không còn lệch; giao dịch cũ giữ nguyên. Số đo bên dưới là của code trước bản sửa này.

### Kết quả đo

Lượt R1 trên Kaggle CPU ngày 10/12/2026, commit `ba9c5bc`, protocol `sa-bank-phase2-kaggle-v2`, trung vị của 3 lần chạy. Bảng đầy đủ: [phase2-p2-02.md](../../performance/phase2-p2-02.md).

| Kịch bản | VU | req/s trước | req/s sau | p95 trước (ms) | p95 sau (ms) | p99 trước (ms) | p99 sau (ms) |
| --- | -: | -: | -: | -: | -: | -: | -: |
| `debit` (1 tài khoản nóng) | 5 | 44.94 | 46.57 | 11.95 | 8.62 | 19.26 | 14.46 |
| `debit` (1 tài khoản nóng) | 20 | 125.74 | 186.51 | 215.90 | 9.28 | 426.96 | 16.88 |
| `debit` (1 tài khoản nóng) | 50 | 122.15 | 395.69 | 359.46 | 64.48 | 394.42 | 98.81 |
| `debit_spread` (rải 20 tài khoản) | 20 | 175.07 | 180.72 | 22.08 | 14.37 | 29.50 | 19.84 |

Lỗi 0% ở mọi ô, số dư và sổ cái khớp ở cả 60 lượt. Mục tiêu giảm rõ p95 ở 20 và 50 VU đã đạt. Hai lượt đo ở hai phiên Kaggle có thể lệch nhau khoảng 30%, nên chỉ kết luận từ ô một tài khoản ở 20 và 50 VU. Nhóm không đo trực tiếp thời gian giữ khoá.
