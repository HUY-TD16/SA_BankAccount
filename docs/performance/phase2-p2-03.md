# P2-03: Cách ly tải đăng nhập (protocol v2)

Lượt R2 đo hai cách chạy của cùng một commit, trong cùng một phiên Kaggle: một tiến trình app (đối chứng), rồi nginx cùng `auth-api` và `core-api`. Cách đo: [giao thức đo](../phase2/giao-thuc-do.md). Phương án: [ADR 0002](../phase2/adr/0002-cach-ly-dang-nhap.md).

Số trước của P2-03 lấy từ lượt đối chứng này, không lấy từ [baseline v2](phase2-baseline.md). Tải đăng nhập chỉ dùng CPU, và trần đăng nhập giữa các phiên Kaggle đã lệch từ 8.6 tới 12.0 req/s dù code đăng nhập không đổi.

## Lượt chạy

| Mục | Giá trị |
| --- | --- |
| Commit đã đo | `a9e1756359c406116073c662144d3b48ffc4ea25`: `main` `ba9c5bc` cộng công cụ đo, không đổi `src`, `prisma`, `nginx` |
| Protocol | `sa-bank-phase2-kaggle-v2`, 3 lần mỗi ô, 60 giây mỗi lượt, 10 giây làm nóng riêng |
| Ngày chạy | 10/12/2026, 07:09 đến 09:18 (giờ Việt Nam) |
| Notebook Kaggle | kernel `datdoooooooo/sa-bank-load-nginx` bản 2 (riêng tư), Internet tắt |
| Zip đối chứng | `bank-test-20261210-000953-full.zip`, sha256 `3f541eb61060a40e5335de76658ab855772d29bd754616e95e5111b6f2c1346a`, lưu ngoài repo |
| Zip nginx | `bank-test-20261210-005511-nginx-full-nginx.zip`, sha256 `b6baf018bfde23c506c48a0b3242063ff02e955cc72e85d18f44bdebdcc24dce`, lưu ngoài repo |
| Máy | Intel Xeon 2.20 GHz model 79, 4 vCPU, `cpu.max` = `400000 100000` |
| Đối soát | Đối chứng 33/33 lượt, nginx 60/60 lượt, `balance_ok: true` ở cả hai |
| Bài rút vượt số dư | Cả hai: 10 lần 201, 10 lần 409, số dư cuối 0, 10 dòng DEBIT |

Khác với `docker-compose.yml`: `auth-api` bị ghim vào hai lõi logic bằng `taskset` thay cho hạn mức 1.5 CPU, nginx 1.27.5 tự build thay cho image `nginx:1.27-alpine`. Mọi VU dùng chung IP `127.0.0.1`, nên giới hạn 4 r/s theo IP thành giới hạn chung cho toàn bộ tải đăng nhập.

## Cách đọc bảng

Trung vị của 3 lần mỗi ô. CPU 100% là một vCPU. `mixed` là 40 VU đăng nhập cùng 20 VU xem danh sách.

Ở bảng nginx, `rps` và độ trễ chỉ tính request được phục vụ. Request bị trả `429` nằm riêng ở `shed_count` và `shed_pct`, không tính vào `error_pct`. VU gửi lại sau 0.1 giây và không theo `Retry-After: 1`, nên tỉ lệ bị từ chối cao hơn so với client làm đúng.

## Đối chứng: một tiến trình

| workload | vus | rps | p50_ms | p95_ms | p99_ms | error_pct | api_cpu_avg_pct | pg_cpu_avg_pct | api_rss_max_mib | p95_min | p95_max |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| login | 1 | 2.61 | 281.68 | 288.05 | 292.30 | 0.00 | 72.59 | 0.18 | 396.04 | 285.58 | 289.20 |
| login | 5 | 11.42 | 332.20 | 359.91 | 385.18 | 0.00 | 365.02 | 0.52 | 195.96 | 359.88 | 362.95 |
| login | 20 | 11.98 | 1553.64 | 1634.92 | 1666.75 | 0.00 | 387.37 | 0.61 | 204.44 | 1608.36 | 1642.71 |
| login | 40 | 11.99 | 3210.68 | 3301.50 | 3350.90 | 0.00 | 386.37 | 0.69 | 211.83 | 3282.80 | 3304.26 |
| login | 80 | 12.04 | 6509.59 | 6610.29 | 6624.83 | 0.00 | 388.67 | 0.60 | 260.20 | 6574.57 | 6650.01 |
| list | 1 | 9.56 | 3.31 | 3.77 | 4.52 | 0.00 | 3.00 | 0.95 | 261.51 | 3.40 | 3.97 |
| list | 5 | 47.58 | 3.65 | 5.17 | 7.22 | 0.00 | 12.36 | 4.50 | 327.48 | 5.10 | 5.23 |
| list | 20 | 190.05 | 3.67 | 6.60 | 11.90 | 0.00 | 43.15 | 17.07 | 378.29 | 6.36 | 7.40 |
| list | 50 | 461.04 | 5.41 | 16.84 | 32.50 | 0.00 | 90.42 | 39.15 | 387.76 | 13.30 | 16.97 |
| list | 100 | 567.60 | 73.87 | 97.32 | 119.52 | 0.00 | 104.09 | 46.12 | 394.46 | 87.53 | 100.69 |
| mixed:login | 60 | 9.98 | 3912.81 | 4122.95 | 4194.92 | 0.00 | 356.23 | 14.80 | 390.29 | 4091.95 | 4158.88 |
| mixed:list | 60 | 162.40 | 12.13 | 36.89 | 57.97 | 0.00 | 356.23 | 14.80 | 390.29 | 32.85 | 40.21 |

## Nginx, `auth-api` và `core-api`

| workload | vus | rps | p50_ms | p95_ms | p99_ms | error_pct | api_cpu_avg_pct | pg_cpu_avg_pct | api_rss_max_mib | auth_cpu | core_cpu | nginx_cpu | shed_count | shed_pct | p95_min | p95_max |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| debit | 1 | 9.26 | 6.51 | 7.58 | 10.05 | 0.00 | 3.25 | 1.01 | 571.15 | 0.00 | 3.25 | 0.37 | 0.00 | 0.00 | 6.97 | 8.32 |
| debit | 5 | 46.32 | 6.59 | 8.84 | 12.72 | 0.00 | 12.61 | 5.30 | 417.21 | 0.00 | 12.43 | 1.67 | 0.00 | 0.00 | 8.41 | 8.93 |
| debit | 20 | 184.99 | 6.41 | 10.66 | 15.85 | 0.00 | 40.60 | 21.44 | 547.23 | 0.02 | 40.60 | 6.32 | 0.00 | 0.00 | 9.98 | 10.71 |
| debit | 50 | 355.01 | 33.72 | 86.74 | 125.54 | 0.00 | 68.45 | 61.08 | 557.36 | 0.00 | 68.45 | 11.85 | 0.00 | 0.00 | 78.73 | 120.02 |
| debit_spread | 5 | 46.35 | 6.41 | 8.81 | 12.77 | 0.00 | 10.18 | 5.04 | 557.59 | 0.00 | 10.18 | 1.69 | 0.00 | 0.00 | 8.24 | 9.18 |
| debit_spread | 20 | 185.26 | 6.50 | 10.03 | 14.57 | 0.00 | 36.31 | 19.98 | 557.61 | 0.00 | 36.31 | 6.17 | 0.00 | 0.00 | 9.61 | 11.11 |
| transfer | 5 | 43.51 | 13.23 | 17.64 | 22.63 | 0.00 | 29.00 | 15.92 | 557.84 | 0.00 | 29.00 | 1.62 | 0.00 | 0.00 | 17.50 | 19.28 |
| transfer | 20 | 161.51 | 20.17 | 39.37 | 57.34 | 0.00 | 93.90 | 59.82 | 571.15 | 0.00 | 93.89 | 5.38 | 0.00 | 0.00 | 37.93 | 42.90 |
| transfer | 50 | 177.45 | 172.77 | 246.93 | 294.36 | 0.00 | 101.53 | 70.37 | 569.91 | 0.00 | 101.53 | 5.62 | 0.00 | 0.00 | 236.10 | 251.69 |
| list | 1 | 9.54 | 3.59 | 4.05 | 4.93 | 0.00 | 3.23 | 0.96 | 564.52 | 0.00 | 3.23 | 0.37 | 0.00 | 0.00 | 3.83 | 4.25 |
| list | 5 | 47.51 | 3.84 | 5.34 | 8.39 | 0.00 | 11.96 | 4.44 | 564.52 | 0.00 | 11.96 | 1.67 | 0.00 | 0.00 | 5.25 | 5.37 |
| list | 20 | 189.34 | 4.05 | 6.73 | 13.29 | 0.00 | 45.10 | 17.24 | 556.23 | 0.00 | 45.10 | 6.18 | 0.00 | 0.00 | 6.72 | 7.24 |
| list | 50 | 453.95 | 7.24 | 19.58 | 36.14 | 0.00 | 100.32 | 40.04 | 556.32 | 0.02 | 100.30 | 13.12 | 0.00 | 0.00 | 19.05 | 35.50 |
| list | 100 | 476.28 | 106.01 | 139.52 | 166.98 | 0.00 | 106.63 | 40.48 | 556.32 | 0.00 | 106.63 | 13.47 | 0.00 | 0.00 | 125.27 | 158.06 |
| login | 1 | 2.60 | 282.22 | 286.96 | 289.74 | 0.00 | 72.36 | 0.20 | 438.31 | 72.36 | 0.00 | 0.11 | 0.00 | 0.00 | 284.09 | 289.20 |
| login | 5 | 4.07 | 284.61 | 295.77 | 611.69 | 0.00 | 113.59 | 0.25 | 438.36 | 113.21 | 0.23 | 0.66 | 2003.00 | 89.10 | 290.91 | 303.03 |
| login | 20 | 4.07 | 286.18 | 296.33 | 756.78 | 0.00 | 113.92 | 0.26 | 438.38 | 113.63 | 0.26 | 1.90 | 10863.00 | 97.79 | 295.21 | 302.07 |
| login | 40 | 4.07 | 287.64 | 297.53 | 755.56 | 0.00 | 113.92 | 0.26 | 438.42 | 113.90 | 0.00 | 2.92 | 22659.00 | 98.93 | 297.24 | 300.09 |
| login | 80 | 4.07 | 289.85 | 306.98 | 779.11 | 0.00 | 114.86 | 0.29 | 438.42 | 114.73 | 0.00 | 5.33 | 46284.00 | 99.47 | 305.94 | 309.95 |
| mixed:login | 60 | 4.07 | 299.73 | 331.79 | 816.63 | 0.00 | 172.01 | 17.39 | 558.56 | 119.23 | 53.03 | 8.92 | 22623.00 | 98.93 | 323.73 | 338.41 |
| mixed:list | 60 | 186.93 | 4.42 | 12.42 | 22.45 | 0.00 | 172.01 | 17.39 | 558.56 | 119.23 | 53.03 | 8.92 | 0.00 | 0.00 | 10.46 | 13.60 |

## Nhận xét

So với mục tiêu trong `phase2-tasks.json`:

| Mục tiêu | Trước | Sau | Kết quả |
| --- | --- | --- | --- |
| Throughput đăng nhập thành công không giảm (40 VU) | 11.99 req/s | 4.07 req/s | Không đạt, giảm 66% |
| p99 của đăng nhập được nhận giảm rõ (40 VU) | 3351 ms | 756 ms | Đạt |
| Request bị từ chối nhận 429 trong vài ms (40 VU) | không có | p95 khoảng 2 ms | Đạt |
| p95 xem danh sách khi có tải đăng nhập giảm (`mixed`) | 36.89 ms | 12.42 ms | Đạt |

Ở ô `mixed`, p95 xem danh sách của ba lần chạy là 32.9 đến 40.2 ms khi chạy một tiến trình và 10.5 đến 13.6 ms khi qua nginx, hai khoảng không chồng nhau. Throughput xem danh sách tăng từ 162 lên 187 req/s, gần bằng lúc không có tải đăng nhập (190 req/s).

Từ 5 VU trở lên, đăng nhập đứng ở 4.07 req/s, đúng bằng giới hạn 4 r/s của nginx. `auth-api` lúc đó dùng khoảng 114% CPU, còn dư so với hai lõi được ghim, nên giới hạn tốc độ chặn trước khi hết CPU.

Lượt này không tách được phần đóng góp của việc chia tiến trình và của việc giới hạn tốc độ. Lượng băm bcrypt giảm còn khoảng một phần ba, và riêng điều đó cũng trả lại CPU cho endpoint khác.

Khi xem danh sách ở 100 VU, đi qua nginx chậm hơn: throughput từ 568 xuống 476 req/s, p95 từ 97 lên 140 ms. Ở 20 VU hai cách chạy gần như nhau.
