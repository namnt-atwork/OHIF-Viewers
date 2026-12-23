# Review Kết luận — Viewer State Persistence Plan

> Đối tượng review: `VIEWER_STATE_PERSISTENCE_PLAN.md`
> Cơ sở đối chiếu: code thực tế trong repo (đã đọc các file service/extension/route liên quan).
> Kết luận chung: **kế hoạch khả thi ở kiến trúc và Phase 0–3; cần sửa 4 điểm sai/không khả thi và theo dõi 5 rủi ro trước khi implement.**

---

## 1. Các điểm plan đã đúng (đã xác minh)

| Nội dung plan | Thực tế code | Kết luận |
|---|---|---|
| `onModeExit` chạy extension hook **trước** khi reset service | `ExtensionManager.ts:187-206` | Đúng |
| `onModeEnter` chạy **sau** khi reset service | `ExtensionManager.ts:151-180` | Đúng |
| Restore theo `VIEWPORTS_READY` (sau khi HP dựng xong grid) | `ViewportGrid.tsx:143-149` chỉ `publishViewportsReady()` khi `allReady && !sameLayoutHash` | Đúng |
| `viewportGridService.getState/setLayout/setDisplaySetsForViewports/setActiveViewportId` | `ViewportGridService.ts` | Đúng |
| Re-map bằng `displaySetService.getDisplaySetsForSeries` | `DisplaySetService.ts:559` | Đúng |
| `cornerstoneViewportService.getPresentations()` | `CornerstoneViewportService.ts:402` | Đúng |
| Restore presentation qua `IViewportBackend.setPositionPresentation/setLutPresentation` | `IViewportBackend.ts:164,177` (cả Next & Legacy backend) | Đúng |
| `addRawMeasurement(source, annotationType, data, toMeasurementSchema, ...)` | `MeasurementService.ts:397`; source lấy qua `measurementService.getSource('Cornerstone3DTools','0.1')` + `mappings` (giống `hydrateStructuredReport.ts:220-241`) | Đúng |
| `cineService.getState()` | `CineService.ts:25` | Đúng |
| `hangingProtocolService.getState()` → `{protocolId, stageIndex, stageId, activeStudyUID}` | `HangingProtocolService.ts:207` | Đúng |
| `toolGroupService.getActiveToolForViewport()` | `ToolGroupService.ts:140` | Đúng |
| Per-user scope qua `getUser()?.profile?.sub` | `userAuthenticationService.getUser()` có thật (`UserAuthenticationService.ts:39`) | Đúng |
| `idb@7` đã trong lockfile | `pnpm-lock.yaml:8911` → `idb@7.1.1` | Đúng (nhưng là transitive) |

---

## 2. Chỗ SAI (phải sửa trong plan trước khi code)

### 2.1. `getServicesModule.ts` KHÔNG tồn tại trong extension contract
- Plan viết `getServicesModule.ts` ở cả sơ đồ kiến trúc lẫn Phase 0.
- Thực tế: contract chỉ có `preRegistration` + `getHangingProtocolModule/getCommandsModule/...` (`ExtensionManager.ts:42-55`).
- Service được đăng ký qua `preRegistration` gọi `servicesManager.registerService(...)`:
  `extensions/cornerstone/src/index.tsx:231-239`.
- **Cách sửa:** bỏ `getServicesModule`, chuyển việc đăng ký `StatePersistenceService` vào `preRegistration` trong `index.tsx`.

### 2.2. Panel open/close + size KHÔNG thể phục hồi qua `panelService`
- `PanelService` chỉ lưu danh sách panel id theo vị trí: `getPanels/addPanel/reset` (`PanelService.tsx:99-181`), không có API cho trạng thái đóng/mở hay kích thước.
- Trạng thái đóng/mở + size nằm ở local state của `useResizablePanels`:
  `extensions/default/src/ViewerLayout/ResizablePanelsHook.tsx:48-57`
  (`leftPanelClosed`, `rightPanelClosed`, `leftPanelExpandedWidth`, ...).
- **Cách sửa:** loại "panel open/closed + sizes" khỏi Phase 4, hoặc thiết kế lại bằng một store riêng (đụng vào `useResizablePanels` — cần cân nhắc vì plan cam kết "no core changes").

### 2.3. Sync groups: `syncGroupService` không có `getState()`
- `SyncGroupService.ts` (extension cornerstone) không có phương thức `getState`.
- Trạng thái sync thực tế lưu ở:
  - zustand `useSynchronizersStore` (key theo viewport) — xem `CornerstoneViewportService.ts:384-394`;
  - `SynchronizerManager.getAllSynchronizers()`.
- **Cách sửa:** đổi nguồn dữ liệu Phase 4 từ `syncGroupService.getState()` sang `useSynchronizersStore` + `SynchronizerManager`.

### 2.4. `modeId` không được truyền vào extension `onModeEnter/onModeExit`
- Hook extension chỉ nhận `{servicesManager, commandsManager, hotkeysManager, extensionManager}` (`ExtensionManager.ts:168-178, 187-196`), không có mode.
- Không có mode service công khai (`CustomizationService._currentModeIds` là private, `CustomizationService.ts:158`).
- Plan dùng `modeId` trong storage key nhưng không nói lấy từ đâu.
- **Cách sửa:** chốt trong Phase 0 — ví dụ suy từ `window.location` + `appConfig.routes` (map `routeName` → `mode.id`), hoặc dùng `routeName` làm discriminator thay cho `mode.id`.

---

## 3. Chỗ KHÔNG KHẢ THI (nếu giữ nguyên thiết kế hiện tại)

- **Panel size/open:** không có API service → bất khả thi nếu không đụng core/ui-next. (Đã nêu ở 2.2)
- **`syncGroupService.getState()`:** API không tồn tại. (Đã nêu ở 2.3)
- **`getServicesModule`:** module không thuộc contract. (Đã nêu ở 2.1)

---

## 4. Rủi ro kỹ thuật (không phải lỗi cứng, cần theo dõi)

### 4.1. Schema grid lệch với `getState()` thực tế
- `getState()` trả `viewports` là **Map** (không phải array), `layout` là object lồng `{numRows, numCols, layoutType}`, còn `x/y/width/height` được truyền qua `layoutOptions` khi gọi `setLayout`, không lưu trực tiếp trên viewport object (`ViewportGridProvider.tsx:239-341`).
- Serializer phải xử lý Map→array và map đúng vị trí các field.

### 4.2. Re-entrancy của `VIEWPORTS_READY`
- `publishViewportsReady()` bắn mỗi lần `allReady && !sameLayoutHash`. Nếu layout phục hồi khác số row/col so với HP, `setLayout` gây thêm một chu kỳ ready → event bắn lại.
- Extension cần cờ **apply-once** (hoặc unsubscribe sau lần đầu) để tránh tự đè, và tránh đấu với subscription `PROTOCOL_CHANGED` vẫn hoạt động trong `ViewportGrid.tsx:129-140`.

### 4.3. Capture presentation lúc `onModeExit` có thể đọc viewport đã bị destroy
- `getPresentations()` đọc cornerstone viewport sống (`CornerstoneViewportService.ts:423-429`).
- Tại thời điểm extension `onModeExit` chạy, React đã bắt đầu unmount con (viewport) từ dưới lên → rủi ro viewport/rendering engine đã bị destroy.
- **Khuyến nghị:** đọc từ zustand store (`usePositionPresentationStore`/`useLutPresentationStore`) theo `presentationId` (vốn đã được `storePresentation()` duy trì), thay vì đọc live viewport.

### 4.4. `beforeunload` không đáng tin cho ghi async
- IndexedDB ghi bất đồng bộ; flush trong `beforeunload` không đảm bảo hoàn tất.
- **Khuyến nghị:** ghi debounce liên tục trong lúc tương tác (state đã được persist sẵn), đừng trông chờ flush cuối.

### 4.5. Phase 5 (segmentation) là greenfield thực sự
- `SegmentationService` không có `getState`/serialize/deserialize; dữ liệu nằm ở cache volume + `cstSegmentation.state`.
- Không có utility serialize sẵn → đây là phase rủi ro cao nhất. Plan đã đánh dấu "spike first" là đúng; contour (RT/SEG) nên thu hẹp scope ("where supported").

---

## 5. Việc cần làm TRƯỚC khi implement

1. Sửa plan: `getServicesModule` → `preRegistration`.
2. Loại "panel size/open" khỏi Phase 4 (hoặc thiết kế lại bằng store riêng).
3. Đổi nguồn dữ liệu sync groups sang `useSynchronizersStore` + `SynchronizerManager`.
4. Chốt cách lấy `modeId` trong Phase 0.
5. Bổ sung cờ apply-once cho restore (tránh re-entrancy) và đọc presentation từ zustand store thay vì live viewport.
6. Thêm `idb` làm dependency trực tiếp cho extension mới (hiện chỉ là transitive).
