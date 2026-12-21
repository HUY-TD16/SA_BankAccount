# Giao thức đo trước và sau

Mục tiêu: một con số "sau" chỉ có nghĩa khi đặt cạnh con số "trước" đo cùng cách. File này định nghĩa "cùng cách".

## Cố định

- Phần cứng: Kaggle Notebook CPU, không GPU (Intel Xeon 2.20 GHz, 4 vCPU, 30 GB RAM). Ghi lại `lscpu` và `free -g` vào log mỗi lần chạy, nếu Kaggle cấp máy khác thì chạy lại.
- Phần mềm: Node 24, PostgreSQL 15, k6 cùng bản với baseline. Ghi phiên bản thật vào log.
- Cấu hình app: `NODE_ENV=production`, `BCRYPT_ROUNDS=12`, `UV_THREADPOOL_SIZE=4`. Task nào muốn đổi một trong các giá trị này phải nói rõ trong ADR và đo lại cả "trước" với giá trị mới.
- Cách chạy: app, Postgres và k6 trên cùng notebook, như pha 1.
- Dữ liệu: reset trước mỗi lượt, fixture theo `test/performance/protocol-v2.json` (pha 1 dùng `protocol.json`).
- Mỗi ô (kịch bản x số VU) chạy 3 lần, 60 giây, có 10 giây làm nóng riêng. Báo cáo trung vị của 3 lần, kèm min và max để thấy độ dao động.

## Protocol v2

Giữ nguyên ba kịch bản của pha 1 để nối được với số cũ, thêm:

| Kịch bản | Mô tả | VU |
| --- | --- | --- |
| `debit` | như pha 1, mọi VU rút trên một tài khoản | 1, 5, 20, 50 |
| `debit_spread` | mỗi VU rút trên một tài khoản riêng trong 20 tài khoản | 5, 20 |
| `transfer` | chuyển 1 VND giữa hai tài khoản ngẫu nhiên, mỗi request một `Idempotency-Key` mới | 5, 20, 50 |
| `list` | như pha 1 | 1, 5, 20, 50, 100 |
| `login` | như pha 1 | 1, 5, 20, 40, 80 |
| `mixed` | một nhóm VU đăng nhập liên tục, nhóm khác xem danh sách; đo riêng độ trễ từng nhóm | 40 login + 20 list |

Hiện thực ở `test/performance/protocol-v2.json` (`id` là `sa-bank-phase2-kaggle-v2`) và `test/performance/kaggle-load.js`. Không sửa `protocol.json` của v1, để còn tái lập được số pha 1.

- `transfer` chọn ngẫu nhiên nguồn và đích khác nhau trong 20 tài khoản, mỗi lần 1 VND.
- `mixed` chạy hai scenario k6 cùng lúc. Bảng kết quả có hai dòng `mixed:login` và `mixed:list`, cột `vus` ghi tổng 60.
- CPU Postgres (`pg_cpu_avg_pct`) là tổng CPU của postmaster và các backend, đo mỗi giây như CPU app.

## Lưu ý với notebook

- Ô đầu notebook ghim `REPO_URL` (đang là repo gốc HUY-TD16) và `COMMIT`. Đổi sang fork của nhóm và SHA cần đo. Notebook tự kiểm `rev-parse HEAD` khớp `COMMIT`.
- Notebook đọc `test/performance/kaggle-load.js` và file protocol từ repo đã checkout, không giữ bản sao. Đổi kịch bản thì sửa file trong repo, rồi đo lại bằng SHA mới.
- Chạy nền không cần giữ trình duyệt: tạo notebook Kaggle một ô với lệnh ở đầu `test/performance/kaggle_batch.py`, bật Internet, bấm Save Version, chọn Save & Run All. Output có `executed-<mode>-<sha>.ipynb` và file zip kết quả.
- Chạy offline (tài khoản Kaggle không bật được Internet): `test/performance/build-offline-bundle.sh <sha> <thư mục>` đóng gói Node, k6, PostgreSQL, psutil, source và `node_modules` bản Linux. Upload thư mục đó thành dataset (`kaggle datasets create -p <thư mục>`, hoặc `kaggle datasets version` cho SHA mới), gắn vào kernel tắt Internet, rồi chạy `kaggle_batch.py` trong dataset. Notebook tự nhận dataset qua `repo.bundle`.
- Offline khác lúc có Internet ở ba chỗ, phải ghi trong báo cáo: PostgreSQL 15.19 là bản dựng sẵn của `@embedded-postgres/linux-x64` thay cho gói PGDG; migration áp bằng chính các file `prisma/migrations/*/migration.sql` thay cho `prisma migrate deploy`; psutil lấy bản có sẵn trên Kaggle nếu khác bản trong dataset (ghi trong `environment.json`). Trước và sau phải cùng một cách chạy.
- `WORKLOADS` ở ô đầu chọn chạy một phần kịch bản, ví dụ `['debit', 'login', 'mixed']`.
- Notebook mới chỉ chạy protocol v2. Muốn tái lập số pha 1 thì dùng notebook ở commit `e83d991`.

### Topology nginx (P2-03)

Đặt `TOPOLOGY = 'nginx'` ở cell 2, hoặc chạy batch offline:
`!python /kaggle/input/<dataset>/kaggle_batch.py <sha> full null nginx`.
Dataset phải được tạo lại bằng `build-offline-bundle.sh` của SHA này để có source nginx 1.27.5 chính thức và SHA256 trong manifest. Chạy `smoke` trước; giữ `single` (mặc định) để tái lập baseline. Kết quả nginx có hậu tố `-nginx`, ví dụ `summary-full-nginx.md` và `executed-full-nginx-<sha7>.ipynb`.

Notebook build nginx bằng compiler/make có sẵn, không dùng Docker hay apt khi offline. PCRE2 10.45 (mã nguồn chính thức, trong dataset) được biên dịch kèm, nên `return 429` và `error_page` chạy đúng như cấu hình repo; chỉ tắt gzip. Đây là khác biệt so với image `nginx:1.27-alpine`. Conf đã sinh và phiên bản thực được lưu trong output.

`auth-api` chạy cổng 3001, `UV_THREADPOOL_SIZE=2`, `taskset -c 0,1`: ghim **hai lõi logic**, khác quota `cpus: "1.5"` của compose và không dành riêng hai lõi đó. `core-api` chạy cổng 3002, pool 4 như baseline, không ghim CPU; nginx nhận cổng 3000. Mọi VU cùng IP `127.0.0.1`, nên rate limit theo IP trở thành giới hạn đăng nhập **toàn cục**. Notebook đọc `rate` và `burst` từ `nginx/nginx.conf` của commit được đo. Các độ lệch này được ghi trong `environment.json.topology`.

CPU app là tổng hai process Node; `auth_cpu`, `core_cpu`, `nginx_cpu` (master và workers) ghi riêng, đơn vị %. Login 429 có `error.code=TOO_MANY_REQUESTS` được đếm vào `operation_shed`/`shed_duration`, loại khỏi lỗi và latency được nhận; bảng/report thêm số và tỉ lệ shed khi có. Req/s là số request thành công mỗi giây. Fixture đợi hết burst rồi đăng nhập đúng một lần qua nginx; đối soát giữ nguyên.

## Bắt buộc sau mỗi lượt có ghi tiền

- Số dư cuối = số dư đầu trừ tổng tiền của các request 201.
- Số dòng sổ cái mới = số request 201 (chuyển khoản là 2 dòng mỗi request).
- Không có số dư âm.
- Tổng số dư toàn hệ thống không đổi sau `transfer`.

Lượt nào trượt đối soát thì bỏ cả lượt, không lấy số hiệu năng của nó.

## Ghi kết quả

- Commit SHA đã đo, id protocol, ngày chạy, link notebook Kaggle.
- File zip đầy đủ để ở output Kaggle hoặc GitHub Release, không commit vào repo.
- Bảng trung vị vào `docs/performance/`, mỗi đợt một file: `phase2-baseline.md`, sau đó `phase2-<task>.md`.
- Trong `phase2-tasks.json`, `evidence` của task trỏ tới file bảng và link notebook.

## Không được làm

- So số đo máy cá nhân với số Kaggle.
- Chọn lần chạy đẹp nhất trong 3 lần.
- Đổi kịch bản giữa "trước" và "sau".
- Điền số khi chưa chạy. Ô nào chưa đo thì ghi "chưa đo" và lý do.
