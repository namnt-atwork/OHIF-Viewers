# Review 3 — Phase 0 implementation (commit `055dcdb356` "phase 0")

> Đối tượng review: commit Phase 0 trên nhánh `feat/save-state-extension` (so với `fd0a9d6813`).
> Cơ sở đối chiếu: code thực tế của extension `extensions/save-state/` + các core service liên quan.
> Kết luận chung: **skeleton + spike Phase 0 đạt yêu cầu kiến trúc; 21/21 unit test pass. Ba lỗi
> đã xử lý (bổ sung test orchestrator, chuyển debug browser sang Edge, fix `modeId` không ổn định
> lúc `onModeExit`); còn 3 ghi chú cần chuyển sang Phase 1.**

---

## 1. Đã đúng (xác minh với code)

| Hạng mục | Thực tế | Kết luận |
|---|---|---|
| Đăng ký service qua `preRegistration` (không dùng `getServicesModule`) | `index.tsx:18-20` gọi `servicesManager.registerService(StatePersistenceService.REGISTRATION)` | Đúng |
| `id` = package name (runtime descriptor contract) | `src/id.ts` derive từ `package.json.name` | Đúng (plan ghi `id.js`, thực tế là `id.ts` — sync lại doc) |
| `idb@7` là direct dependency | `package.json:50` + `pnpm-lock.yaml` (specifier `7.1.1`) | Đúng |
| `IndexedDbAdapter` round-trip object + `Uint8Array` | `IndexedDbAdapter.ts` dùng `openDB`/`put`/`get`/`delete`/`getKeys`/`clear`; `storage.test.ts` pass | Đúng |
| `resolveScope()` sub → preferred_username → `''` | `resolveScope.ts` + `resolve.test.ts` pass | Đúng |
| `resolveModeId()` = URL `routeName` (cache lúc `onModeEnter`) | `resolveModeId.ts` + `resolve.test.ts` pass; cache trong `StatePersistenceService.onModeEnter()` | Đúng |
| `captureRegistry` register/unregister/capture/restore | `captureRegistry.ts` + test pass | Đúng |
| Grid spike: capture `getState()`, restore qua `setLayout` + `findOrCreateViewport` theo `positionId` | `grid.ts` + `grid.test.ts` pass | Đúng |
| Restore apply-once (chống re-entrancy `VIEWPORTS_READY`) | `index.tsx:30-45` cờ `restored` + unsubscribe | Đúng |
| Fail-open khi restore lỗi / no-op khi không có study | `StatePersistenceService.ts:83-126` | Đúng |
| `PubSubService` import từ `@ohif/core` | export tại `platform/core/src/index.ts:33,144` | Đúng |

## 2. Lỗi đã xử lý

### 2.1. (Đã xử lý) `StatePersistenceService` chưa có unit test
- Đã thêm `extensions/save-state/src/__tests__/StatePersistenceService.test.ts` với mock
  `servicesManager` + `storageAdapter` in-memory.
- Bao phủ: `resolveScope()`, `buildKey()` (định dạng + sort StudyInstanceUID), `capture()`/`restore()`
  no-op khi không có study, round-trip capture→restore (grid + registry module), và `clear()`.

### 2.2. (Đã xử lý) Debug browser hardcode Coc Coc
- `.vscode/launch.json` đã chuyển từ `"type": "chrome"` + `runtimeExecutable` trỏ tới Coc Coc
  sang `"type": "msedge"` (không còn hardcode path máy riêng).

### 2.3. (Đã xử lý) `modeId` không ổn định giữa capture và restore
- **Triệu chứng:** DB ghi đúng `numRows:2/numCols:2` nhưng mở lại vẫn 1×1.
- **Nguyên nhân:** `resolveModeId()` đọc `window.location.pathname` trực tiếp. Lúc `onModeExit`
  (capture) URL đã đổi về worklist `/` → `modeId = ''`; lúc `onModeEnter` (restore) URL là
  `/viewer/...` → `modeId = 'viewer'`. Hai key khác nhau → `restore()` không tìm thấy record.
- **Fix:** cache `modeId` trong `StatePersistenceService.onModeEnter()` (được services manager gọi
  khi URL còn là route của mode), rồi `capture()`/`restore()` đều dùng giá trị cache.

## 3. Ghi chú cần chuyển sang Phase 1 (không chặn Phase 0)

### 3.1. `activeViewportId` trong spike chưa exact
- `restoreGrid` truyền thẳng `grid.activeViewportId` (id phiên cũ, ngẫu nhiên) vào `setLayout`.
- `findOrCreateViewport` tái sử dụng viewport HP-built có `viewportId` khác → `activeViewportId` cũ có thể trỏ vào viewport không tồn tại.
- **Phase 1:** re-map active viewport theo `positionId` (đồng bộ với cơ chế `findOrCreateViewport` đang dùng).

### 3.2. `findOrCreateViewport` trả `{}` cho position không khớp
- Nếu layout lưu có nhiều position hơn HP build, position thừa thành viewport rỗng (mất display set).
- Đây là hệ quả đã biết: re-map display set theo `SeriesInstanceUID` là việc của Phase 1 (plan §1).

### 3.3. Coverage báo 0%
- `jest.config.js` của extension kế thừa `collectCoverageFrom` của base (`src/**/*.{js,jsx}`, không có `ts/tsx`) → file TS không được tính.
- **Fix (tùy chọn):** thêm `collectCoverageFrom: ['<rootDir>/src/**/*.{ts,tsx}', ...]` nếu cần con số coverage.

### 3.4. `resolveModeId()` trả `''` ở path gốc / không có `window`
- Đã khắc phục trường hợp `onModeExit` (mục 2.3): `modeId` được cache lúc `onModeEnter`.
- Còn 1 edge case: nếu một mode có `routeName` nằm ở path gốc `/` thì `modeId` vẫn là `''` (hai
  mode như vậy sẽ collide key). Trong OHIF thực tế route luôn là `/{routeName}/...` nên hiếm gặp;
  theo dõi khi thêm mode mới.

## 4. Kiểm chứng

- `pnpm --filter @ohif/extension-save-state run test:unit:ci` → **Test Suites: 5 passed, 21 tests passed**.
- Root `pnpm run test:unit:ci` dùng `pnpm -r run test:unit:ci` nên test của extension sẽ chạy trong CI.

## 5. Tóm tắt

Phase 0 hoàn thành phần kiến trúc nền tảng: skeleton extension, storage adapter, registry, utils,
grid spike, và unit test cho toàn bộ (leaf + orchestrator). Ba lỗi đã đóng: test orchestrator,
debug browser Edge, và bug `modeId` không ổn định (cache lúc `onModeEnter`). Còn 3 ghi chú cần
chuyển sang Phase 1: active viewport chưa exact, display-set re-mapping (findOrCreateViewport trả
`{}` cho position không khớp), và coverage 0% (`collectCoverageFrom` chưa tính `.ts/.tsx`).
