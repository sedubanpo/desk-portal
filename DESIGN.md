# Desk Portal Design System

## Portal navigation and workspaces — 2026-12-20

The inventory workspace in `docs/supplies-workspace.css` is the visual reference. Define shared `--studio-*` colours in `docs/desk-palette.css`. The portal, read-only calendar and training form each load that file. The last stylesheet sets spacing and shared controls. Use blue for actions, navy for the active view and pastels for compact summaries. Preserve the status colours of shifts, calendar events, payments and refunds. Let controls wrap to the space left by the sidebar and live feed.

Keep the existing navigation elements and permission checks when changing the sidebar. The shared notice dialog reads the ticker's data and leaves acknowledgement to the journal. Filter resets keep the selected month and template name inputs intact.

Run `node scripts/test-desk-studio.cjs` at the repository root with Chrome and Playwright installed. Set `LUCIDE_PATH` and `CHART_PATH` to local copies of the Lucide and Chart.js browser bundles loaded by the portal. Set `PORTAL_QA_DIR` to an existing directory for optional screenshots. The test intercepts network requests and uses synthetic staff, shifts and receipts.

Keep the blue and white S consistent across the sidebar, sign-in and loading screens, and favicon. The office artwork lives in `docs/assets/office-stations.svg` and `office-skyline.svg`. Leave worker names, task details and actions in HTML. On narrow screens each room can be selected individually. Check all five monthly insight views, including opening and closing a worker’s calendar.

## Tuition addition — 2026-09-13

`docs/workspace.css` sets the shared blue and neutral colours. `docs/tuition-import.css` reuses its `--ds-*` tokens for the tuition delta. Student tiles reuse shared gender assets, with an explicit neutral person fallback; schools reuse `sharedIconAssets` school keys and a school-building fallback. Do not infer gender. Recent receipts span the briefing grid and display receipt/refund labels with tabular amounts; white table rows and existing status text replace whole-row yellow/green fills. Import dialog has a 1120px maximum width, 16px minimum side clearance, a bounded independently scrolling preview table, and two named menu states. Actor initials are decorative avatars beside authenticated actor names. No new animation or brand color is introduced.

## Atmosphere / Signature

Desk Portal is a dense operations console for academy front-desk work. It should feel calm, exact, and fast to scan: white working surfaces, restrained indigo command color, compact controls, clear numeric hierarchy, and border-led depth instead of decorative effects.

## Color

- `--ds-bg-app` `#F7F8FC`: application background.
- `--ds-bg-panel` `#FFFFFF`: primary working surface.
- `--ds-bg-subtle` `#F5F6FB`: quiet secondary surface.
- `--ds-bg-warm` `#FAF9F5`: low-alert shared work surface.
- `--ds-fg` `#293449`: main text.
- `--ds-fg-soft` `#48556B`: dense body text.
- `--ds-muted` `#5E6B80`: secondary text.
- `--ds-primary` `#4F5FC4`: primary action and active state.
- `--ds-primary-strong` `#3D4BA4`: selected navigation state.
- `--ds-on-primary` `#FFFFFF`: text on primary actions.
- `--ds-border` `#E3E7EF`: default hairline.
- `--ds-border-soft` `#EEF0F5`: quiet separators.
- `--ds-ring` `rgba(79, 95, 196, 0.18)`: focus ring.
- `--ds-danger` `#B91C1C`: destructive emphasis.
- `--ds-danger-bg` `#FFF1F2`: destructive quiet surface.
- `--ds-warning` `#C2410C`: warning text.
- `--ds-warning-bg` `#FFF7ED`: warning surface.
- `--ds-blue` `#2563EB`: informational accent.
- `--ds-dim-strong` `#334155`: unavailable schedule surface top.
- `--ds-dim-deep` `#1F2937`: unavailable schedule surface bottom.

## Typography

- Font stack: `"Pretendard", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`.
- Page title: 22-25px, weight 650, line-height 1.2, letter-spacing 0.
- Section title: 16-18px, weight 650, line-height 1.3, letter-spacing 0.
- Dense label: 11-13px, weight 600-650, line-height 1.25.
- Body: 13-14px, weight 400-550, line-height 1.45-1.6.
- Numeric cells: tabular numerals, weight 600-650.

## Spacing

Base unit is 4px.

- `--space-1` 4px, `--space-2` 8px, `--space-3` 12px, `--space-4` 16px, `--space-5` 20px, `--space-6` 24px.
- Dense control gap: 6-8px.
- Panel padding: 12-18px.
- Table cell padding: 8-12px.

## Components

- Buttons: inline-flex, centered icon and label, 38-44px minimum height for tool buttons, 8px radius, no text clipping. Primary uses `--ds-primary`; ghost uses white surface and `--ds-border`.
- Amount correction: the editable amount cell retains its existing semantic surface and reveals a pencil on hover/focus. Its modal uses the 8px control radius, `--ds-bg-subtle` calculation summary, and `--ds-bg-warm` audit note. `안내금액` and `순수납액` are editable; `미납액` remains derived.
- Inline amount edit: editable amounts read as table text, not standalone cards. Label and tabular amount stay together without wrapping, while an 11px pencil occupies a fixed trailing slot inside the 40px hit area. Hover/focus uses `--ds-bg-subtle` and `--ds-ring` without lift or panel shadow.
- Icon choice controls: payment and contact methods use a compact grid of 40px minimum-height buttons with Lucide icons, 8px radius, `--ds-border`, and a `--ds-primary` selected state. Labels remain visible beside icons and the native hidden input remains the form value authority.
- Previous payment method: the student identity line may show one 24px icon action beside the name. It uses `--ds-bg-subtle`, `--ds-muted`, and a tooltip; it is informational and does not use a pill silhouette.
- Contact timestamps: table timestamps use `M/D(요일) HH:mm`, tabular numerals, and local Korean time. Empty values remain `-`.
- Tuition table density: the last-contact column stays at 136px, editable amount columns preserve a one-line numeric value, and body copy uses the dense 600-650 weight range for consistent scanning.
- Tuition row visibility: each student identity line may expose one 28px `eye-off` action for reversible monthly hiding. The table header owns the compact hidden-count toggle; revealed hidden rows use the existing subtle surface and remain restorable without changing payment history.
- Tuition payment metadata: the payment form keeps card company as a short optional text field beside approval metadata. Daily briefing treats `결제링크` as its own route while preserving card company as supporting record detail.
- Tuition workbook export: the selected month exports as one workbook with a summary, a student reconciliation sheet, and a transaction ledger. The toolbar command stays compact; workbook amounts use numeric cells, transaction signs are translated into received/refunded columns, and the student sheet exposes both internal and Access comparison differences.
- Tuition message settings: template management uses a single modal working surface with an unframed list and editor. Student names are injected as a fixed prefix and are not stored inside the editable template body.
- Payment deletion: recent-payment rows use a compact trash icon with a tooltip. Deletion opens a focused confirmation modal that shows the selected payment facts, requires a reason, and uses the semantic danger color only for the irreversible command.
- Segmented controls: same height across items, active state uses quiet indigo surface, inactive state remains white.
- Cards: 8-12px radius, `--ds-border`, white or subtle surface, no nested decorative card effect.
- Tables: sticky header when scrollable, tabular numerals, amount cells use right or compact block alignment, horizontal overflow only inside the table wrapper.
- Each supply has one row with current stock, safety and maximum quantities, a gauge and increment/decrement controls. Use the same names, building icons and colors in the scope buttons, table and edit dialog. Use forest green for 1관, blue for 2관(4층) and amber for 3관(2동).
- Pair each inventory status with text. Show the number of affected locations as 1곳 부족 or 1곳 품절 to distinguish a count from a building number.
- Supply search is the primary inventory lookup control. It uses the primary border, a visible focus ring, and a concrete light placeholder such as `예: A4, 종이컵, 프린터 토너`.
- Favorite items sort before status priority and Korean item name. The star action is compact and persistent; a `즐겨찾기만` filter may narrow the matrix without changing the default favorite-first order.
- Quantity changes append a bounded audit trail with item, branch, signed quantity, resulting quantity, local date/time, and authenticated changer. History stays collapsed by default and opens as a full-width table directly below its item row; show the latest 20 entries in the UI while retaining up to 50 in stored data.
- The inventory table header stays sticky. At narrow widths, stack locations within each item and show their names beside the counts.
- Start purchase requests with an editable item name and link. Offer stock matches and previous entries as suggestions. Keep the message preview near the form, with optional selection from the stock list below.
- Teacher payroll workspace: the page header owns monthly analysis and lock actions; filters sit in one 8px operational toolbar; the five primary metrics share one bordered strip with separators instead of five floating cards. The expected-pay metric uses a quiet green emphasis, and all dynamic amounts use tabular numerals.
- Payroll monthly analysis: the modal uses four compact KPI cards, one combined monthly chart, and one sticky-axis table. Revenue is labelled `인정 순매출(정산 기준)`, teacher expense is labelled `규칙 적용 예상 강사비`, and the difference is labelled `강사비 차감 잔여액`, never profit. A warm note discloses that other operating expenses are excluded.
- Report schedule cards: time block gets fixed readable width, worker detail gets remaining width, unavailable workers use low-saturation dim treatment.
- Daily journal counts: the page-level unresolved count is owned by the all-assignee carryover query. It displays `확인 중` until that single query settles and must never publish a partial quick-scan count.
- Daily journal worker tabs: `전체` owns the full-width assignment ledger, `업무 관리자` owns unresolved follow-up plus notice/assignment/routine management, and a named worker owns quick input, that worker's queue, records, and report.
- Daily journal shared work: shared work is the primary notice ledger below attendance. Each row exposes task, recorder, acknowledgement ratio, and latest update in aligned columns; one explicitly selected row may open for details and acknowledgements, and its state persists across polling renders.
- Daily journal utility metrics: record counts, unresolved totals, report-ready counts, sync state, and manual refresh do not occupy a dedicated card row. Automatic sync remains the system behavior; shared work receives the first operational surface.
- Asset ledger: category and product share the primary identity cell with a Lucide category icon. Branch, location, staff identity, status, note, and compact icon actions stay aligned in a dense table. Registration is a narrow working pane, and the ledger owns search plus branch and status filters.
- Purchase workspace: replenishment candidates render as a single selectable ledger with inventory context and inline request quantity. Selection uses a quiet green row state rather than full warning cards. The request composer remains visible beside the candidate list on wide screens and follows it on narrow screens.
- Daily journal manager: unresolved ownership and follow-up stay visible in the left pane while the right pane switches among shared work, direct assignment, and routine templates. Assignee filters use 40px controls and count badges use tabular numerals.
- Assignment ledger: the ledger takes the full working width, keeps a sticky table header inside its own scroll region, wraps long task and follow-up text, and reserves a stable 40px save action so columns do not shift.

## Motion

Only transform, opacity, and filter. Hover lift is 1px maximum. Durations stay between 120ms and 180ms. Reduced motion may remove lift effects.

## Depth

Depth is border-led. Use one soft operational shadow only for panels that float above a scrolled surface: `0 10px 24px rgba(15,23,42,0.035)`.

## Control Tokens

- `--ds-control-height` `40px`, `--ds-control-radius` `8px`.
- `--ds-shadow-panel` `0 10px 24px rgba(15,23,42,0.035)`.

## Workspace structure — September 2026

`docs/workspace.css`, loaded after legacy styles, is the presentation authority. Use a light 220px sidebar with six desk workflows and two settlement destinations. Daily journal is the user-confirmed landing screen. Keep contextual roster/help in native disclosure and activity collapsed in document flow. At narrow widths navigation stays visible above content. Do not add decorative left accent borders or inset stripes. Preserve semantic status colors and red negative / blue positive payment values.

## Daily journal and login

The login screen uses the shared portal palette and the local blue and white S mark. Daily journal uses a full-width content-first textarea, horizontal types/templates, and compact report/save footer. DOM follows visual reading order. Clock-in/out controls are 44px high; login inputs and submit 50px. Preserve all disabled states, handlers and semantic financial colors. Use readable dark blue on pale blue, with no dark left accent stripes.

## Daily workbench columns

At desktop width, equal left/right columns: staff selector (four buttons per row; seven staff/utility buttons span two rows) and composer on the left; unresolved queue, records, and collapsible live widget on the right. Under 1000px stack columns. Today roster is visible beneath sidebar navigation, separate from help disclosure. Carryover dates remain plain metadata. Personal queue statuses use compact, text-labelled semantic badges and the explicitly saved progress value. Brand logo uses a green tint.

Daily details: roster gauges represent scheduled hours/10 (cap100%, resident excluded); live feed opens by default. Attendance actions follow date navigation, status and errors remain beneath heading. Type buttons use icons and distinct readable hues. Queue identity, carryover date and bold title share a wrapping horizontal line.

## Daily journal rails and management modes (2026-09-08)
The activity feed is a fixed right-hand folder panel on desktop (over 1100px), with a reserved content gutter and a narrow collapsed tab. At smaller widths it returns to document flow. Date navigation and attendance actions align together at the right of the heading. Overview uses the full workbench width; manager mode puts its editor left and unresolved work right, stacking on smaller screens. Personal mode retains its two-column writing/review layout. Queue identities retain role avatars and use larger bold text; navigation labels are bold with consistent icon spacing. No business-state or persistence behavior changes.

## Shared student gender identities (2026-09-09)
Student names use students.gender (male/female) and the current sharedIconAssets lookupKey student-gender:male/female imageUrl. Icons are 1.1em capped at20px, with .28em spacing, aligned to the name baseline; no badge background. Unselected/unknown/ambiguous identities omit icons. Assets and student gender updates refresh mounted names through authenticated Firestore subscriptions; logout clears subscriptions and data. Text fields, sorting, exports and message templates retain plain names.

## Payroll controls (2026-09-09)
Five compact subject buttons use distinct muted colors and line icons; repeated selection clears the subject filter. Existing native select models remain authoritative behind custom month/teacher/detail pickers, with searchable teacher lists, Escape/arrow-key support and outside-click dismissal. Salary actions use the shared blue palette. Attendance colors retain semantic labels and add symbols. Detail rows use stronger typography; editable won amounts display grouped digits but persist numeric values, rejecting malformed input. No salary formulas change.

## Payroll calendar and time detail (2026-09-09)
The existing workspace CSS remains authoritative. Calendar dates lead with 15px bold numerals, compact hours, tabular financial values and subdued working-day surfaces. Selection uses the primary blue and a light blue surface. The chart distinguishes gross sales, net sales and hours. Tooltips retain exact won values. Summary rows align numbers right. Hourly detail reserves two columns for the time axis and overlapping classes, with gaps spanning a separate row below. Flat semantic event surfaces replace gradients and shadows. First/last time labels remain visible, and the axis extends to the latest ending class. Calendar selection supports Enter/Space with restored focus. Financial formulas and persistence remain unchanged.
## Payroll comfort refinement (2026-09-09)

Calendar workdays use #f6f7f9 with slate selection; revenue bars use neutral gray and the net line uses slate. Net revenue is red and expected pay is blue. Payroll and settings use Segoe UI, Pretendard, Malgun Gothic and Apple SD Gothic Neo with lining tabular numerals. Settings use neutral table groups, quiet tabs, consistent inputs and a sticky footer. Shared SVG teacher and subject labels appear in settings and attendance. Attendance hours retain a numeric label and use one dot per hour with fractional fill; visual dots cap at 24 while the exact numeric value remains. Financial calculations and save handlers are unchanged.


## 신규문의 관리센터 — 2026-09-28
Below the daily journal, the inquiry workspace uses the portal’s blue actions and white, border-led working surfaces. Its analysis uses purple for inquiry inflow, blue for contact records, teal for registration and amber for consultation/attention, with dark slate text and explicit labels. Four compact metric cards pair outlined icons on tinted tiles with factual microvisuals: an inflow sparkline, contact share, consultation/appointment columns and a registration ring. Large tabular values lead the hierarchy; compact labels, counts and supporting text keep the dashboard scannable.

**The Analysis Hierarchy Rule.** A dominant three-series arrival-cohort chart sits beside an enlarged current-stage donut. The chart defaults to cumulative values, supports daily/grouped values and an optional dashed prior-period comparison, and uses HTML axis labels, pointer/keyboard inspection and a numeric table. A second row contains demand rankings, all-time follow-up timing and recorded contact channels. Short module footers summarize the supplied data and offer the relevant next action. The workbench follows with the urgency-ordered queue at approximately 30% width and the recent inquiry ledger at 70%. Narrow layouts reflow analysis, stack the work panes and preserve the semantic inquiry table with horizontal scrolling inside its own wrapper.

**The Linked Analysis Rule.** Metric, stage and demand-group buttons filter the selected-period ledger; the channel module also opens inquiries without a confirmed contact record. Follow-up timing buttons select the corresponding all-time queue filter. Date presets and the custom calendar apply to cohort-based analysis and the selected-period ledger; the follow-up timing module and queue always span all dates. Keep loading, failed sync, stale updates, empty results, trash and restore visible.

**The Current-State Rule.** The chart's contact and registration series classify each arrival cohort by its current state, rather than measuring events on contact or registration dates. Registration ratios describe current status; contact-record coverage does not measure replies. Channel totals are accumulated valid known-method records on the selected inquiries, rather than contacts made during the selected dates. Preserve these definitions beside the analysis. Existing detail, contact, progress, history, trash and restore flows remain available; 상담 예약 and 등록 완료 are selectable. The aggregate CSV carries these definitions and excludes personal identity/contact fields.

Inquiry contact identity refinement: last-contact timestamps use bold weight (700). Staff labels reuse the shared staff-position icon when the directory resolves a position, then the existing staff asset; unknown identities use a neutral person icon. Missing names retain plain placeholder text. The follow-up owner and latest contact actor share this compact treatment.


## Personal unresolved work — 2026-10-01

The named-worker queue offers a native disclosure, “내 업무 추가”, only on the signed-in worker's own tab. Use blue actions and white working surfaces. A task title leads each row; staff identity, registration/carryover date and “직접 추가” are supporting metadata. Status reflects the saved choice, never an inference from the task date. Expanded rows group progress, memo and next action before save/history actions. Completed work keeps history and offers “다시 진행”. On mobile the checkbox, title and expansion control share a compact grid, with status under the title and stacked progress fields.

Creation and progress drafts survive failed saves; saving disables the relevant controls. A failed status write restores the previously confirmed task and exposes “서버 상태 확인” before retry. History shows actor, server timestamp, previous/new status, memo and next action, with explicit absence of pre-existing history. Historical events are retained, served in pages of 30 and never backfilled from guesses. Preserve administrator assignment controls and shared notice acknowledgement rules.

Personal queue polish: place its live count beside the heading as restrained tabular text, keep 40px inline-flex action buttons with centred 16px icons and labels, and group fields/actions with explicit 12px spacing. Empty error elements do not occupy layout space.


## Message Templates — 2026-10-02

The message-template workspace uses shared portal colours. `docs/workspace.css` remains the global presentation authority and `docs/message-templates.css` owns this surface's composition. Use pale blue copy/save actions with dark readable text, white or quiet neutral supporting controls, and visible focus outlines. Do not introduce dark-green button fills. Student, teacher and applicant name fields follow search, using restrained green, blue and purple surfaces with translucent decorative line symbols; labels remain the identifiers. No raster assets are introduced.

The desktop workspace places categories, the message library and readable output in three columns. The output keeps preserved line breaks, generous line height and a full-width copy action; source editing remains in a closed native disclosure until requested. At 900px the output moves below the category/library pair; at 600px the workspace and name fields stack, categories scroll horizontally, and history becomes one column. Border-led surfaces and restrained selection colors preserve the portal's operational density.

Personalization affects the preview and copied text, not the stored source. Missing substitution values remain visible and require confirmation before copying. Recent changes and expandable audit entries show recorded actor/time and before/after text; missing legacy history is stated explicitly rather than supplied with inferred timestamps. See `docs/message-templates.impeccable.md` for scoped behavior and verification.

## Routine allocation board — 2026-10-24

The **오늘 업무 배치** submenu extends the routine surface’s blue and white palette in `docs/routine-distribution.css`. Keep the unassigned pool on the left and staff sections on the right, with explicit 책임/보조 drop zones and restrained border-led separation. The desktop pool is sticky with bounded scrolling; at 650px and below it stacks above staff. Staff sections retain two role columns, and use two sections per row only from 1600px.

Compact task rows pair grade, title and status with a wrapping 배치·책임·보조 identity line. Missing either role keeps a task in the pool; role labels and counts remain visible without relying on color. Dragging and selecting a task followed by a destination button are equivalent assignment paths. Preserve visible focus, selection feedback, date-scoped version checks and undo. Reuse existing typography and surface tokens; no raster imagery, decorative accent stripes or new global tokens are introduced.

Board 배치 names come from the latest assignment history actor, never the template creator. When assignment history is absent, show 기록 없음. Status changes do not replace this attribution. Non-working staff are hidden only on this board; saved assignments and historical records remain intact.

## 에스 캘린더 · 2026-12-12

월간 달력에서 날짜와 그날의 업무를 함께 볼 수 있도록 달력과 선택일 목록을 나란히 둔다. 실시간 업무일지 대신 이 목록을 오른쪽에 둔다. 검색 결과와 연간 계획에서도 같은 업무 행을 사용한다. 중요 미완료 항목은 상단의 깃발 표시로 구분하고 상태를 글자로 함께 적는다. 학교 로고와 직원 배지는 기존 포털 자산을 사용한다.

패널 너비 920px 이하에서는 목록이 달력 아래로 내려간다. 630px 이하에서는 날짜 칸에 건수를 표시하고 선택일 목록에서 업무명과 학교를 확인한다. 입력 창은 본문만 스크롤하고 저장 버튼은 계속 보인다. 가상 자료로 390px부터 1550px까지 월간 보기, 회차 추가, 완료 전환, 입력창 하단을 확인했다.
