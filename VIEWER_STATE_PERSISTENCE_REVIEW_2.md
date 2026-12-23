# Review 2 — Viewer State Persistence Plan (sau khi sửa)

> Đối tượng review: `VIEWER_STATE_PERSISTENCE_PLAN.md` (bản đã sửa lần 1)
> File review cũ (đã giữ nguyên): `VIEWER_STATE_PERSISTENCE_REVIEW.md`
> Kết luận: các sửa lần 1 phần lớn đã đúng code; còn **1 lỗi premise nghiêm trọng** trong mitigation presentation và **1 rủi ro hệ thống** về thứ tự `onModeExit` chưa được xử lý đúng.

---

## 1. Các sửa lần 1 đã ĐÚNG (xác minh lại)

| Điểm đã sửa | Thực tế code | Kết luận |
|---|---|---|
| Bỏ `getServicesModule`, đăng ký service qua `preRegistration` | `extensions/cornerstone/src/index.tsx:231-239` dùng `servicesManager.registerService(...)` | Đúng |
| Panel open/close + size defer khỏi MVP | `PanelService` chỉ có `getPanels/addPanel/reset` (`PanelService.tsx:99-181`); state nằm ở `ResizablePanelsHook.tsx:48-57` | Đúng |
| Sync qua `SynchronizerManager.getAllSynchronizers()` + `useSynchronizersStore` | `SyncGroupService` không có `getState()`; store sync ở `useSynchronizersStore` (xem `CornerstoneViewportService.ts:384-394`) | Đúng |
| modeId qua URL `routeName` | `buildModeRoutes.tsx:45,68`: path = `/{routeName}/{dataSourceName}` và `/{routeName}` | Đúng |
| `getState().viewports` là `Map`, `layout` lồng, `x/y/width/height` nằm trên viewport object | `ViewportGridProvider.tsx:306-311` (`Object.assign(viewport, {width,height,x,y})`) | Đúng |
| Thêm `idb` làm direct dependency | `pnpm-lock.yaml:8911` chỉ có transitive `idb@7.1.1` | Đúng |

---

## 2. Lỗi NGHIÊM TRỌNG còn sót: premise sai trong mitigation presentation

**Vị trí plan:** §7 bảng rủi ro, dòng 335:

> *"Read from `usePositionPresentationStore`/`useLutPresentationStore` (keyed by `presentationId`); still populated because extension `onModeExit` runs before cornerstone's **service** `onModeExit` clears them."*

**Sai ở 3 chỗ:**

1. Store presentation KHÔNG bị xóa bởi **service** `onModeExit`. Nó bị xóa trong **extension `onModeExit` của cornerstone**:
   `extensions/cornerstone/src/index.tsx:214-216`:
   ```ts
   useLutPresentationStore.getState().clearLutPresentationStore();
   usePositionPresentationStore.getState().clearPositionPresentationStore();
   useSynchronizersStore.getState().clearSynchronizersStore();
   ```
2. `CornerstoneViewportService` **không có** `onModeExit` (grep toàn file không thấy). Nên không tồn tại "cornerstone's service onModeExit clears them".
3. Cả hai (cornerstone và save-state) đều là **extension `onModeExit` hook**, chạy theo thứ tự `registeredExtensionIds` (`ExtensionManager.ts:187-196`) — tức **thứ tự đăng ký**, KHÔNG phải thứ tự "extension trước service".

**Hệ quả:** dù có đọc từ zustand store, capture vẫn có thể ra **state rỗng** nếu cornerstone `onModeExit` chạy trước save-state.

---

## 3. Rủi ro hệ thống: thứ tự `onModeExit` giữa các extension

### 3.1. Cơ chế đăng ký & thứ tự
- Extensions đăng ký **toàn cục** tại `appInit.js:135` theo `[...defaultExtensions, ...appConfig.extensions]`.
- `defaultExtensions` sinh từ `pluginImports` (đọc `pluginConfig.json`) — cornerstone nằm ở đây, vị trí đầu danh sách.
- Nếu `@ohif/extension-save-state` được **append vào cuối** `pluginConfig.json`, thì thứ tự `registeredExtensionIds` sẽ là: `cornerstone → ... → save-state`.
- `ExtensionManager.onModeExit()` lặp `registeredExtensionIds` theo đúng thứ tự đó (`ExtensionManager.ts:187-196`) → **cornerstone `onModeExit` chạy trước**, xóa state, rồi save-state mới capture.

### 3.2. State BỊ ẢNH HƯỞNG (bị cornerstone extension `onModeExit` dọn — `index.tsx:192-224`)
| Domain | Dòng dọn | Trạng thái khi save-state capture |
|---|---|---|
| Presentation stores (position/lut) | `index.tsx:214-215` | Bị xóa → capture rỗng |
| Synchronizers store | `index.tsx:216` | Bị xóa → capture rỗng |
| Cine (playing) | `index.tsx:210` (`setIsCineEnabled(false)`) | Bị reset → mất trạng thái playing |
| Segmentation | `index.tsx:223` (`removeAllSegmentations()`) | Bị xóa → capture rỗng |

### 3.3. State AN TOÀN (reset trong **service** `onModeExit`, chạy *sau* mọi extension hook — `ExtensionManager.ts:200-206`)
| Domain | Cơ chế reset |
|---|---|
| Viewport grid | `ViewportGridProvider` set `onModeExit: reset` (service impl) |
| Tool groups / active tool | `ToolGroupService.onModeExit()` → `this.destroy()` (`ToolGroupService.ts:86-88`) |
| Panel | `PanelService.onModeExit()` → `this.reset()` (`PanelService.tsx:179-181`) |
| HP stage | `HangingProtocolService` service reset |

> Đây là lý do bản plan gốc đúng cho **grid** (service reset) nhưng lại sai cho **presentation/sync/cine/segmentation** (extension teardown).

---

## 4. Khuyến nghị sửa

1. **Sửa lại text mitigation dòng 335** — bỏ premise "service onModeExit clears them", thay bằng mô tả đúng: store bị xóa bởi cornerstone **extension** `onModeExit`, thứ tự giữa 2 extension phụ thuộc thứ tự đăng ký.

2. **Chuyển cơ chế capture chính sang "capture liên tục debounced" trong lúc tương tác** (subscribe pub-sub events + zustand store thay đổi), thay vì neo capture vào `onModeExit`. Snapshot cuối đã persist sẵn trước khi mode exit; `onModeExit` chỉ là flush best-effort. Cách này khớp locked decision "auto-save debounced" và triệt tiêu rủi ro thứ tự.

3. Nếu vẫn muốn capture tại `onModeExit`: **đăng ký save-state TRƯỚC cornerstone** trong `pluginConfig.json` (mong manh, phụ thuộc thứ tự config — không khuyến khích).

4. Nên ghi rõ vào plan: "state bị cornerstone extension `onModeExit` dọn (presentation/sync/cine/segmentation) PHẢI được capture liên tục, không thể tin cậy capture tại `onModeExit`".

---

## 5. Ghi chú nhỏ (không chặn)

- **§5 ví dụ record `grid`** vẫn để `numRows/numCols/layoutType` phẳng + `viewports` array, trong khi §7 đã mô tả đúng `layout` lồng + `viewports` là `Map`. Nên đồng bộ lại ví dụ §5: thêm `layout: {numRows,numCols,layoutType}`, ghi chú Map→array, và bổ sung `isHangingProtocolLayout`.
- **§4 giả định "routeName unique per mode"** — đúng trong thực tế OHIF, nhưng nên ghi rõ hai mode dùng chung `routeName` sẽ collide key (cần kiểm tra khi thêm mode mới).
- **Cine state** cần làm rõ nguồn capture: nếu dùng `cineService.getState()` tại `onModeExit` thì bị ảnh hưởng bởi mục 3.2; nên capture cine liên tục giống presentation.

---

## 6. Tóm tắt

Bản plan sau sửa đã chuẩn hóa gần hết các lỗi ban đầu. Điểm còn thiếu sót duy nhất nhưng nghiêm trọng là **hiểu sai cơ chế reset presentation store** và **chưa nhận diện rủi ro thứ tự `onModeExit` giữa các extension**. Khắc phục bằng cách chuyển capture sang mô hình "capture liên tục debounced" là đủ để plan trở nên khả thi và an toàn cho Phase 0–6.
