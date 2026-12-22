# 0002. Cách ly tải đăng nhập (Login Load Isolation) bằng Nginx Routing và Rate Limiting

* **Trạng thái (Status):** Chấp nhận
* **Người viết:** Hải; Đạt cập nhật giới hạn thật, kết quả đo và đánh đổi
* **Người duyệt:** Đạt, 22/12/2026 (tự duyệt, chưa có review độc lập)
* **Công nghệ liên quan:** Node.js `24.22.0`, PostgreSQL `15.19`, Bcrypt (cost `12`), JWT, Prisma, Nginx, Docker Compose

---

## 1. Bối cảnh & Vấn đề (Context)

Hệ thống hiện tại được thiết kế theo kiến trúc nguyên khối phân tầng (**Clean Architecture**) gồm các lớp:
* **Presentation:** Controllers & DTOs
* **Application:** Use Cases & Ports
* **Domain:** Entities & Money Value Object
* **Infrastructure Adapters:** Prisma, Bcrypt, JWT giao tiếp với cơ sở dữ liệu PostgreSQL

Hiện tại, toàn bộ các API (từ xác thực đăng nhập đến truy vấn số dư, chuyển tiền) đều được phục vụ trên cùng một tiến trình Node.js duy nhất.

### Kết quả đo lường hiệu năng thực tế
Khi tiến hành kiểm thử chịu tải bằng **Grafana k6 v1.3.0** trên môi trường Kaggle Notebook (*Intel Xeon 2.20 GHz, 4 vCPUs logic, 30 GB RAM, cấu hình production, `Bcrypt cost = 12`, `UV_THREADPOOL_SIZE = 4`*), luồng `POST /login` bộc lộ đặc tính tiêu tốn tài nguyên tính toán rất nặng (**CPU-bound**):

| Kịch bản kiểm thử | Tải đồng thời | Throughput (Req/s) | p50 (ms) | p95 (ms) | p99 (ms) | Mức tải CPU API |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Đăng nhập (`/login`) | 1 VU | 2.50 | 297.08 | 309.99 | 321.65 | 74.18% |
| Đăng nhập (`/login`) | 5 VU | 10.86 | 352.83 | 388.96 | 422.55 | 369.32% |
| Đăng nhập (`/login`) | 20 VU | 11.34 | 1,649.11 | 1,736.08 | 1,783.00 | 388.99% |

### Phân tích nguyên nhân kỹ thuật
* Thuật toán băm **Bcrypt (cost 12)** tiêu tốn khoảng $\sim 300\text{ ms}$ CPU cho mỗi yêu cầu và thực thi bất đồng bộ thông qua **libuv thread pool** (mặc định giới hạn 4 luồng tương ứng với 4 vCPUs).
* Khi tải đạt ngưỡng $20\text{ VU}$, toàn bộ 4 vCPUs bị bão hòa hoàn toàn ($\sim 389\%$), thông lượng chạm trần ở mức $\sim 11.34\text{ req/s}$ và độ trễ trung vị ($p_{50}$) tăng gấp $5.5$ lần (từ $297.08\text{ ms}$ lên $1,649.11\text{ ms}$).
* **Rủi ro hệ thống:** Nếu tiếp tục chạy chung tiến trình, một đợt tăng đột biến lượng đăng nhập (hoặc tấn công dò mật khẩu / Brute-force) sẽ chiếm trọn CPU và làm cạn kiệt *libuv thread pool*, gây nghẽn dây chuyền (**cascading failure**) sang các nghiệp vụ tài chính lõi như chuyển tiền và kiểm tra số dư.

---

## 2. Các phương án xem xét

| Phương án | Mô tả | Đánh giá & Kết luận |
| :--- | :--- | :--- |
| **Phương án 1:** Tách thành Microservice xác thực độc lập | Tách riêng module Auth sang một repository/service mới hoàn toàn với pipeline và codebase riêng biệt. | **Loại bỏ:** Tốn nhiều thời gian tái cấu trúc mã nguồn (refactoring), phát sinh độ phức tạp về quản lý đa kho mã nguồn, vượt quá phạm vi và quỹ thời gian của bài tập lớn. |
| **Phương án 2:** Nginx Routing + Tách cụm Container + Rate Limiting | Giữ nguyên mã nguồn Monolith, triển khai thành 2 cụm container tách biệt tài nguyên phần cứng (CPU limit) và dùng Nginx định tuyến đường dẫn `/login` kết hợp giới hạn tốc độ truy cập. | **Được chọn:** Đạt được mục tiêu cách ly tài nguyên ở tầng hạ tầng (Infrastructure) mà không phải thay đổi logic nghiệp vụ hay kiến trúc mã nguồn. |
| **Phương án 3:** Rate Limit trong code ứng dụng trên 1 container duy nhất | Sử dụng thư viện middleware giới hạn request (ví dụ `express-rate-limit`) ngay bên trong tiến trình Node.js hiện tại. | **Loại bỏ:** Các request bị từ chối vẫn phải đi qua tầng mạng và Event Loop của Node.js; đồng thời chưa giải quyết được bài toán tách biệt quota CPU vật lý giữa luồng đăng nhập và luồng giao dịch. |

---

## 3. Quyết định kiến trúc

Nhóm quyết định áp dụng **Phương án 2** với thiết kế triển khai gồm **4 thành phần kỹ thuật cốt lõi**:

1. **Phân tách cụm container chạy (Runtime & Resource Isolation):**
   Dùng chung một Docker image, chạy thành 2 service trong `docker-compose.yml`:
   * `auth-api`: xử lý đăng nhập, giới hạn `cpus: "1.5"` và `UV_THREADPOOL_SIZE=2`.
   * `core-api`: xử lý mọi việc còn lại, không giới hạn CPU.

2. **Định tuyến tại lớp biên (Reverse Proxy Routing):**
   **Nginx** là cổng duy nhất nhận request từ client và Swagger UI:
   * `/api/v1/auth/login` sang `auth-api`. Nest coi `/login/` và `/LOGIN` là cùng một route, nên Nginx khớp bằng biểu thức không phân biệt hoa thường và cho phép dấu `/` cuối. Nếu chỉ khớp chính xác, hai cách viết đó đi vào `core-api` và không bị giới hạn.
   * Các đường dẫn còn lại sang `core-api`, gồm cả `/api/v1/auth/register`.

3. **Giới hạn tốc độ tại tầng biên (Edge Rate Limiting):**
   Mỗi IP được **4 lần đăng nhập mỗi giây**, dồn thêm tối đa 5 (`rate=4r/s`, `burst=5 nodelay`). Mỗi lần băm tốn gần 0.3 giây CPU nên 1.5 vCPU chịu được khoảng 5 lần mỗi giây; 4 r/s nằm dưới trần đó. Vượt mức thì Nginx trả ngay **`429 TOO_MANY_REQUESTS`** kèm `Retry-After: 1`, cùng định dạng lỗi với API, có `meta.requestId` khớp header `X-Request-Id`.

4. **Chia sẻ trạng thái tối thiểu (Stateless Shared-Nothing Execution):**
   Cả hai cụm `auth-api` và `core-api` kết nối chung tới cơ sở dữ liệu **PostgreSQL** và sử dụng chung khóa bí mật **`JWT_ACCESS_SECRET`**. Cơ chế này cho phép token do `auth-api` ký phát được `core-api` xác thực hoàn toàn không trạng thái (*stateless*) mà không cần gọi API chéo qua lại giữa hai cụm.

---

## 4. Hệ quả & Đánh đổi (Consequences)

### Kết quả đo
Trước và sau đo trong cùng một phiên Kaggle ngày 10/12/2026, trung vị của 3 lần chạy. Bảng đầy đủ: [phase2-p2-03.md](../../performance/phase2-p2-03.md).

| Mục tiêu | Trước | Sau | Kết quả |
| :--- | :---: | :---: | :--- |
| p95 xem danh sách khi có 40 VU đăng nhập | 36.89 ms | 12.42 ms | Đạt |
| p99 của đăng nhập được nhận, 40 VU | 3351 ms | 756 ms | Đạt |
| Request bị từ chối nhận `429` trong vài ms | không có | p95 khoảng 2 ms | Đạt |
| Đăng nhập thành công mỗi giây không giảm, 40 VU | 11.99 | 4.07 | **Không đạt, giảm 66%** |

### Quyết định về mục tiêu không đạt
Chấp nhận số đăng nhập thành công mỗi giây giảm. Muốn giữ mức 12 lần mỗi giây phải dùng gần hết 4 vCPU cho bcrypt, tức là bỏ việc chừa CPU cho giao dịch. Với hệ thống ngân hàng, nhóm ưu tiên xem số dư và chuyển tiền không bị chậm khi có đợt đăng nhập dồn dập. Hạ `BCRYPT_ROUNDS` không phải là lựa chọn vì làm yếu bảo mật.

Nếu cần nhiều đăng nhập hơn: cấp thêm CPU cho `auth-api` rồi tăng `rate` theo, và đo lại.

### Tích cực (Pros)
* **Đăng nhập dồn dập ít ảnh hưởng tới phần còn lại:** p95 xem danh sách giảm khoảng 3 lần khi có tải đăng nhập. Số đo chưa tách được phần nào nhờ chia tiến trình, phần nào nhờ giới hạn tốc độ. Hai cụm vẫn chung máy và chung PostgreSQL, nên đây không phải cách ly hoàn toàn.
* **Không phải sửa code nghiệp vụ:** Các lớp Use Case và Adapter giữ nguyên; chỉ thêm `nginx.conf` và sửa `docker-compose.yml`.
* **Chặn tải thừa từ ngoài:** Ở 80 VU đăng nhập, Nginx dùng khoảng 5% một vCPU để từ chối 99% request.

### Tiêu cực & Đánh đổi (Cons)
* **Tăng nhẹ mức tiêu thụ bộ nhớ (RAM):** Việc vận hành 2 tiến trình Node.js độc lập thay vì 1 tiến trình làm tăng mức sử dụng RAM cơ bản (khoảng $+80\text{–}150\text{ MB}$). Tuy nhiên, mức tăng này hoàn toàn nằm trong khả năng đáp ứng của môi trường kiểm thử (30 GB RAM) cũng như máy tính cá nhân thông thường.
* **Tăng nhẹ độ phức tạp vận hành:** Nhóm phát triển cần cấu hình, quản lý và kiểm thử bổ sung file cấu hình `nginx.conf` cùng các tham số `limit_req` khi triển khai môi trường demo.
* **Đăng nhập thành công mỗi giây giảm 66%** ở tải cao, như trên.
* **Giới hạn tính theo IP:** Nhiều người chung một IP (văn phòng, NAT) phải chia nhau 4 lần mỗi giây. Ngược lại, nhiều IP cùng đăng nhập vẫn có thể làm đầy hàng chờ của `auth-api`.
* **Thêm chi phí khi tải cao:** Xem danh sách ở 100 VU giảm từ 568 xuống 476 req/s; ở 20 VU gần như không đổi.
* **Chỉ có tác dụng khi đi qua Nginx:** Chạy app trực tiếp thì không có giới hạn đăng nhập.

---

## 5. Tài liệu tham chiếu triển khai (Implementation Artifacts)
* `docker-compose.yml`: Định nghĩa 2 service `auth-api`, `core-api` cùng cấu hình giới hạn CPU và container `nginx`.
* `nginx/nginx.conf`: Cấu hình `upstream`, `location` cho đăng nhập, `limit_req_zone` và chuyển tiếp header chuẩn (`X-Real-IP`, `X-Forwarded-For`).
* `test/e2e/login-isolation.e2e.cjs`: Chạy hai tiến trình app sau Nginx dùng chính `nginx/nginx.conf`, kiểm tra định tuyến, token dùng chung, `429` và ba cách viết đường dẫn đăng nhập.
