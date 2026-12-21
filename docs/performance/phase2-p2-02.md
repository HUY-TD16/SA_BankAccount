# P2-02: Giảm tranh chấp ghi trên tài khoản nóng (protocol v2)

Số đo "sau" của P2-02, lượt R1. Số trước: [baseline pha 2](phase2-baseline.md). Cách đo: [giao thức đo](../phase2/giao-thuc-do.md); phương án CTE nguyên tử: [ADR 0003](../phase2/adr/0003-giam-tranh-chap-tai-khoan-nong.md).

## Lượt chạy

| Mục | Giá trị |
| --- | --- |
| Commit đã đo | `ba9c5bc4f346d28aff73d3de8881600e646b30c8`, main sau merge P2-02 và P2-03 |
| Code ứng dụng | So với baseline `b6d07cd`, chỉ khác P2-02 và endpoint health P2-04; code đăng nhập không đổi (kiểm bằng `git diff`) |
| Topology | Một process app; P2-03 chỉ đổi docker-compose/nginx nên không ảnh hưởng lượt này |
| Protocol | `sa-bank-phase2-kaggle-v2`, 20 ô × 3 lần, 60 giây mỗi lượt, 10 giây làm nóng riêng |
| Ngày chạy | 10/12/2026, 01:15 đến 02:37 (giờ Việt Nam) |
| Notebook Kaggle | [kernel datdoooooooo/sa-bank-load-full](https://www.kaggle.com/code/datdoooooooo/sa-bank-load-full), bản 2, Internet tắt, dataset `datdoooooooo/sa-bank-offline` |
| File zip kết quả | `bank-test-20261209-181544-full.zip`, sha256 `19abfbc64bd09163733f3be39997aa4bbdbb91a96438d9b00dad122250940982`, lưu ngoài repo |
| Máy | Intel Xeon 2.20 GHz model 79, 4 vCPU, `cpu.max` = `400000 100000` |
| Môi trường | Cùng image Docker Kaggle và cùng cách chạy offline như baseline |
| Đối soát (`report-full.json`) | 60/60 lượt, `balance_ok: true`, lỗi dưới 1% ở mọi ô |
| Bài rút vượt số dư | 10 lần 201, 10 lần 409, số dư cuối 0, 10 dòng DEBIT |

Cách chạy offline giữ như baseline: PostgreSQL dựng sẵn, migration áp bằng file SQL, psutil có sẵn trên Kaggle.

## Bảng trung vị

Trung vị của 3 lần mỗi ô; `p95_min` và `p95_max` cho thấy độ dao động. CPU 100% là một vCPU. `mixed` ghi tổng 60 VU (40 đăng nhập, 20 xem danh sách). Bảng R1 dưới đây giữ nguyên từ bản tổng hợp.

| workload | vus | rps | p50_ms | p95_ms | p99_ms | error_pct | api_cpu_avg_pct | pg_cpu_avg_pct | api_rss_max_mib | p95_min | p95_max |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| debit | 1 | 9.33 | 5.77 | 6.78 | 7.94 | 0.00 | 2.65 | 1.08 | 424.33 | 6.24 | 7.03 |
| debit | 5 | 46.57 | 6.01 | 8.62 | 14.46 | 0.00 | 9.89 | 5.50 | 264.60 | 8.07 | 8.92 |
| debit | 20 | 186.51 | 5.58 | 9.28 | 16.88 | 0.00 | 30.00 | 20.41 | 380.96 | 9.10 | 10.19 |
| debit | 50 | 395.69 | 19.71 | 64.48 | 98.81 | 0.00 | 54.66 | 59.20 | 407.46 | 64.03 | 72.96 |
| debit_spread | 5 | 46.47 | 6.27 | 8.75 | 13.69 | 0.00 | 7.97 | 5.19 | 407.73 | 8.42 | 9.27 |
| debit_spread | 20 | 180.72 | 10.01 | 14.37 | 19.84 | 0.00 | 24.44 | 19.03 | 408.49 | 14.20 | 14.41 |
| transfer | 5 | 43.57 | 13.03 | 17.83 | 22.13 | 0.00 | 25.26 | 16.07 | 420.55 | 17.21 | 19.40 |
| transfer | 20 | 164.47 | 18.02 | 34.97 | 49.91 | 0.00 | 87.02 | 65.26 | 424.33 | 32.06 | 40.34 |
| transfer | 50 | 201.17 | 140.34 | 205.77 | 249.72 | 0.00 | 100.27 | 79.86 | 423.59 | 198.36 | 214.30 |
| list | 1 | 9.58 | 3.09 | 3.54 | 4.34 | 0.00 | 2.97 | 0.98 | 423.08 | 3.26 | 3.56 |
| list | 5 | 47.75 | 3.35 | 4.65 | 6.39 | 0.00 | 10.77 | 4.65 | 423.08 | 4.64 | 4.71 |
| list | 20 | 190.11 | 3.57 | 6.88 | 12.05 | 0.00 | 39.10 | 17.38 | 437.11 | 6.28 | 7.71 |
| list | 50 | 465.81 | 4.90 | 12.75 | 26.71 | 0.00 | 86.67 | 41.60 | 438.62 | 12.72 | 13.26 |
| list | 100 | 573.65 | 72.58 | 90.60 | 114.45 | 0.00 | 103.78 | 49.08 | 443.24 | 85.94 | 91.80 |
| login | 1 | 1.95 | 412.01 | 414.96 | 417.10 | 0.00 | 78.87 | 0.15 | 443.25 | 413.73 | 416.62 |
| login | 5 | 8.54 | 476.81 | 514.12 | 560.41 | 0.00 | 386.40 | 0.44 | 443.95 | 512.09 | 515.57 |
| login | 20 | 8.58 | 2215.94 | 2280.22 | 2306.36 | 0.00 | 387.00 | 0.49 | 443.95 | 2275.50 | 2283.30 |
| login | 40 | 8.56 | 4540.64 | 4597.22 | 4620.14 | 0.00 | 389.10 | 0.46 | 443.35 | 4587.00 | 4628.42 |
| login | 80 | 8.59 | 9178.91 | 9236.78 | 9278.96 | 0.00 | 387.85 | 0.52 | 443.35 | 9204.42 | 9251.12 |
| mixed:login | 60 | 7.03 | 5625.16 | 5870.07 | 5949.24 | 0.00 | 352.61 | 14.64 | 443.99 | 5842.05 | 5947.61 |
| mixed:list | 60 | 162.21 | 10.80 | 30.48 | 45.40 | 0.00 | 352.61 | 14.64 | 443.99 | 29.99 | 36.20 |

## So sánh trước và sau

Số trước lấy từ baseline `b6d07cd`, số sau từ R1 `ba9c5bc`.

| Ô | rps trước | rps sau | p95 trước (ms) | p95 sau (ms) | p99 trước (ms) | p99 sau (ms) | CPU app trước/sau (%) | CPU Postgres trước/sau (%) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| debit 1 VU | 9.00 | 9.33 | 11.13 | 6.78 | 14.05 | 7.94 | 5.30 / 2.65 | 1.63 / 1.08 |
| debit 5 VU | 44.94 | 46.57 | 11.95 | 8.62 | 19.26 | 14.46 | 22.34 / 9.89 | 7.92 / 5.50 |
| debit 20 VU | 125.74 | 186.51 | 215.90 | 9.28 | 426.96 | 16.88 | 63.48 / 30.00 | 28.35 / 20.41 |
| debit 50 VU | 122.15 | 395.69 | 359.46 | 64.48 | 394.42 | 98.81 | 61.26 / 54.66 | 28.41 / 59.20 |
| debit_spread 5 VU | 44.31 | 46.47 | 16.46 | 8.75 | 20.88 | 13.69 | 16.05 / 7.97 | 7.61 / 5.19 |
| debit_spread 20 VU | 175.07 | 180.72 | 22.08 | 14.37 | 29.50 | 19.84 | 59.46 / 24.44 | 29.90 / 19.03 |

## Nhận xét

Ở `debit` 20 VU, p95 giảm từ 216 xuống 9.3 ms. Ở 50 VU, throughput tăng từ 122 lên 396 req/s, p95 giảm từ 359 xuống 64 ms. Các chênh lệch này lớn hơn hẳn mức dao động máy khoảng 30% nêu dưới đây. Kết quả phù hợp với việc CTE nguyên tử rút ngắn thời gian giữ khoá theo ADR 0003.

Rút trên một tài khoản nóng giờ ngang hoặc nhanh hơn `debit_spread`: ở 20 VU đạt 186.51 so với 180.72 req/s, p95 9.28 so với 14.37 ms. Ở 50 VU, CPU app khoảng 55% và Postgres khoảng 59%, cộng lại còn xa trần 400% của 4 vCPU, nên chưa thể nói nút cổ chai đã chuyển sang CPU; các lệnh ghi cùng một dòng vẫn phải lần lượt commit. Điểm nghẽn tiếp theo chưa được xác định.

R1 đạt mục tiêu đo trong hợp đồng P2-02: giảm rõ p95 ở 20 và 50 VU, lỗi trung vị 0% trong bảng, đối soát 100% (`balance_ok: true` ở 60/60 lượt). Báo cáo tổng xác nhận lỗi dưới 1% mọi ô; bài rút vượt số dư vẫn cho đúng 10 thành công, 10 lỗi 409, số dư 0 và 10 dòng DEBIT.

Các ô `transfer`, `list`, `login`, `mixed` chỉ ghi để đủ ma trận. Code đăng nhập không đổi giữa hai commit nhưng R1 chậm hơn baseline khoảng 25–40%: 1 VU p50 từ 292 lên 412 ms, trần throughput từ 11.5 xuống 8.6 req/s dù cùng model CPU. Dao động giữa hai phiên Kaggle có thể tới khoảng 30% với tải thuần CPU; chỉ kết luận so sánh khi chênh lệch lớn hơn hẳn mức này. Không kết luận về hiệu quả đăng nhập hay tải hỗn hợp từ lượt R1.

Nguồn R1: commit `ba9c5bc4f346d28aff73d3de8881600e646b30c8`; kernel `datdoooooooo/sa-bank-load-full` bản 2; ngày 10/12/2026 (giờ Việt Nam); zip `bank-test-20261209-181544-full.zip`, sha256 `19abfbc64bd09163733f3be39997aa4bbdbb91a96438d9b00dad122250940982`.
