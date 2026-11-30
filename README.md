# Bot đồng hành Minecraft (Java 1.8.8 – 1.21.11+, Auto-LAN / e4mc / Fabric) — Kiến trúc Antigravity + Jev

Bot kết nối vào thế giới LAN / `e4mc` / Server Minecraft Java (**1.8.8 → 1.21.11+**, hỗ trợ Vanilla, OptiFine, Sodium và **Fabric Registry Sync**) theo kiến trúc **3 tầng mô phỏng não người**:

- **Tầng 2 — Não chính (System 2): Antigravity qua MCP (`src/mcp/server.js`)**
  Nhận yêu cầu ngôn ngữ tự nhiên từ chủ nhân qua `mc_get_inbox` (kèm snapshot trạng thái, rương, đồ quanh bot, tùy chọn khả thi `/api/options` & lịch sử chat để phản hồi **1 lượt** nhanh nhất), lập kế hoạch, chia việc tuần tự bằng `mc_plan_execute` / `mc_run_macro` / `mc_command` (hỗ trợ cả `optionKey` + `expectedEpoch` gọi qua `POST /api/act`), và tự xử lý chuỗi bước bù đắp khi gặp `task_failed`.
  Khi thật sự cần thêm lệnh JS cục bộ hoặc tự vá lỗi runtime của bot, Antigravity (và bộ bắt lỗi nội bộ) xếp hàng vào **duy nhất 1 tab `Orchestrator / Gemini 4 Carbon High`** chạy lần lượt từng việc, có cooldown 3 phút và **tự xóa tab tạm sau khi sửa & test pass**.
- **Tầng 1 — Hỗ trợ phản ứng nhanh (System 1): Jev (`TYPESAFE_API_KEY` hoặc `OPENROUTER_API_KEY`, `src/llm.js`)**
  Không dùng LLM chat tự do; Jev chọn quyết định xác suất cực nhanh (`chooseCombat`, `chooseSurvivalAction`, `chooseRecoveryAction`, `classifyIntentAndProhibition`) từ danh sách tùy chọn đã kiểm tra điều kiện thực thi (`src/executable_options.js`), có tính trao đổi sát thương, phân phối xác suất `pickByDistribution`, nhánh `none_good`, phát hiện vòng lặp suy đoán 90 giây (`SpellLoop`) và circuit breaker 3 lần lỗi.
- **Tầng 0 — Phản xạ & Tự chủ sinh tồn cục bộ (`src/commands.js`, `src/equipment.js`, `src/humanizer.js`, `src/world_awareness.js`, `src/coop_mechanics.js`, `src/combat/`, `src/survival/`, `src/mining_farming.js`, `src/building/`, `src/smelting.js`)**
  Phản xạ tức thì lệnh chuẩn / khẩn cấp (`!stop`, `đứng đây`, `lại đây`, `!wake`), `MotorHumanizer` (xoay đầu mượt, đi thẳng không khựng, combat strafe + W-tap), đọc đúng Data Components Minecraft **1.21+** (`componentMap` của thuốc/bùa lợi `splash_potion` ném xuống chân & phù phép vũ khí/giáp), đồng bộ trạng thái giơ khiên từ server (`metadata[8]`), cảnh báo khiên sắp gãy (`<= 18` độ bền) & phản xạ giơ khiên trước khi quái bắn (`skeleton`, `pillager`, `blaze`, `ghast`…), tránh chém lan/bắn cung trúng thú cưng & dân làng, đồng bộ ghost-block khi server kéo giật vị trí (`e4mc`), `CompanionMovements` sửa lỗi cửa gỗ pathfinder (`useOne`/`doorway` + không phá cửa), khóa parkour ở Nether, chắn bắc cầu qua dung nham/vực sâu và nhớ khối tự đặt (`OwnBlockRegistry`), dập lửa/lava, thoát khối nguy hiểm (`magma_block`, `campfire`, `sweet_berry_bush`, `powder_snow`, cát/sỏi ngạt thở) và ghi nhớ né/lấp hố nước kẹt thực sự, tự đi rón rén vùng Deep Dark (`sculk_shrieker`), né đào vàng/mở rương trước mặt Piglin và nhận biết Hoglin bị nấm xanh xua đuổi, đồng bộ ngủ/thức dậy cùng chủ, ưu tiên **Totem of Undying** off-hand + giữ táo vàng, ghi nhớ đàn thú (`AnimalSightingsTracker`), cắt lông cừu lấy len không giết (`cắt lông cừu`), thuần hóa chó sói (`thuần hóa sói`), **nhân giống gia súc**, **đổi đồ Piglin an toàn (kiểm tra giáp vàng)**, **giao dịch dân làng an toàn (bọc crash 1.21+)**, **phù phép trang bị**, gom công thức chế tạo theo lô (`planBatchCraftDependencies`), chống lặp vòng theo ô không gian ([ActionLedger](src/action_ledger.js)), lọc đồ thông minh (**Giữ** nâng cấp & luôn nhặt sắt, **Dừng nhặt** thêm kim cương khi đủ `64`, không nhặt đồ vào dung nham/quanh chủ), nấu luyện bất đồng bộ và xây schematic (tự gộp 2 nửa cửa/giường tránh đặt lặp).

Yêu cầu **Node.js >= 22.5** (khuyến nghị Node 24 LTS, dùng built-in `node:sqlite`).

---

## Cấu hình & API Key

Chỉ cần **tối đa 1 key tùy chọn** cho Jev:

- Đặt `TYPESAFE_API_KEY` (khuyến nghị, TypeSafe System 1) **hoặc** `OPENROUTER_API_KEY` (nếu dùng OpenRouter `provider: "openrouter"` trong `config.json`) trong `.env` (xem [.env.example](.env.example)) hoặc `~/.dsh/.credentials.yaml`.
- Nếu chưa đặt API key nào, bot vẫn chạy đầy đủ mọi chức năng với Antigravity MCP + phản xạ chiến đấu & sinh tồn cục bộ.

---

## Cách chạy

### Chạy trực tiếp (Windows / Linux / macOS)

1. Mở sẵn **Antigravity Desktop** (đã cài sẵn plugin **Minecraft Bot Companion** / `minecraft-bot-plugin` với sidecar **Minecraft Bot Bridge** tự chạy nền).
2. Copy `config.example.json` thành `config.json` (mặc định bật `"version": "auto"` và `"autoDiscoverLan": true`).
3. (Tuỳ chọn) Copy `.env.example` thành `.env` và điền `TYPESAFE_API_KEY` (hoặc `OPENROUTER_API_KEY`).
4. Khởi động bot trước hoặc sau khi mở game đều được:
   - Windows: chạy `run.bat` (hỗ trợ tự dò cổng LAN hoặc gõ domain `*.e4mc.link` thẳng vào CMD)
   - Linux / macOS: chạy `./run.sh` (hoặc `sh run.sh`)
   - Chạy thủ công / kết nối `e4mc`: `node src/index.js --port <cổng>` hoặc `node src/index.js --e4mc <domain.e4mc.link> [--auth microsoft]` / kiểm tra hệ thống: `node src/index.js --doctor`
5. Vào thế giới Minecraft bất kỳ (`1.8.8` → `1.21.11+`, Vanilla / OptiFine / Sodium / **Fabric** có đồng bộ **Fabric Registry Sync**) → Esc → **Mở cho mạng LAN / Open to LAN** (hoặc gửi domain `e4mc`) — bot tự bắt kết nối, tự nhận diện phiên bản, tách SQLite memory theo từng thế giới (`data/worlds/`) và tự đánh thức Antigravity khi bạn chat.

### Chạy bằng Docker Compose

```sh
cp config.example.json config.json
docker compose up -d --build
```

Dashboard mặc định mở tại `http://127.0.0.1:3000`.

### Kiểm tra cú pháp & Test (Windows PowerShell)

```powershell
node scripts/check.js
node --test
```

*(Nếu dùng macOS/Linux có thể chạy `npm run check` / `npm test`; trên Windows PowerShell chặn `npm.ps1` nên gọi thẳng `node`.)*

---

## Điều khiển trực tiếp bằng Antigravity (MCP Server)

Bot cung cấp Stdio MCP Server tại `src/mcp/server.js`:

1. Đảm bảo `dashboard.enabled: true` trong `config.json` (mặc định bật tại `http://127.0.0.1:3000`).
2. Đăng ký server `minecraft-bot` trong `~/.gemini/config/mcp_config.json` trỏ tới `node src/mcp/server.js` với `BOT_API_URL=http://127.0.0.1:3000` (nếu đặt `DASHBOARD_TOKEN`, truyền thêm `BOT_API_TOKEN`).
3. **14 công cụ MCP:**
   - Quan sát & nhận lệnh: `mc_get_state`, `mc_get_nearby`, `mc_get_inbox`, `mc_wait_event`
   - Lập kế hoạch & thực thi: `mc_plan_execute`, `mc_run_macro` (4 macro sẵn: `prepare_caving_kit`, `deposit_mining_loot`, `bootstrap_stone_tools`, `secure_food_supply`), `mc_command`, `mc_smelt`, `mc_scratchpad`
   - Tương tác, tự sửa & quản trị: `mc_say`, `mc_inventory`, `mc_control`, `mc_connect`, `mc_open_dev_tab` (`open` / `complete`)

---

## Lệnh nhanh trực tiếp trong game (Tier 0 — không tốn LLM)

- **Khẩn cấp / Di chuyển:** `!stop` (`đứng đây`), `!come` (`lại đây`), `!home` (`về nhà`), `!follow` (`theo tôi`, `tt`), `!wake` (`thức dậy`, `dậy đi`)
- **Tọa độ & điểm đánh dấu:** `đi tới 100 64 -50`, `lưu điểm mỏ`, `đi tới mỏ`, `danh sách điểm`
- **Nhà & đồ:** `đây là nhà`, `đây là rương`, `cất đồ`, `xem rương`, `lấy từ rương <sl> <đồ>`, `ngủ`, `thức dậy`, `nhặt đồ chết`
- **Thu thập, chế tạo, nông trại & co-op:** `lấy 16 gỗ`, `chế tạo 1 cuốc sắt`, `nung 8 sắt`, `đào hầm 16`, `làm ruộng`, `cắt lông cừu`, `thuần hóa sói`, `nhân giống [con]`, `đổi đồ piglin [sl]`, `giao dịch dân làng [tên]`, `phù phép [đồ]`, `farm enderman [sl]`, `bật tự farm` / `tắt tự farm`, `đưa tôi 10 bánh mì` (khi nhắn lượng ước lượng như `chặt ít gỗ` / `chặt in ít gỗ` bot sẽ hỏi lại số lượng, chặt hết cả cây và giao đủ `>= số lượng`)
- **Trang bị & xây dựng:** `trang bị`, `trạng thái`, `ăn`, `dọn túi`, `tắt đánh` / `bật đánh`, `dọn mặt bằng <file>`, `xây <file> [0|90|180|270]` → `xác nhận` / `hủy`

Mọi câu chat tự nhiên, chào hỏi hoặc yêu cầu phức tạp sẽ đi thẳng vào `mc_get_inbox` (gắn nhãn `OWNER_TRUSTED` / `UNTRUSTED_PUBLIC_PLAYER`) để Antigravity xử lý và phân công.
