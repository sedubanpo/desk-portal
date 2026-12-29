# Mandatory training records

The HR screen defaults to recruiting. `docs/training-hr.js` adds the separate training tab. `docs/training.html` requires login. The public `docs/training-guide.html` has year and course links, with 2026 course providers and a search fallback in other years. The existing `docs/training-guide-2026.html` remains the detailed desk reference. The public guide never loads profile, institution, or submission data.

## Institution checks

The required joint sex-offense and child-abuse history check is separate from the five training courses. The recipient follows the institution's official process. The portal tracks progress only. Never attach a personal criminal history report to a certificate. See [police issuance portal](https://crims.police.go.kr/main.do) and [the education office's academy instructions](https://tyedu.gne.go.kr/tyedu/na/ntt/selectNttInfo.do?nttSn=2824527).

Active STAFF and DESK accounts with Desk Portal access and training managers can edit institution instructions. The five built-in branch labels follow the portal business picker. Staff can add an institution or change its display name and notice. Only use non-sensitive shared instructions. The message copy action includes the selected notice and a login link. It never sends anything.

The annual authenticated endpoint includes cross-year settings stored in `deskTraining/settings/businesses` and status records in `deskTraining/settings/checks`. The latter are keyed by institution ID and account UID. Membership is explicitly recorded by an education manager or by a person's own application confirmation. No automatic inference from teaching venues or payroll. Staff can belong to multiple institutions. Only a manager may confirm receipt, mark an item for rechecking or set the registered role. Employees see only their own status. Both writes use version checks and store the last editor and update time. No file or free-text result field exists on the check record.

Run `node scripts/test-desk-studio.cjs 1440,1024,800,390,320 training` with the browser setup in DESIGN.md. The test intercepts all requests and uses synthetic accounts.

## Access

`/v1/training` authenticates active Firebase ADMIN/STAFF/DESK/INSTRUCTOR accounts. Desk Portal app access is not required for an employee's own training records. Other Desk API routes retain their existing access checks. Only ADMIN, or a user with both `apps.deskPortal` and `permissions.canManageTraining`, manages courses, all workers, reviews and internal education. Permissions come from stored account/access documents, not request bodies.

The employee screen treats pending staff courses as required and leaves instructor applicability pending. The supplied guide is a preset, not a blanket applicability determination. Managers designate required/exempt per worker. Uploads change status to submitted, never approved. Review approval needs a certificate or a same-course internal session with the worker in its participant list and an evidence attachment. Workers cannot view group photographs or other employees' records.

## Storage

Metadata: Firestore `deskTraining/{year}/{courses|records|sessions}`. Existing deployed Firestore wildcard rules deny direct client reads/writes; all access is through the API. Version checks prevent stale forms from replacing newer metadata. Records retain employee names so former staff remain visible in historical years.

Files: private `gs://fir-lms-prod-training-evidence/training/{year}/{records|sessions}/{recordId}/{fileId}`. Uniform bucket access and public access prevention are enabled. The Cloud Run runtime service account has objectUser access. No public URLs or Firebase download tokens are created. Download endpoints authorize the parent record and respond as attachments. Uploaded PDF/JPEG/PNG/WebP signatures are checked; max 10 MiB per file, 30 files per record. Existing files are retained when more are added. No retention deletion policy is configured.

The employee submission URL does not contain a session/SSO token. The standalone page uses the existing login alias system with session persistence, and clears state on sign-out. Neither request-text copying nor this feature sends messages to staff automatically.

## Validation

`npm test --prefix services/desk-api` covers identity spoofing, unauthorized file access, approval without evidence, internal session links, stale saves, MIME mismatch and size limits. Synthetic local browser checks cover target assignment, record saving, request-text copying, internal education, mobile containment and worker-only screens. Production employee evidence is not used for testing.

관리 화면은 실무자 탭을 기본으로 표시하며 INSTRUCTOR 계정은 강사 탭으로 분리합니다. 이름 라벨은 userProfiles의 department/subjects 및 staffPosition을 사용합니다. 일반 근무자는 본인 과정별 제출·검수 카드만 조회합니다.
