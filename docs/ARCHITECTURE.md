# Kiến trúc bot đồng hành Minecraft

Bot đồng hành Minecraft Java (**1.8.8 – 1.21.11+**, hỗ trợ Vanilla, OptiFine, Sodium và Fabric) viết bằng **Node.js + mineflayer**. Về bản chất, hệ thống vận hành theo mô hình **3T (Controller – Sequencer – Deliberator)** kết hợp **cố vấn xác suất Jev**, **hàng đợi `inbox` làm kênh báo ngược lên trên (escalation)**, và **agent tự sửa code (auto-dev)** chạy song song.

---

## 1. Tổng quan chức năng

| Tầng | Vai trò | File chính |
|---|---|---|
| **Tầng 2 – Não chính** | Antigravity điều khiển qua MCP (14 công cụ `mc_*`). Đọc tin nhắn chủ gửi (`mc_get_inbox`), lập kế hoạch (`mc_plan_execute`) và chạy chuỗi bước. Có phần **auto-dev**: mở 1 tab Orchestrator tự sửa lỗi/thêm lệnh JS, chạy test rồi hot-reload. | [server.js](../src/mcp/server.js), [antigravity_bridge.js](../src/mcp/antigravity_bridge.js) |
| **Tầng 1 – Cố vấn phản ứng nhanh** | Jev (TypeSafe `/v1/systemone` hoặc OpenRouter `/api/alpha/decisions`) **không chat**. Dùng menu lựa chọn động có kiểm tra điều kiện thực thi & định giá sát thương/khoảng cách (`pickByDistribution`, `none_good`, circuit breaker), hỗ trợ chọn chiến thuật đánh, rút lui khi nguy hiểm, phân loại ý định kèm phát hiện câu cấm trong 1 call. | [llm.js](../src/llm.js), [executable_options.js](../src/executable_options.js) |
| **Tầng 0 – Phản xạ cục bộ** | Lệnh nhanh (`!stop`, `!wake`, `lại đây`…), đánh nhau & đồng bộ khiên `metadata[8]` + giơ khiên trước quái sắp bắn, bảo vệ thú/dân làng, sinh tồn 1.21+ (`componentMap` + `splash_potion`), `CompanionMovements` (cửa gỗ/Nether/khối tự đặt), nhận biết Sculk/Piglin/Hoglin, nhớ đàn thú, đào, chặt cây, cắt lông cừu, thuần hóa sói, nhân giống/đổi Piglin/giao dịch dân làng/phù phép, làm ruộng, nấu, chế tạo lô, xây schematic (gộp 2 nửa cửa/giường), `MotorHumanizer`. Không tốn LLM. | `src/commands.js`, `src/world_awareness.js`, `src/coop_mechanics.js`, `src/combat/`, `src/survival/`, `src/mining_farming.js`, `src/building/`, `src/humanizer.js` |

### Các logic cốt lõi

- **Điều phối việc có ưu tiên** ([tasks.js](../src/tasks.js)): 4 mức `SURVIVAL 95 > COMBAT 80 > PLAYER 60 > BACKGROUND 30`, hỗ trợ chen ngang, lưu snapshot để tạm dừng/chạy tiếp, tính điểm Utility AI và hủy xuyên suốt qua `AbortController`.
- **Máy trạng thái** ([state_machine.js](../src/session/state_machine.js)): `DISCONNECTED / DEAD / RETREATING / COMBAT / SLEEPING / BUSY / IDLE` xếp theo thứ tự ưu tiên để đồng bộ/hiển thị trạng thái.
- **Nhận thức thế giới & sửa lỗi Mineflayer** ([world_awareness.js](../src/world_awareness.js), [task_helpers.js](../src/session/task_helpers.js)): đồng bộ ghost-block bằng thao tác tay không khi server kéo giật vị trí (`forcedMove`), `CompanionMovements` mở/đi qua cửa gỗ (`useOne`/`doorway`) và không phá cửa, tắt parkour ở Nether, chặn bắc cầu ra hố dung nham/vực sâu, lưu `OwnBlockRegistry` (`markOwnPlacedBlock`) để tự phá khối đỡ do mình đặt, quét Sculk/Shrieker để tự đi rón rén, tuân thủ luật vàng/rương của Piglin & nấm xanh xua Hoglin ở Nether, nhớ đàn thú 30 phút (`AnimalSightingsTracker`), hỗ trợ cắt lông cừu, thuần hóa sói, nhân giống, đổi Piglin, giao dịch dân làng (`safeOpenVillager`) và phù phép (`src/coop_mechanics.js`).
- **Khóa kỷ nguyên thế giới (`worldEpoch`) & thực thi option (`/api/act`)**: tăng `worldEpoch` mỗi lần chết hoặc chuyển chiều không gian; `mc_plan_execute` (`/api/plan`) và `mc_command({ optionKey, expectedEpoch })` (`/api/act`) hỗ trợ `expectedEpoch` (trả `409 STALE_EPOCH` nếu trạng thái đã đổi) và tự kiểm kê chênh lệch túi đồ (`deltaInventory`) ghi lại vào `ActionLedger`.
- **Watchdog chống kẹt & chống lặp vòng** ([health_watchdog.js](../src/session/health_watchdog.js)): 3 nấc phục hồi khi đứng im (8s gỡ kẹt, 14s tìm đường lại, 24s hủy việc) + phát hiện di chuyển lặp vòng không tiến triển (`loopDetected` trong bán kính nhỏ ≥36s) + [ActionLedger](../src/action_ledger.js) khóa tạm hành động lỗi/zero-delta theo ô không gian 16 block, phát hiện vòng lặp suy đoán 90 giây (`checkSpellLoop` / alert `spell_loop`) + ghi nhận hố nước kẹt khi thực sự ngập đầu hoặc sắp ngạt (`recordWaterTrap` / `isWaterKeepOutCell`).
- **Tùy chọn khả thi có ràng buộc (`/api/options` & `/api/act`)** ([executable_options.js](../src/executable_options.js)): liệt kê các hành động/macro đủ điều kiện chạy ngay (gồm cả `breed_animals`, `enchant_gear`, lọc bỏ `gather_*` đã đạt mục tiêu trong `activePlan.targets` và 4 macro tích hợp trong [macro_runner.js](../src/skills/macro_runner.js)) để System 2 và cơ chế phục hồi chọn và kích hoạt trực tiếp qua `/api/act`.
- **Đánh giá mối đe dọa**: chấm điểm từng loại quái (warden 1000, creeper 900…). Khi giao tranh thì tạm dừng task, đánh xong thì tiếp tục.
- **Macro kỹ năng** ([macro_runner.js](../src/skills/macro_runner.js)): chạy chuỗi bước tuần tự; mỗi bước trả về `{ok, reason}` (vd `MISSING_TORCH`) để não trên lập kế hoạch bù.
- **Bộ nhớ SQLite tách theo thế giới** ([memory.js](../src/memory.js)): gồm 5 bảng (`kv_store`, `spatial_pois`, `chest_index`, `player_profiles`, `episodic_events`), kết hợp [scratchpad.js](../src/scratchpad.js) để nối tiếp việc dở sau khi crash.
- **Bảo mật chat**: tin nhắn gắn nhãn `OWNER_TRUSTED` hoặc `UNTRUSTED_PUBLIC_PLAYER` trước khi đưa lên LLM để chặn người lạ ra lệnh hoặc chèn prompt.

---

## 2. Ba tiến trình & giao tiếp

Trong thực tế vận hành, "não" là một client đứng ngoài gọi HTTP API vào bot, không phải một module nằm trong process của bot:

```text
 ┌──────────── Antigravity Desktop ─────────────┐
 │  Conversation "Minecraft Bot" (LLM)          │
 │     │ gọi tool mc_*                          │
 │     ▼                                        │
 │  [P3] MCP server  src/mcp/server.js (stdio)  │
 └─────┬────────────────────────────▲───────────┘
       │ HTTP GET/POST :3000         │ agentapi new-conversation / send-message
       ▼                             │
 ┌──────────────────────────┐   ┌────┴──────────────────────────────┐
 │ [P1] BOT  node index.js  │◄──┤ [P2] Sidecar AntigravityBridge     │
 │  mineflayer + loop 100ms │   │  poll /api/inbox mỗi 450ms         │
 │  HTTP API + inbox[100]   │   │  có tin chủ → đánh thức LLM         │
 └──────────────────────────┘   └───────────────────────────────────┘
```

- **P1 – Bot (`node src/index.js`)**: chứa toàn bộ cơ thể Mineflayer. Chạy vòng lặp 100ms và mở HTTP server ở cổng `3000` (`/api/state`, `/api/inbox`, `/api/plan`, `/api/command`…). Bot không nhúng LLM chính; nó chỉ ghi sự kiện vào hàng đợi **inbox** tối đa 100 mục ([session/index.js](../src/session/index.js#L186-L195)).
- **P2 – Sidecar (`AntigravityBridge`)**: poll `/api/inbox` mỗi 450ms ([antigravity_bridge.js](../src/mcp/antigravity_bridge.js#L767-L806)). Khi có tin nhắn chủ nhân hoặc cảnh báo, sidecar gọi CLI `agentapi` để bơm prompt (tin nhắn + snapshot trạng thái) vào conversation Antigravity; sau 45 lượt hoặc khi đổi phiên thế giới sẽ mở conversation mới.
- **P3 – MCP server (`src/mcp/server.js`)**: mỗi tool `mc_*` ánh xạ thành một HTTP request tới P1 (ví dụ `mc_plan_execute` → `POST /api/plan`).

---

## 3. Luồng xử lý một câu chat

Điểm vào là `bot.on('chat')` tại [event_dispatcher.js](../src/session/event_dispatcher.js#L142-L159):

1. Đẩy vào inbox qua `pushInbox({ role: 'OWNER_TRUSTED' | 'UNTRUSTED_PUBLIC_PLAYER' })`.
2. Gọi `handleCommand` ([chat_handler.js](../src/session/chat_handler.js#L105-L286)):
   - **Người lạ** → trả lời bằng câu mẫu rồi dừng.
   - **Chủ nhân** → chạy `router.route(message)` (regex/fuzzy trong `src/commands.js`) để ra `parsed.type`.
3. Rẽ nhánh theo kết quả phân tích:
   - **Lệnh khớp chính xác** (`lấy 16 gỗ`, `!stop`…) → `dispatchParsedCommand` → `tasks.run()` chạy ngay, đánh dấu `handledByBot = true`, **không gọi LLM**.
   - **Không hiểu / chào / xác nhận ngắn ("ok")** (hoặc lệnh fuzzy khi MCP đang online) → nhường Antigravity xử lý, đồng thời đặt **timer dự phòng** ([companion.js](../src/companion.js#L806-L860)):
     - Nếu MCP vừa poll trong 15s gần nhất: chờ **18s** (`mcpGraceMs`); ngược lại chờ **550ms** (`chatFallbackDelayMs`).
     - Hết giờ mà Antigravity chưa gọi API nào (`lastApiActionAt < receivedAt`) → bot tự trả lời bằng mẫu câu cục bộ.
4. **Phía Antigravity**: sidecar thấy tin → đánh thức LLM → LLM gọi `mc_plan_execute` → `onPlanExecute` ([dashboard_bridge.js](../src/session/dashboard_bridge.js#L504-L632)):
   - Chạy **tuần tự tối đa 10 bước**, mỗi bước thuộc loại `command | macro | smelt | say`.
   - Xong bước nào ghi `scratchpad` bước đó để phục hồi khi crash.
   - Hỏng ở bước nào trả về `{ failedStep, reason }` và đẩy `plan_failed` vào inbox để sidecar đánh thức LLM lập kế hoạch bù.

---

## 4. Vòng lặp 100ms

Trong [event_dispatcher.js](../src/session/event_dispatcher.js#L258-L597), mỗi tick 100ms thực thi tuần tự theo thứ tự ưu tiên cố định:

| Thứ tự | Việc thực thi | Ghi chú |
|---|---|---|
| 1 | `survival.handleHazards()` + `emergencyHeal()` | Dập lửa, thoát lava/ngạt/bụi dâu/`magma_block`/`powder_snow`, hồi máu khẩn |
| 2 | `combat.tick()` | Điều khiển chiến đấu; tự thức dậy ngay nếu đang ngủ mà có giao tranh |
| 3 | Kiểm tra nguy hiểm critical → đẩy alert `combat_danger`, gọi Jev `chooseSurvivalAction` | Jev có thể ra lệnh **hủy task** (`jev_abort`) |
| 4 | Watchdog kẹt & lặp vòng (`loopDetected`): nhảy (8s), lùi + repath (14s), hủy task (24s), ngắt vòng lặp vô ích (36s) | Chỉ chạy khi `!combat.busy && !survival.busy`; tự reset khi chuyển chiều không gian (`spawn`) |
| 5 | `stateMachine.sync()` | Chỉ cập nhật trạng thái hiển thị, **không điều khiển luồng** |
| 6 | Tác vụ chậm mỗi 1s: ăn, mặc giáp/`totem_of_undying`, vứt rác, nhặt đồ an toàn, `companion.tickIdle`, quét quặng hiếm, thu lò, tự về nhà | Phần lớn chỉ chạy khi `!combat.busy && !tasks.active`; đồng bộ `entitySleep`/`entityWake` cùng chủ |

Cơ chế "tầng trên đè tầng dưới" không dùng Behavior Tree mà dùng **cờ `busy` kết hợp thứ tự chạy**: khi `combat.busy` hoặc `survival.busy` bật, các khối phía sau tự bỏ qua.

---

## 5. Quyết định combat

Trong [combat/index.js](../src/combat/index.js#L154-L269), mỗi tick combat gồm 3 lớp quyết định:

1. **Phản xạ cứng (không hỏi ai)**: rơi cao thì đặt nước (`_emergencyWater`), creeper dưới 4.5 block thì giơ khiên hoặc chạy, ngạt nước thì thả mục tiêu, rút lui khi máu ≤ `retreatHealth`, gặp Warden hoặc bị vây (ngưỡng số quái theo giáp: 3, 6 hoặc 8 con).
2. **Hỏi Jev bất đồng bộ (`_triggerAsyncPlanner`)**: **không `await`**, chỉ kích hoạt khi tình huống phức tạp (≥ 2 quái, máu ≤ 12, hoặc có cung ở xa), giới hạn tần suất theo `jevIntervalMs`.
3. **Chọn hành động cho tick hiện tại**: nếu quyết định từ Jev còn mới (`≤ max(3000, jevInterval * 2)`) thì áp dụng; ngược lại dùng `_localReflexDecision`.

Jev không bao giờ chặn vòng lặp chính; kết quả của nó chỉ là gợi ý dùng cho các tick kế tiếp.

Việc tạm nhường task khi đánh nhau đi qua `combat.onBusyChange` → gọi `tasks.pause()` / `tasks.resume()` ([session/index.js](../src/session/index.js#L163-L170)). Code bên trong các task tự kiểm tra `isWorkPaused()` và lắng nghe `AbortSignal` để dừng giữa chừng.

---

## 6. TaskCoordinator

Bộ điều phối [tasks.js](../src/tasks.js) quản lý vòng đời tác vụ theo các quy tắc:

- **Tại một thời điểm chỉ có 1 task `active`.**
- Task mới có `priority` cao hơn sẽ chen ngang: gọi `onPause()` của task cũ để lấy `snapshot`, đẩy task cũ vào stack `suspended`, rồi chạy task mới.
- Khi task hiện tại xong: ưu tiên lấy lại task trong `suspended` trước; nếu stack rỗng mới chọn task trong `queue` có điểm utility cao nhất:
  `priority + min(maxUrgencyBonus, waitMs * urgencyWeight) - distanceWeight * log(1 + distance)`.
- `abort()` kích hoạt `AbortController.abort()` lan xuống mọi hàm bất đồng bộ (`gotoSafe`, `craftItem`, đào, xây…).

---

## 7. Escalation & Auto-dev

Tầng dưới không gọi LLM trực tiếp mà **đẩy sự kiện vào inbox** để sidecar hoặc `mc_wait_event` đọc rồi mới đánh thức Antigravity:

- **Các `alertType` / `kind` đẩy lên**: `combat_danger`, `jev_abort`, `stuck`, `spell_loop`, `rare_ore`, `low_durability`, `low_food`, `low_health`, `plan_failed`, `crash_recovery`, `death`, `kicked`.

### Luồng tự sửa code (Auto-dev)

1. Lỗi runtime bắt được trong `catch` của vòng lặp hoặc xử lý chat gọi `reportRuntimeBug` → đẩy vào inbox.
2. Sidecar xếp hàng tối đa 5 việc và bỏ trùng theo `signature` trong cửa sổ cooldown (10 phút mặc định mỗi signature, cùng cooldown tổng 3 phút giữa các batch).
3. Mở **duy nhất 1 tab Orchestrator** chạy model `gemini-4-carbon-high` ([antigravity_bridge.js](../src/mcp/antigravity_bridge.js#L603-L691)), yêu cầu sửa lỗi và kiểm chứng bằng `node scripts/check.js` và `node --test`.
4. Khi tab gọi `mc_open_dev_tab` với `action: "complete"` → bot hot-reload các module lệnh cục bộ → sidecar tự xóa tab tạm.

---

## 8. Đối chiếu kiến trúc thực tế

### So với kiến trúc 3T (Erann Gat)

| Tầng 3T | Chu kỳ thời gian | Thành phần thật trong bot |
|---|---|---|
| **Controller** (vòng kín phản xạ) | ~100ms | Loop trong `event_dispatcher`, `combat`, `survival/hazard_reflex`, `humanizer` |
| **Sequencer** (chuỗi kỹ năng, bắt lỗi) | Giây | `TaskCoordinator`, `MacroRunner`, `onPlanExecute`, `scratchpad`, lệnh khớp trực tiếp trong `commands.js` |
| **Deliberator** (lập kế hoạch) | Vài giây – vài chục giây | Antigravity giao tiếp qua sidecar, MCP và HTTP |

> **Lưu ý về "Tầng 1" trong README**: README mô tả Jev là "Tầng 1", nhưng trong code Jev **không phải một tầng độc lập**. Nó là một **cố vấn xác suất** được gọi bất đồng bộ từ bên trong Controller (chọn chiến thuật đánh) và tại điểm giao Controller–Sequencer (quyết định hủy task). Nếu tắt Jev, bot vẫn chạy đủ cả 3 tầng 3T với phản xạ cục bộ.

### So với các mẫu kiến trúc & nghiên cứu ngoài thực tế

| Thành phần trong bot | Tương đồng ngoài thực tế |
|---|---|
| 3 tầng: lập kế hoạch / điều phối chuỗi / phản xạ | **3T / ATLANTIS** (kiến trúc 3 tầng kinh điển trong robotics) |
| Phản xạ khẩn đè việc thấp hơn (sinh tồn > combat > việc chủ) | **Subsumption Architecture** (Rodney Brooks) |
| Antigravity (suy luận chậm) vs Jev (phản xạ xác suất nhanh) | **Dual-process theory** (System 2 / System 1 – Kahneman) |
| Điểm utility + chen ngang theo ưu tiên | **Utility AI** trong game AI (The Sims, F.E.A.R.) |
| LLM gọi tool qua MCP, chạy macro, đọc lỗi rồi lập kế hoạch bù | **ReAct / Tool-use Agent**, gần với **Mindcraft** (mineflayer + LLM) và **Voyager** (thư viện skill, tự kiểm chứng) |
| Bộ nhớ `episodic_events` + `player_profiles` | **Generative Agents** (Stanford – mô hình trí nhớ sự kiện & xã hội) |
| Tự mở tab sửa lỗi, chạy test và hot-reload | **SWE-agent / Self-healing system** |
| Watchdog 3 nấc, oscillation guard & ActionLedger | **Supervisor / Watchdog + Progress Ledger** (kiểu Erlang/OTP hoặc ROS) |

---

## 9. Hướng phát triển & rủi ro

### Tiến hóa theo lịch sử git

`MVP MCP` → `chống race condition` → `combat chiến thuật, nấu bất đồng bộ, macro` → `tái cấu trúc 3 tầng lấy Antigravity làm não chính` → `MotorHumanizer` → `watchdog 3 nấc` → `tự chủ khi rảnh, e4mc, Fabric` → `lọc đồ thông minh, tab Orchestrator tự xóa` → `hot-reload 0-downtime & tự vá lỗi` → `ActionLedger, /api/options giới hạn hành động, Jev dual-provider & tăng cường phản xạ sinh tồn` → `chuẩn hóa 1.21+ components, CompanionMovements, đồng bộ khiên server, co-op mở rộng, /api/act & SpellLoop`.

Xu hướng chính là **đẩy suy luận nặng ra LLM ngoài, giới hạn không gian hành động ở tầng điều phối, và giữ phản xạ sinh tồn an toàn ở local**.

### Các điểm cần lưu ý khi mở rộng

- **Phình to & kết dính qua `ctx`**: [companion.js](../src/companion.js) (~1.8k dòng), `equipment.js` và `mining_farming.js` (>1k dòng) đang giữ nhiều trách nhiệm; object `ctx` chứa mọi dependency khiến các module dính chặt vào nhau.
- **Thư viện macro**: hiện có 4 macro tích hợp (`prepare_caving_kit`, `deposit_mining_loot`, `bootstrap_stone_tools`, `secure_food_supply`) cùng endpoint `/api/options`. Bước tiếp theo là cho Antigravity tự tạo, kiểm chứng và lưu macro mới kèm điều kiện tiền/hậu vào SQLite.
- **Rủi ro của auto-dev**: sửa thẳng vào `src/` và hot-reload trực tiếp có thể gây hỏng runtime dù unit test pass; nên tách git branch tạm hoặc thêm cơ chế auto-rollback khi crash sau reload. (Log `auto_dev.log` đã được tách khỏi môi trường unit test để tránh ghi nhiễm bản ghi giả.)
- **Phụ thuộc dịch vụ ngoài**: Deliberator cần Antigravity Desktop đang chạy; Jev cần `TYPESAFE_API_KEY` hoặc `OPENROUTER_API_KEY`. Có thể nâng cấp fallback cục bộ bằng một hàm utility nhẹ để bot hoạt động hoàn chỉnh khi offline.
- **Thiếu tầng lập kế hoạch có cấu trúc cục bộ**: kế hoạch hiện là danh sách bước tuyến tính (tối đa 10 bước). Nâng cấp lên **HTN** hoặc **GOAP** ở Tầng 0 sẽ giúp bot tự giải quyết nhiều chuỗi điều kiện tiên quyết hơn mà không cần gọi lên LLM.
