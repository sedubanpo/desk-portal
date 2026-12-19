// Read-only billing helpers from the deployed intranetApi. Regenerate with scripts/sync-intranet-accrual.mjs.

// feecalcBilling.generated.js
function lessonClockMinutes(value, allowEndOfDay = false) {
  if (allowEndOfDay && value === "24:00") return 1440;
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
function lessonTimeSpan(start, end) {
  const a = lessonClockMinutes(start), b = lessonClockMinutes(end, true);
  return a !== null && b !== null && b > a ? b - a : null;
}
var feeClassKey = (value) => String(value || "").trim().replace(/\s+/g, "").replace(/-?\d+(?:\.\d+)?h$/i, "").replace(/\(([^)]+)\)/g, "-$1").replace(/개별정규/g, "\uAC1C\uBCC4").replace(/T(?=-|$)/gi, "").replace(/--+/g, "-");
function actualLessonMinutes(lesson) {
  const normalize = (value) => String(value || "").replace(/^(\d):/, "0$1:");
  const minutes = lessonTimeSpan(normalize(lesson?.start), normalize(lesson?.end));
  return Number.isInteger(minutes) && minutes > 0 && minutes <= 720 ? minutes : null;
}
function mergeTeacher(value) {
  return String(value || "").trim().replace(/\s+/g, "").replace(/T$/i, "");
}
function mergeCourse(lesson) {
  const teacher = mergeTeacher(lesson?.teacher);
  let value = String(lesson?.className || "").trim();
  if (teacher) {
    const escaped = teacher.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    value = value.replace(new RegExp(`\\(${escaped}T?\\)`, "gi"), "").replace(new RegExp(`(?:^|[-\\s])${escaped}T?(?=[-\\s]|$)`, "gi"), "-");
  }
  const course = feeClassKey(value).replace(/(?:-|\s)?\d+(?:\.\d+)?시간$/i, "").replace(/[\s_]+/g, "-").replace(/--+/g, "-").replace(/^-|-$/g, "");
  return course.replace(/^(국어|영어|수학|과학|사회)(개별|1:1|2:1|3:1)/, "$1-$2");
}
function mergeIdentity(lesson) {
  const course = mergeCourse(lesson), teacher = mergeTeacher(lesson?.teacher);
  const actualMinutes = actualLessonMinutes(lesson);
  return course && teacher && actualMinutes !== null ? { course, teacher, actualMinutes } : null;
}
function mergeMatches(merge, lesson) {
  if (merge?.identityVersion === 2) {
    const identity2 = automaticCourseIdentity(lesson);
    return Boolean(identity2 && identity2.type === merge.type && identity2.teacher === merge.teacher && identity2.actualMinutes === merge.actualMinutes);
  }
  const identity = mergeIdentity(lesson);
  return Boolean(identity && merge && identity.course === merge.course && identity.teacher === merge.teacher && identity.actualMinutes === merge.actualMinutes && Array.isArray(merge.lessonIds) && merge.lessonIds.includes(lesson.id));
}
function automaticCourseIdentity(lesson) {
  const teacher = mergeTeacher(lesson?.teacher);
  const actualMinutes = actualLessonMinutes(lesson);
  const name = String(lesson?.className || "").replace(/\s*:\s*/g, ":").replace(/개별\s*정규/g, "\uAC1C\uBCC4");
  const ratios = [...new Set(name.match(/\d+:\d+/g) || [])];
  const special = [.../* @__PURE__ */ new Set([...name.match(/특강|컨설팅|수행평가|그룹|보충|자습/g) || [], ...lesson.kind === "special" ? ["\uD2B9\uAC15"] : []])].sort();
  if (ratios.length > 1) return null;
  const base = lesson.singleIndividual ? "1\uBA85\uAC1C\uBCC4" : ratios[0] || (/1명개별/.test(name) ? "1\uBA85\uAC1C\uBCC4" : /개별/.test(name) ? "\uAC1C\uBCC4" : /정규/.test(name) ? "\uC815\uADDC" : "");
  const type = [base, ...special].filter(Boolean).join("\xB7");
  if (!teacher || /^(미입력|미정|강사미상|없음|-)$/i.test(teacher) || !type || actualMinutes === null) return null;
  return { teacher, type, actualMinutes };
}
function automaticCourseKey(lesson) {
  const identity = automaticCourseIdentity(lesson);
  const month = String(lesson?.date || "").slice(0, 7);
  return identity && lesson?.studentId && /^20\d{2}-(0[1-9]|1[0-2])$/.test(month) ? JSON.stringify([lesson.studentId, month, identity.teacher, identity.type, identity.actualMinutes]) : "";
}
function compatibleSessionAttendance(a, b) {
  const segments = ["regular", "late", "cancel", "absence"];
  return segments.includes(a) && segments.includes(b);
}
function scopeMatches(scope, lesson) {
  if (scope?.protectedThrough && lesson.date <= scope.protectedThrough) return false;
  if (scope?.protectedLessonIds?.includes(lesson.id)) return false;
  if (!scope || scope.version !== 1 || scope.studentId !== lesson.studentId || lesson.date < scope.effectiveFrom || scope.effectiveThrough && lesson.date > scope.effectiveThrough) return false;
  if (scope.repairSnapshots) {
    const snapshot = scope.repairSnapshots[lesson.id];
    if (!snapshot || Object.entries(snapshot).some(([k, v]) => lesson[k] !== v)) return false;
  }
  if (scope.allocation) return Object.entries(scope.allocation.snapshot).every(([k, v]) => lesson[k] === v);
  const identity = automaticCourseIdentity(lesson);
  if (!identity || ["teacher", "type", "actualMinutes"].some((k) => identity[k] !== scope.identity[k]) || mergeCourse(lesson) !== scope.identity.course) return false;
  return scope.scope !== "occurrence" || scope.lessonId === lesson.id && Object.entries(scope.snapshot).every(([k, v]) => lesson[k] === v);
}
function scopedAmount(scope, lesson) {
  if (!scopeMatches(scope, lesson)) return null;
  if (["absence", "cancelMakeup", "lateMakeup", "free", "study"].includes(lesson.kind)) return 0;
  const minutes = lesson.kind === "cancel" ? scope.allocation?.minutes ?? scope.identity.actualMinutes : lesson.billMinutes;
  if (!Number.isSafeInteger(minutes) || minutes < 0) return null;
  if (scope.allocation) return minutes > 0 ? scope.allocation.amount : 0;
  return scope.rateUnit === "perClass" ? minutes > 0 ? scope.amount : 0 : Math.round(scope.amount * minutes / 60);
}
function selectFeeScope(assignments, lesson) {
  const scopes = assignments.map((a) => a.feeScope).filter(Boolean);
  const local = scopes.filter((s) => s.scope === "occurrence" && s.lessonId === lesson.id && s.studentId === lesson.studentId);
  if (local.length) return { scope: local[0], review: local.length !== 1 || !!local[0].withdrawn || !scopeMatches(local[0], lesson) };
  const applied = scopes.filter((s) => (s.applications || []).some((r) => r.lessonId === lesson.id));
  if (applied.length) {
    const s = applied[0], record = s.applications.find((r) => r.lessonId === lesson.id);
    const basis = { ...record.scope || s, studentId: s.studentId, agreementId: s.agreementId };
    const effective = record.allocation ? { ...basis, allocation: record.allocation } : basis;
    return { scope: effective, review: applied.length !== 1 || !!s.withdrawn || !scopeMatches(effective, lesson) || Object.entries(record.snapshot).some(([k, v]) => lesson[k] !== v) };
  }
  const matches = scopes.filter((s) => s.scope !== "occurrence" && !s.withdrawn && scopeMatches(s, lesson));
  if (matches.length) return { scope: matches[0], review: matches.length !== 1 };
  const changed2 = scopes.find((s) => s.lessonId === lesson.id && s.studentId === lesson.studentId && !(s.protectedThrough && lesson.date <= s.protectedThrough) && !s.protectedLessonIds?.includes(lesson.id));
  return changed2 ? { scope: changed2, review: true } : null;
}
function reusableLegacyEvidence(lesson) {
  return !lesson.feeAllocation && !lesson.feeScopeIsolation && !lesson.scopedFee && !lesson.billingDecision && lesson.feeProjection?.sourceType !== "scoped-fee";
}
function attendanceIdentity(status) {
  return status === "\uB2F9\uCDE8\uBCF4\uCDA9" ? "\uBCF4\uCDA9" : status;
}
var emptyStore = () => ({
  students: [],
  lessons: [],
  payments: [],
  paymentChecks: [],
  batches: [],
  demo: false
});
var monthShift = (m, n) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
function medicalAbsenceWaived(l) {
  return !!l.medicalAbsence && l.kind === "absence" && l.billMinutes === 0 && l.payMinutes === 0;
}
function accessCharge(l) {
  if (medicalAbsenceWaived(l)) return 0;
  if (l.singleIndividual) return null;
  if (["student-special-rate", "bulk-fee-override", "daily-fee-override", "session-course-rate", "contract-session-rate"].includes(l.feeProjection?.sourceType || "")) return null;
  return l.source === "access-history" && l.access?.billingAuthoritative === true && typeof l.access.amount === "number" && Number.isFinite(l.access.amount) && l.access.amount >= 0 ? Math.round(l.access.amount * 100) / 100 : null;
}
function charge(l) {
  if (l.kind === "free" && l.billMinutes === 0) return 0;
  if (l.kind === "cancelMakeup" && l.billMinutes === 0 && accessCharge(l) === null && l.scopedFee?.scope.scope !== "occurrence") return 0;
  if (l.kind === "absence" && l.billMinutes === 0 && l.payMinutes === 0) return 0;
  if (l.scopedFee?.review) return null;
  if (l.scopedFee && !l.studentDiscount) return scopedAmount(l.scopedFee.scope, l);
  if (l.studentDiscount) {
    const { studentDiscount, ...base } = l;
    return charge(base) === null ? null : studentDiscount.amount;
  }
  if (medicalAbsenceWaived(l)) return 0;
  const original = accessCharge(l);
  if (l.reviewed && original !== null) return original;
  if (!l.reviewed || l.rate === null || !Number.isSafeInteger(l.rate) || l.rate < 0 || l.rateUnit !== void 0 && !["perHour", "perClass"].includes(l.rateUnit) || l.billMinutes === null || !Number.isInteger(l.billMinutes) || l.billMinutes < 0 || l.payMinutes === null || !Number.isInteger(l.payMinutes) || l.payMinutes < 0)
    return null;
  if (["absence", "cancelMakeup", "lateMakeup", "free"].includes(l.kind) && l.billMinutes !== 0)
    return null;
  if (["absence", "cancel"].includes(l.kind) && l.payMinutes !== 0) return null;
  if (l.rateUnit === "perClass") return l.billMinutes > 0 ? l.rate : 0;
  const result = (BigInt(l.rate) * BigInt(l.billMinutes) + 30n) / 60n;
  return result <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(result) : null;
}
function estimatedCharge(l) {
  if (l.deletedAt) return 0;
  if (l.kind === "free" && l.billMinutes === 0) return 0;
  if (l.kind === "cancelMakeup" && l.billMinutes === 0 && accessCharge(l) === null && l.scopedFee?.scope.scope !== "occurrence") return 0;
  if (l.kind === "absence" && l.billMinutes === 0 && l.payMinutes === 0) return 0;
  if (l.scopedFee?.review) return null;
  if (l.scopedFee && !l.studentDiscount) return scopedAmount(l.scopedFee.scope, l);
  if (l.studentDiscount) {
    const { studentDiscount, ...base } = l;
    return estimatedCharge(base) === null ? null : studentDiscount.amount;
  }
  const original = accessCharge(l);
  if (original !== null) return original;
  if (l.reviewed) return charge(l);
  if (l.kind === "cancel" && l.feeProjection?.sourceType === "split-cancel-rate") return charge({ ...l, reviewed: true });
  if (l.kind === "absenceMakeup") {
    const entered = l.feeProjection?.sourceType === "makeup-course-rate" || l.rateOverride !== void 0 && l.rate === l.rateOverride || l.feeProjection?.sourceType === "daily-fee-override";
    return entered ? charge({ ...l, reviewed: true }) : null;
  }
  if (l.feeProjection?.sourceType !== "daily-fee-override" && ["regular", "late"].includes(l.kind) && /(?:당취|당일\s*취소)[\s\S]*(?:보충|보강)|(?:보충|보강)[\s\S]*(?:당취|당일\s*취소)/.test(l.note || "")) return null;
  const free = ["absence", "cancelMakeup", "lateMakeup", "free"].includes(l.kind);
  const tuitionNoticeOnly = l.kind === "regular" && /^(?:\d{1,2}[/.]\d{1,2}\s*)?(?:(?:종강|개강)\s*)?수강료\s*안내\s*(?:톡|문자|알림톡)(?:\s*(?:발송|전송)(?:\s*완료)?)?[.!]?$/u.test((l.note || "").trim());
  const billingMemo = !tuitionNoticeOnly && /할인|무료|면제|환불|차감|추가\s*청구|금액|수강료|단가|청구|조퇴|단축|연장|시간\s*(?:변경|확인)|미납|미정/.test(l.note || "");
  const cancellationMemoException = /할인|무료|면제|환불|차감|추가|금액|수강료|단가|청구|조퇴|단축|연장|시간\s*(?:변경|확인)|미납|미정|중복|이중|미청구|취소\s*(?:아님|아니)/.test(l.note || "");
  const settledCancellation = l.kind === "cancel" && l.payMinutes === 0 && typeof l.billMinutes === "number" && l.billMinutes > 0 && Number.isInteger(l.billMinutes) && typeof l.rate === "number" && Number.isSafeInteger(l.rate) && l.rate > 0 && !l.automaticFeeConflict && !cancellationMemoException;
  const settledLate = l.kind === "late" && typeof l.rate === "number" && l.rate > 0 && Number.isSafeInteger(l.rate) && typeof l.billMinutes === "number" && l.billMinutes > 0 && Number.isInteger(l.billMinutes) && !l.automaticFeeConflict && !billingMemo;
  const safeWarnings = (l.warnings || []).every((w) => settledLate && w === "\uCD9C\uACB0 \uC9C0\uAC01: \uCCAD\uAD6C \uAE30\uC900 \uD655\uC778" || settledCancellation && ["\uCD9C\uACB0 \uB2F9\uC77C\uCDE8\uC18C: \uCCAD\uAD6C \uAE30\uC900 \uD655\uC778", "\uD2B9\uC774\uC0AC\uD56D \uD655\uC778"].includes(w) || w === "\uCD9C\uACB0 \uB2F9\uC77C\uCDE8\uC18C: \uCCAD\uAD6C \uAE30\uC900 \uD655\uC778" && l.kind === "cancel" && ["session-course-rate", "contract-session-rate", "student-special-rate"].includes(l.feeProjection?.sourceType || "") || w === "\uCD9C\uACB0 \uACB0\uC11D\uC608\uACE0: \uCCAD\uAD6C \uAE30\uC900 \uD655\uC778" && l.kind === "absence" && l.billMinutes === 0 && l.payMinutes === 0 && ["session-course-rate", "contract-session-rate"].includes(l.feeProjection?.sourceType || "") || w === "\uD2B9\uC774\uC0AC\uD56D \uD655\uC778" && (!billingMemo || ["session-course-rate", "contract-session-rate"].includes(l.feeProjection?.sourceType || "") && /(?:지각|당일취소|당취|결석예고)\s*확인\s*중/.test(l.note || "") && !/할인|무료|면제|환불|차감|추가\s*청구|금액|수강료|단가|청구|결석|취소|보강|보충|조퇴|단축|연장|시간\s*(?:변경|확인)|미납|미정/.test((l.note || "").replace(/(?:지각|당일취소|당취|결석예고)\s*확인\s*중/g, "")) || l.feeProjection?.sourceType === "student-special-rate" && /할인/.test(l.note || "") && !/무료|면제|환불|차감|추가|결석|취소|당취|보강|보충|조퇴|단축|연장|확인|미정/.test(l.note || "")) || w === "\uAC19\uC740 \uC774\uB984\uC758 \uD559\uAD50 \uAC12\uC774 \uB2E4\uB985\uB2C8\uB2E4. \uD559\uC0DD \uC5F0\uACB0 \uD655\uC778" || w === "\uACFC\uAC70 \uAC15\uC0AC \uD3EC\uD138 \uC6D0\uBCF8 \xB7 \uB2E8\uAC00\uC640 \uCCAD\uAD6C \uAE30\uC900 \uBBF8\uC774\uAD00" || w === "\uC804\uCCB4 \uD559\uC0DD \uC911 \uC720\uC77C\uD55C \uC774\uB984\uC73C\uB85C \uC5F0\uACB0 \xB7 \uC6D0\uBCF8 \uD559\uAD50 \uB300\uC870 \uAD8C\uC7A5");
  if (!safeWarnings && !["bulk-fee-override", "daily-fee-override"].includes(l.feeProjection?.sourceType || "") || l.kind === "study") return null;
  return charge({
    ...l,
    reviewed: true,
    payMinutes: 0,
    ...free ? { rate: 0, rateUnit: "perHour" } : {}
  });
}
function monthLedger(store, student, month) {
  let opening = student.opening;
  const adjustments = Object.keys(store.financials || {}).filter((k) => k.startsWith(student.id + "|") && store.financials?.[k]?.opening?.amount != null).map((k) => k.slice(student.id.length + 1)).filter((m2) => m2 <= month);
  let m = [student.originMonth, ...adjustments].sort()[0];
  if (m < student.originMonth) opening = null;
  let blockers = [];
  if (month < m) {
    const amounts = store.lessons.filter((l) => l.studentId === student.id && l.date.startsWith(month)).map(estimatedCharge);
    const cash = cashTotals(
      store.payments.filter(
        (p) => p.studentId === student.id && paymentMonth(p) === month
      )
    );
    return {
      opening: null,
      charges: amounts.reduce((sum, amount) => sum + (amount ?? 0), 0),
      paid: store.financials?.[`${student.id}|${month}`]?.paid?.amount ?? cash.receipts - cash.refunds,
      closing: null,
      unresolved: amounts.filter((amount) => amount === null).length,
      blockers: [
        "\uC774\uAD00 \uAE30\uC900\uC6D4 \uC774\uC804\uC785\uB2C8\uB2E4. \uC870\uD68C\uD55C \uAC70\uB798\uB9CC \uD45C\uC2DC\uD558\uBA70 \uC774\uC6D4 \uC794\uC561\uC740 \uACC4\uC0B0\uD558\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4."
      ]
    };
  }
  for (let guard = 0; guard < 2400 && m <= month; guard++, m = monthShift(m, 1)) {
    const adjustment = store.financials?.[`${student.id}|${m}`];
    if (adjustment?.opening?.amount != null) opening = adjustment.opening.amount;
    const rows = store.lessons.filter(
      (l) => l.studentId === student.id && l.date.startsWith(m)
    );
    const amounts = rows.map(estimatedCharge);
    const unresolved = amounts.filter((a) => a === null).length;
    const cash = cashTotals(
      store.payments.filter(
        (p) => p.studentId === student.id && paymentMonth(p) === m
      )
    );
    const charges = amounts.reduce((s, a) => s + (a ?? 0), 0);
    const paid = adjustment?.paid?.amount ?? cash.receipts - cash.refunds;
    const checked = adjustment?.paid?.amount != null || store.paymentChecks.includes(`${student.id}|${m}`);
    const closing = opening === null || unresolved > 0 || !checked ? null : opening + charges - paid;
    const reasons = [
      ...opening === null ? [
        m === student.originMonth ? "\uC804\uC6D4 \uC794\uC561\uC744 \uC785\uB825\uD558\uC138\uC694." : "\uC774\uC804 \uB2EC\uC758 \uBBF8\uD655\uC815 \uD56D\uBAA9\uC744 \uBA3C\uC800 \uD655\uC778\uD558\uC138\uC694."
      ] : [],
      ...unresolved ? [`\uC218\uC5C5 ${unresolved}\uAC74\uC758 \uB2E8\uAC00\xB7\uCCAD\uAD6C \uAE30\uC900\uC744 \uD655\uC778\uD558\uC138\uC694.`] : [],
      ...!checked ? ["\uC774\uB2EC \uC218\uB0A9\uB0B4\uC5ED \uD655\uC778\uC744 \uC644\uB8CC\uD558\uC138\uC694."] : []
    ];
    if (m === month)
      return { opening, charges, paid, closing, unresolved, blockers: reasons };
    opening = closing;
    blockers = reasons;
  }
  return {
    opening: null,
    charges: 0,
    paid: 0,
    closing: null,
    unresolved: 0,
    blockers: blockers.length ? blockers : ["\uC870\uD68C \uBC94\uC704\uB97C \uD655\uC778\uD558\uC138\uC694."]
  };
}
function cashTotals(payments) {
  return payments.reduce(
    (a, p) => {
      switch (p.kind || "payment") {
        case "payment":
          a.receipts += p.amount;
          break;
        case "refund":
          a.refunds += p.amount;
          break;
        case "bookCharge":
          a.bookCharges += p.amount;
          break;
        case "bookPayment":
          a.bookPayments += p.amount;
          break;
      }
      return a;
    },
    { receipts: 0, refunds: 0, bookCharges: 0, bookPayments: 0 }
  );
}
function paymentMonth(p) {
  return p.accountingMonth || p.date.slice(0, 7);
}
function automaticCourseFees(rows, studentId, month) {
  const individualKey = (row) => {
    const identity = automaticCourseIdentity(row);
    return identity?.type === "\uAC1C\uBCC4" ? JSON.stringify(["student-individual", row.studentId, row.date.slice(0, 7), identity.actualMinutes]) : "";
  };
  const exactKey = (row) => JSON.stringify(["exact", automaticCourseKey(row), mergeCourse(row)]);
  const groups = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const key = automaticCourseKey(row);
    if (!key || row.deletedAt || row.studentId !== studentId || !row.date.startsWith(month)) continue;
    groups.set(key, [...groups.get(key) || [], row]);
    const exact = exactKey(row);
    groups.set(exact, [...groups.get(exact) || [], row]);
    const shared = individualKey(row);
    if (shared) groups.set(shared, [...groups.get(shared) || [], row]);
  }
  const confirmedReusable = (row) => {
    const saved = row.scopedFee;
    return !!saved && !saved.review && saved.scope.reuseMatchingRate === true && !saved.scope.allocation && !row.feeAllocation && !row.singleIndividual && !row.studentDiscount && scopeMatches(saved.scope, row);
  };
  const resolved = /* @__PURE__ */ new Map();
  for (const [key, members] of groups) {
    const full = members.filter((row) => ["regular", "late", "cancel"].includes(row.kind) && row.billMinutes !== null && row.billMinutes > 0 && row.billMinutes === actualLessonMinutes(row));
    const evidence = full.filter((row) => (reusableLegacyEvidence(row) || !key.startsWith('["student-individual"') && confirmedReusable(row)) && row.kind === "regular" && !Number(row.access?.discount || 0) && !/할인|무료|금액\s*예외|보강|보충/.test([row.note, row.reason].join(" "))).map(estimatedCharge).filter((value) => value !== null);
    const amounts = [...new Set(evidence)];
    resolved.set(key, { count: evidence.length, amount: amounts.length === 1 && Number.isSafeInteger(amounts[0]) && amounts[0] > 0 ? amounts[0] : void 0, conflict: amounts.length > 1 });
  }
  return rows.map((row) => {
    if (row.studentId !== studentId || !row.date.startsWith(month)) return row;
    if (!reusableLegacyEvidence(row)) return row;
    let own = resolved.get(automaticCourseKey(row));
    if (own?.conflict && row.rate == null) {
      const earlier = (groups.get(exactKey(row)) || []).filter((l) => reusableLegacyEvidence(l) && l.date < row.date && l.kind === "regular" && l.billMinutes === actualLessonMinutes(l) && !l.deletedAt && !Number(l.access?.discount || 0) && !/할인|무료|금액\s*예외|보강|보충/.test([l.note, l.reason].join(" ")));
      const amounts = earlier.map(estimatedCharge).filter((v) => v !== null);
      if (amounts.length >= 2 && new Set(amounts).size === 1 && Number.isSafeInteger(amounts[0]) && amounts[0] > 0) own = { amount: amounts[0], conflict: false, count: amounts.length };
    }
    const shared = resolved.get(individualKey(row));
    const value = own?.conflict || own?.amount !== void 0 ? own : row.rate == null && shared?.amount !== void 0 && !shared.conflict ? shared : own;
    if (!value || row.deletedAt) return row;
    if (value.conflict) return { ...row, automaticFeeConflict: true };
    if (value.amount === void 0 || estimatedCharge(row) !== null || !["regular", "late", "cancel"].includes(row.kind) || row.billMinutes === null || row.billMinutes <= 0 || row.billMinutes !== actualLessonMinutes(row) || Number(row.access?.discount || 0) !== 0 || /할인|무료|금액\s*예외/.test([row.note, row.reason].join(" ")) || row.rateOverride !== void 0 || accessCharge(row) !== null) return row;
    return {
      ...row,
      rate: value.amount,
      rateUnit: "perClass",
      reviewed: false,
      automaticFeeApplied: true,
      feeProjection: row.feeProjection || { rate: row.rate, rateUnit: row.rateUnit, reviewed: row.reviewed, sourceType: "automatic-course-rate" }
    };
  });
}
function historicalAssignmentMatches(assignment, lesson) {
  if (assignment?.bulkMerge === true) {
    const snapshot2 = assignment.lessonSnapshot;
    if (!snapshot2 || !lesson || lesson.deletedAt) return false;
    const identity = (value) => {
      const minutes = lessonTimeSpan(value?.start, value?.end);
      if (minutes === null) return "";
      const teacher = String(value?.teacher || "").trim().replace(/\s+/g, "").replace(/T$/i, "");
      const course = String(value?.className || "").trim().replace(/\s+/g, "").replace(/-?\d+(?:\.\d+)?h$/i, "").replace(/(?:-|\s)?\d+(?:\.\d+)?시간$/i, "").replace(/개별정규/g, "\uAC1C\uBCC4");
      return minutes > 0 && teacher && course ? `${course}|${teacher}|${minutes}` : "";
    };
    return identity(snapshot2) === identity(lesson);
  }
  if (assignment?.sourceType !== "historical-recovery") return true;
  const snapshot = assignment.lessonSnapshot;
  if (!snapshot || !lesson || lesson.deletedAt) return false;
  return ["date", "start", "end", "kind", "className", "teacher", "billMinutes"].every(
    (key) => snapshot[key] !== void 0 && snapshot[key] === lesson[key]
  );
}
function importedClassDurationMatches(assignment, lesson) {
  if (!/개별/.test(lesson?.className || "") || /\d+\s*:\s*\d+/.test(lesson?.className || "")) return true;
  const evidence = assignment?.evidence;
  if (!Array.isArray(evidence) || !evidence.length || !evidence.every((e) => e.unit === "perClass" && e.hours > 0)) return true;
  if (lesson?.singleIndividual || lesson?.kind !== "regular" || /1\s*명\s*개별|보충|보강|할인|형제|무료/.test([lesson?.className, lesson?.note, lesson?.reason].join(" "))) return true;
  const clock = (value) => /^\d{2}:\d{2}$/.test(value || "") ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : NaN;
  const minutes = clock(lesson?.end) - clock(lesson?.start);
  if (!(minutes > 0) || lesson?.billMinutes !== minutes) return true;
  if (assignment.amount === 28125 && evidence.some((e) => e.hours !== 4 && Math.abs(e.rate / e.hours - 28125) < 0.01)) return true;
  return evidence.some((e) => e.hours * 60 === minutes);
}
var classKey = (lesson) => {
  const teacher = mergeTeacher(lesson?.teacher);
  const course = mergeCourse(lesson);
  return course && teacher ? `${course}|${teacher}` : "";
};
var exceptional = (lesson) => /할인|형제|무료|보강|보충|금액\s*(?:예외|조정|할인)|시간\s*(?:책정|조정)/.test(
  [lesson?.note, lesson?.reason, ...lesson?.warnings || []].filter(Boolean).join(" ")
);
var validAmount = (amount) => Number.isSafeInteger(amount) && amount > 0 && amount <= 1e7;
function accessEvidence(lesson) {
  if (lesson?.source !== "access-history" || lesson?.access?.billingAuthoritative !== true || Number(lesson.access.discount || 0) !== 0)
    return null;
  const amount = Number(lesson.access.amount);
  return validAmount(amount) ? { amount, rateUnit: "perClass", total: amount, source: "access" } : null;
}
function pricedEvidence(lesson, rateFor) {
  const value = rateFor?.(lesson);
  if (value?.preferOverAccess) return rateEvidence(value, lesson);
  const access = accessEvidence(lesson);
  if (access) return access;
  return rateEvidence(value, lesson);
}
function rateEvidence(value, lesson) {
  const amount = Number(value?.amount), rateUnit = value?.rateUnit || "perHour";
  if (!validAmount(amount) || !["perHour", "perClass"].includes(rateUnit)) return null;
  const total = rateUnit === "perClass" ? amount : amount * lesson.billMinutes / 60;
  return Number.isSafeInteger(total) && total > 0 ? { amount, rateUnit, total, source: "rate" } : null;
}
function lateRegularRateCandidate(lesson, rows, rateFor = () => null) {
  if (!lesson || lesson.kind !== "late" || !Number.isInteger(lesson.billMinutes) || lesson.billMinutes <= 0 || exceptional(lesson)) return null;
  const month = String(lesson.date || "").slice(0, 7), key = classKey(lesson);
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) || !key) return null;
  const regulars = (rows || []).filter((row) => row && !row.deletedAt && row.kind === "regular" && row.studentId === lesson.studentId && String(row.date || "").slice(0, 7) === month && row.billMinutes === lesson.billMinutes && classKey(row) === key);
  if (!regulars.length || regulars.some(exceptional)) return null;
  const evidence = regulars.map((row) => pricedEvidence(row, rateFor));
  if (evidence.some((value) => !value) || new Set(evidence.map((value) => value.total)).size !== 1) return null;
  const access = evidence.filter((value) => value.source === "access");
  if (access.length) return { amount: access[0].total, rateUnit: "perClass", source: "same-month-access-regular", evidenceCount: evidence.length };
  const signatures = new Set(evidence.map((value) => `${value.amount}|${value.rateUnit}`));
  return signatures.size === 1 ? { amount: evidence[0].amount, rateUnit: evidence[0].rateUnit, source: "same-month-regular-rate", evidenceCount: evidence.length } : null;
}
function classLabel(name, teacher = "") {
  let value = name.trim();
  const person = teacher.trim().replace(/T$/i, "");
  if (!person) return value;
  const escaped = person.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  value = value.replace(new RegExp(`\\(${escaped}T?\\)`, "g"), `-${person}T`);
  value = value.replace(
    new RegExp(`-${escaped}(?:T)?(?=-|$)`, "g"),
    `-${person}T`
  );
  if (!value.includes(`${person}T`)) {
    value = /-\d+(?:\.\d+)?h$/i.test(value) ? value.replace(/(-\d+(?:\.\d+)?h)$/i, `-${person}T$1`) : `${value}-${person}T`;
  }
  return value.replace(/T(?=\d+(?:\.\d+)?h$)/i, "T-").replace(/--+/g, "-");
}
var feeClassKey2 = (value) => value.trim().replace(/\s+/g, "").replace(/-?\d+(?:\.\d+)?h$/i, "").replace(/\(([^)]+)\)/g, "-$1").replace(/개별정규/g, "\uAC1C\uBCC4").replace(/T(?=-|$)/gi, "").replace(/--+/g, "-");
var feeAssignment = (rows, lesson) => rows.find((a) => !a.feeScope && a.kind === "lesson" && a.target === lesson.id && historicalAssignmentMatches(a, lesson)) || rows.find(
  (a) => !a.feeScope && a.kind === "class" && lesson.kind !== "special" && importedClassDurationMatches(a, lesson) && (a.durationHours === void 0 || Number(lesson.className.match(/(\d+(?:\.\d+)?)h$/i)?.[1]) === a.durationHours && lesson.billMinutes === a.durationHours * 60) && feeClassKey2(a.target) === feeClassKey2(classLabel(lesson.className, lesson.teacher))
);
function makeupRateRecommendations(target, rows, students = [], minutes = target.billMinutes, eligible) {
  const duration = actualLessonMinutes(target), course = mergeCourse(target), teacher = mergeTeacher(target.teacher);
  if (target.kind !== "absenceMakeup" || !duration || minutes !== duration || !course || !teacher || !lessonRateType(target.className) || target.singleIndividual) return [];
  const student = students.find((s) => s.id === target.studentId || s.canonicalId === target.studentId);
  const ids = new Set([target.studentId, student?.id, student?.canonicalId].filter(Boolean));
  const sameCourse = (l) => ids.has(l.studentId) && mergeCourse(l) === course && mergeTeacher(l.teacher) === teacher;
  const candidates = rows.filter((l) => !l.deletedAt && sameCourse(l) && l.date.slice(0, 7) === target.date.slice(0, 7));
  const groups = /* @__PURE__ */ new Map();
  for (const l of candidates) {
    if (eligible && !eligible(l) || l.id === target.id || l.kind !== "regular" || actualLessonMinutes(l) !== duration || l.billMinutes !== duration || l.dailyDirty || l.savedFeePending || l.automaticFeeConflict || l.scopedFee?.review || l.singleIndividual || l.feeAllocation || l.billingDecision) continue;
    if (candidates.some((other) => other.id !== l.id && other.date === l.date && other.start <= l.end && other.end >= l.start)) continue;
    const amount = estimatedCharge(l);
    if (amount === null || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1e7) continue;
    const hourly = amount * 60 / duration;
    const group = groups.get(amount) || { amount, hourly: Number.isSafeInteger(hourly) && Math.round(hourly * duration / 60) === amount ? hourly : null, dates: [], teacher, course };
    if (!group.dates.includes(l.date)) group.dates.push(l.date);
    groups.set(amount, group);
  }
  return [...groups.values()].sort((a, b) => b.dates.length - a.dates.length || a.amount - b.amount);
}
function applyMakeupRates(rows, studentId, month, assignments, defaults) {
  const exceptional2 = (row) => /무료|면제|환불|차감|할인|미청구|별도\s*(?:청구|금액)|단가\s*(?:미정|확인)|금액\s*(?:미정|확인|예외)|일회성|이번만/.test([row.note, row.reason].join(" "));
  const recurring = assignments.filter((a) => a.feeScope && a.feeScope.scope !== "occurrence");
  const classes = assignments.filter((a) => a.kind === "class" && !a.feeScope);
  return rows.map((row) => {
    if (row.kind !== "absenceMakeup" || row.studentId !== studentId || row.date.slice(0, 7) !== month || row.deletedAt || row.dailyDirty || row.savedFeePending || row.scopedFee || row.feeAllocation || row.billingDecision || row.singleIndividual || row.rateOverride !== void 0 || row.access?.billingAuthoritative || row.access?.discount || row.studentDiscount || estimatedCharge(row) !== null || exceptional2(row) || !row.billMinutes || row.billMinutes !== actualLessonMinutes(row) || row.sourceMinutes !== row.billMinutes) return row;
    if (rows.some((other) => other.id !== row.id && !other.deletedAt && other.studentId === studentId && other.date === row.date && other.kind === "absenceMakeup" && mergeTeacher(other.teacher) === mergeTeacher(row.teacher) && mergeCourse(other) === mergeCourse(row) && other.start <= row.end && other.end >= row.start)) return row;
    const agreement = selectFeeScope(recurring, row);
    if (agreement?.review) return row;
    if (agreement) return {
      ...row,
      scopedFee: agreement,
      rate: agreement.scope.amount,
      rateUnit: agreement.scope.rateUnit,
      automaticFeeApplied: true,
      feeProjection: { rate: row.rate, rateUnit: row.rateUnit, reviewed: row.reviewed, sourceType: "makeup-course-rate" }
    };
    const totals = new Set(classes.filter((a) => feeAssignment([a], row)).map((a) => a.rateUnit === "perClass" ? a.amount : Math.round(a.amount * row.billMinutes / 60)));
    if (!totals.size) {
      const eligible = (source) => !exceptional2(source) && !source.studentDiscount && !source.access?.discount && (!source.scopedFee || source.scopedFee.scope.reuseMatchingRate === true) && source.rateOverride === void 0 && source.feeProjection?.sourceType !== "automatic-course-rate";
      for (const option of makeupRateRecommendations(row, rows, [], row.billMinutes, eligible)) totals.add(option.amount);
    }
    if (!totals.size) {
      const prior = defaults.filter((m) => mergeMatches(m, row) && mergeCourse({ className: m.course, teacher: m.teacher }) === mergeCourse(row));
      if (prior.some((m) => m.conflict)) return row;
      for (const m of prior) totals.add(m.amount);
    }
    if (totals.size !== 1) return row;
    const [amount] = totals;
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1e7) return row;
    return {
      ...row,
      rate: amount,
      rateUnit: "perClass",
      reviewed: false,
      automaticFeeApplied: true,
      automaticFeeConflict: false,
      feeProjection: { rate: row.rate, rateUnit: row.rateUnit, reviewed: row.reviewed, sourceType: "makeup-course-rate" }
    };
  });
}
function applyReviewedBaseRates(rows, studentId, month) {
  const clean = (l) => !l.deletedAt && !l.dailyDirty && !l.savedFeePending && !l.automaticFeeConflict && !l.billingDecision && !l.feeAllocation && !l.singleIndividual && !l.studentDiscount && !l.access?.discount && !l.scopedFee?.review && !/할인|무료|면제|환불|차감|별도\s*청구|미청구|금액\s*(?:예외|미정)|일회성|이번만/.test([l.note, l.reason].join(" "));
  const groups = /* @__PURE__ */ new Map();
  const key = (l) => JSON.stringify([mergeCourse(l), mergeTeacher(l.teacher), actualLessonMinutes(l)]);
  for (const l of rows) {
    if (l.studentId !== studentId || l.date.slice(0, 7) !== month || l.deletedAt) continue;
    const k = key(l), group = groups.get(k);
    if (group) group.push(l);
    else groups.set(k, [l]);
  }
  return rows.map((row) => {
    if (row.studentId !== studentId || row.date.slice(0, 7) !== month || !["regular", "cancel", "absenceMakeup"].includes(row.kind) || !clean(row) || row.rate != null || row.rateOverride !== void 0 || row.scopedFee || row.feeProjection || row.feeScopeIsolation || row.access?.billingAuthoritative || estimatedCharge(row) !== null || !row.billMinutes || row.billMinutes !== row.sourceMinutes || row.billMinutes !== actualLessonMinutes(row)) return row;
    const peers = groups.get(key(row)) || [];
    const adjacent = (l) => rows.some((other) => !other.deletedAt && other.id !== l.id && other.studentId === l.studentId && other.date === l.date && mergeTeacher(other.teacher) === mergeTeacher(l.teacher) && mergeCourse(other) === mergeCourse(l) && other.start <= l.end && other.end >= l.start);
    if (adjacent(row)) return row;
    const amounts = /* @__PURE__ */ new Set(), dates = /* @__PURE__ */ new Set();
    let monthly = false;
    for (const peer of peers) {
      if (peer.id === row.id || !["regular", "cancel"].includes(peer.kind) || peer.billMinutes !== row.billMinutes || peer.sourceMinutes !== row.billMinutes) continue;
      const amount2 = estimatedCharge(peer);
      if (amount2 === null) continue;
      amounts.add(amount2);
      const scope = peer.scopedFee?.scope;
      if (scope && scope.identity.course === mergeCourse(row) && (scope.protectedLessonIds?.includes(row.id) || scope.protectedThrough && row.date <= scope.protectedThrough)) return row;
      if (!scope || !clean(peer) || !scope.repairSnapshots?.[peer.id] || scope.allocation || scope.withdrawn || scope.reuseMatchingRate === false || scope.valueMode !== "base" || !["occurrence", "month"].includes(scope.scope) || !scope.identity.course || !scope.identity.teacher || row.date < scope.effectiveFrom || row.date > scope.effectiveThrough || peer.date >= row.date || adjacent(peer)) continue;
      if (scope.scope === "month") monthly = true;
      if (peer.kind === "regular") dates.add(peer.date);
    }
    if (amounts.size !== 1 || !monthly && dates.size < 2) return row;
    const [amount] = amounts;
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1e7) return row;
    const result = {
      ...row,
      rate: amount,
      rateUnit: "perClass",
      reviewed: false,
      automaticFeeApplied: true,
      feeProjection: {
        rate: row.rate,
        rateUnit: row.rateUnit,
        reviewed: row.reviewed,
        sourceType: row.kind === "absenceMakeup" ? "makeup-course-rate" : "automatic-course-rate"
      }
    };
    return estimatedCharge(result) === amount ? result : row;
  });
}
function applyFees(store, studentId, month, assignments, merges = []) {
  const scopedAssignments = assignments.map((a) => a.feeScope ? { ...a, feeScope: { ...a.feeScope, studentId } } : a);
  const defaults = merges.filter((row) => row.sourceType === "prior-confirmed-rate");
  const explicit = merges.filter((row) => row.sourceType !== "prior-confirmed-rate");
  return {
    ...store,
    lessons: applyReviewedBaseRates(applyMakeupRates(automaticCourseFees(store.lessons.map((l) => {
      const { feeGroupId: _feeGroupId, automaticFeeApplied: _automatic, automaticFeeConflict: _conflict, ...base } = l;
      if (base.studentId !== studentId || !base.date.startsWith(month)) return l;
      if (l.singleIndividual) return l;
      if (base.kind === "free" && base.billMinutes === 0) return base;
      const occurrenceRates = base.kind === "absenceMakeup" ? scopedAssignments.filter((a2) => a2.kind === "lesson" && a2.target === base.id && (!a2.feeScope || a2.feeScope.scope === "occurrence")) : scopedAssignments;
      let scoped = selectFeeScope(occurrenceRates, base);
      if (scoped && (scoped.review || scoped.scope.scope === "occurrence" || base.rate === null && base.rateOverride === void 0 && !(base.source === "access-history" && base.access?.billingAuthoritative))) {
        let { amount, rateUnit } = scoped.scope;
        const confirmed = !scoped.review && scoped.scope.scope === "occurrence" && occurrenceRates.find((a2) => a2.source === "billing-confirmation" && a2.target === base.id && a2.feeScope === scoped.scope);
        if (confirmed) {
          const newerEdit = Date.parse(base.draftUpdatedAt || "") > Date.parse(confirmed.updatedAt) && base.rateOverride !== void 0 && base.rateOverride === base.rate;
          amount = newerEdit ? base.rateOverride : confirmed.amount;
          rateUnit = (newerEdit ? base.rateUnit : confirmed.rateUnit) || "perHour";
          if (newerEdit) {
            const minutes = base.kind === "cancel" ? actualLessonMinutes(base) : base.billMinutes;
            if (minutes != null) {
              const total = rateUnit === "perHour" ? Math.round(amount * minutes / 60) : amount;
              scoped = { ...scoped, scope: { ...scoped.scope, amount: total, rateUnit: "perClass" } };
            }
          }
        }
        return {
          ...base,
          studentDiscount: void 0,
          scopedFee: scoped,
          automaticFeeConflict: scoped.review,
          rate: amount,
          rateUnit,
          reviewed: false,
          feeProjection: base.feeProjection || { rate: base.rate, rateUnit: base.rateUnit, reviewed: base.reviewed, sourceType: "scoped-fee" }
        };
      }
      if (base.kind === "absenceMakeup") {
        const assigned = feeAssignment(occurrenceRates, base);
        if (assigned && (base.rateOverride === void 0 || base.rateOverrideAgainst !== assigned.updatedAt))
          return { ...base, rate: assigned.amount, rateUnit: assigned.rateUnit || "perHour", feeProjection: { rate: base.rate, rateUnit: base.rateUnit, reviewed: base.reviewed, sourceType: "daily-fee-override" } };
        return base;
      }
      const merge = explicit.find((row) => mergeMatches(row, base));
      const grouped = merge ? { ...base, feeGroupId: merge.id, ...merge.scope === "month" ? { feeScopeIsolation: true } : {} } : base;
      if (["absence", "cancelMakeup", "lateMakeup", "free"].includes(grouped.kind)) {
        const savedZeroOverride = grouped.rateOverride === 0 && grouped.rate === 0 && grouped.billMinutes === 0;
        return merge || savedZeroOverride ? {
          ...grouped,
          feeProjection: grouped.feeProjection || {
            rate: grouped.rate,
            reviewed: grouped.reviewed,
            rateUnit: grouped.rateUnit,
            sourceType: savedZeroOverride ? "daily-fee-override" : "bulk-fee-override"
          }
        } : grouped;
      }
      const a = (merge ? void 0 : feeAssignment(assignments, grouped)) || (merge ? {
        kind: "lesson",
        target: grouped.id,
        rateId: merge.id,
        amount: merge.amount,
        rateUnit: merge.rateUnit,
        label: merge.course,
        updatedBy: merge.updatedBy,
        updatedAt: merge.updatedAt,
        sourceType: "bulk-fee-override"
      } : void 0);
      const dailyOverride = grouped.rateOverride;
      const activeDailyOverride = typeof dailyOverride === "number" && Number.isSafeInteger(dailyOverride) && dailyOverride >= 0 && grouped.rate === dailyOverride && (!a || grouped.rateOverrideAgainst === (a.updatedAt || ""));
      if (grouped.source === "access-history" && grouped.access?.billingAuthoritative && activeDailyOverride) {
        return {
          ...grouped,
          feeProjection: grouped.feeProjection || {
            rate: grouped.rate,
            reviewed: grouped.reviewed,
            rateUnit: grouped.rateUnit,
            sourceType: "daily-fee-override"
          }
        };
      }
      if (grouped.source === "access-history" && grouped.access?.billingAuthoritative && a?.sourceType !== "bulk-fee-override") return grouped;
      if (grouped.rateOverride !== void 0 && !merge && (!a || a.updatedAt === (grouped.rateOverrideAgainst || "")))
        return { ...grouped, rate: grouped.rateOverride };
      if (!a && grouped.kind === "late") {
        const recovered = lateRegularRateCandidate(grouped, store.lessons, (row) => {
          if (!reusableLegacyEvidence(row) || selectFeeScope(scopedAssignments, row)) return null;
          const rowAssignment = feeAssignment(assignments, row);
          const override = row.rateOverride;
          const activeOverride = typeof override === "number" && Number.isSafeInteger(override) && override >= 0 && (!rowAssignment || rowAssignment.updatedAt === (row.rateOverrideAgainst || ""));
          if (activeOverride) return { amount: override, rateUnit: row.rateUnit || "perHour", preferOverAccess: true };
          if (rowAssignment) return {
            amount: rowAssignment.amount,
            rateUnit: rowAssignment.rateUnit || "perHour",
            preferOverAccess: rowAssignment.sourceType === "bulk-fee-override"
          };
          const amount = row.rate;
          return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 ? { amount, rateUnit: row.rateUnit || "perHour" } : null;
        });
        if (recovered) return {
          ...grouped,
          feeProjection: grouped.feeProjection || {
            rate: grouped.rate,
            reviewed: grouped.reviewed,
            rateUnit: grouped.rateUnit,
            sourceType: "late-regular-recovery"
          },
          rate: recovered.amount,
          rateUnit: recovered.rateUnit,
          reviewed: false
        };
      }
      if (!a) return grouped;
      return {
        ...grouped,
        feeProjection: grouped.feeProjection || {
          rate: grouped.rate,
          reviewed: grouped.reviewed,
          rateUnit: grouped.rateUnit,
          ...a.sourceType ? { sourceType: a.sourceType } : {}
        },
        rate: a.amount,
        rateUnit: a.rateUnit || "perHour",
        reviewed: false
      };
    }), studentId, month).map((row) => {
      if (row.studentId !== studentId || !row.date.startsWith(month) || row.deletedAt || row.scopedFee || row.singleIndividual || row.rateOverride !== void 0 || row.automaticFeeConflict || estimatedCharge(row) !== null || row.rate !== null || !["regular", "late", "cancel", "special"].includes(row.kind) || row.billMinutes !== actualLessonMinutes(row) || !row.billMinutes || Number(row.access?.discount || 0) || /할인|무료|면제|환불|차감|금액\s*예외|일회성|이번만/.test([row.note, row.reason].join(" ")))
        return row;
      const prior = defaults.find((value) => mergeMatches(value, row));
      if (!prior) return row;
      if (prior.conflict) return { ...row, automaticFeeConflict: true };
      if (!Number.isSafeInteger(prior.amount) || prior.amount <= 0) return row;
      return {
        ...row,
        rate: prior.amount,
        rateUnit: "perClass",
        reviewed: false,
        automaticFeeApplied: true,
        feeProjection: row.feeProjection || { rate: row.rate, rateUnit: row.rateUnit, reviewed: row.reviewed, sourceType: "prior-confirmed-rate" }
      };
    }), studentId, month, scopedAssignments, defaults), studentId, month)
  };
}
function applyFeePeriods(store, studentId, periods) {
  return Object.entries(periods).reduce((next, [month, period]) => applyFees(next, studentId, month, period.assignments, period.merges || []), store);
}
function feeClassKey3(value) {
  return String(value).trim().replace(/\s+/g, "").replace(/-?\d+(?:\.\d+)?h$/i, "").replace(/\(([^)]+)\)/g, "-$1").replace(/개별정규/g, "\uAC1C\uBCC4").replace(/T(?=-|$)/gi, "").replace(/--+/g, "-");
}
function inheritFees(period, baseline, month) {
  const inherited = (baseline?.assignments || []).filter(
    (a) => a.sourceMonth <= month && !(period.suppressedTargets || []).includes(feeClassKey3(a.target)) && !period.assignments.some(
      (x) => x.kind === "class" && feeClassKey3(x.target) === feeClassKey3(a.target)
    )
  );
  return { ...period, assignments: [...inherited, ...period.assignments] };
}
function recoverIssueFees(issues, month, period) {
  const recovered = [];
  for (const issue of issues) {
    if (issue.type !== "fee" || issue.status !== "open" || !issue.studentId) continue;
    const evidence = (issue.evidence || []).filter((e2) => e2.sourceMonth === month);
    if (!evidence.length || evidence.some((e2) => e2.unit !== "perClass" || !Number.isInteger(e2.rate) || e2.rate <= 0 || !(e2.hours > 0))) continue;
    if ((issue.reasons || []).some((r) => /할인|형제|학생 연결|비정형|수업 구분/.test(r))) continue;
    const signatures = new Set(evidence.map((e2) => `${e2.rate}|${e2.hours}|${feeClassKey3(e2.className)}`));
    if (signatures.size !== 1) continue;
    const e = evidence[0], target = feeClassKey3(e.className);
    if ((period.suppressedTargets || []).some((t) => feeClassKey3(t) === target) || (period.assignments || []).some((a) => a.kind === "class" && feeClassKey3(a.target) === target)) continue;
    recovered.push({ kind: "class", target, rateId: `recovered-${issue.id}`, amount: e.rate, rateUnit: "perClass", durationHours: e.hours, label: e.className, updatedAt: issue.createdAt || "", updatedBy: "\uC6D0\uBCF8 \uD68C\uB2F9 \uB2E8\uAC00 \uBCF5\uAD6C", sourceMonth: month });
  }
  return recovered.filter((a) => recovered.every((b) => b.target !== a.target || b.amount === a.amount && b.durationHours === a.durationHours));
}
var discountCourseKey = (l) => {
  const i = automaticCourseIdentity(l);
  return i ? JSON.stringify([i.teacher, i.type, mergeCourse(l)]) : "";
};
var discountStart = (p) => p.startDate ?? p.month + "-01";
function discountOnDay(p, day) {
  return (p?.timeline ?? (p ? [p] : [])).filter((item) => discountStart(item) <= day).at(-1);
}
function applyStudentDiscounts(rows, studentId, month, period) {
  if (!period) return rows;
  return rows.map((l) => {
    if (l.studentId !== studentId || !l.date.startsWith(month) || l.deletedAt) return l;
    const policy = discountOnDay(period, l.date);
    if (!policy) return l;
    if (l.scopedFee?.review || l.scopedFee?.scope.valueMode === "final") {
      const { studentDiscount, ...clean } = l;
      return clean;
    }
    const { studentDiscount: old, ...base } = l;
    let priced = base;
    const identity = automaticCourseIdentity(base);
    const special = policy.specialHourly !== null && identity?.type === "\uAC1C\uBCC4" && !base.singleIndividual && ["regular", "late", "cancel", "absence", "cancelMakeup", "lateMakeup", "free"].includes(base.kind);
    const course = policy.courses.find((c) => c.key === discountCourseKey(base));
    const target = policy.targetType ?? "all";
    const matches = target === "all" || target === identity?.type || target === "\uD2B9\uAC15" && (base.kind === "special" || identity?.type.split("\xB7").includes("\uD2B9\uAC15"));
    const percent = course?.percent ?? (matches ? policy.percent : 0);
    if (!special && !percent) return base;
    if (base.scopedFee) {
      const amount2 = estimatedCharge(base);
      if (amount2 === null || amount2 === 0) return base;
      const minutes = base.kind === "cancel" ? base.scopedFee.scope.allocation?.minutes ?? base.scopedFee.scope.identity.actualMinutes : base.billMinutes;
      const discountBase = special && minutes !== null ? Math.round(policy.specialHourly * minutes / 60) : amount2;
      return { ...base, studentDiscount: { base: amount2, amount: Math.round(discountBase * (100 - percent) / 100), percent, reason: course?.reason || policy.reason, month: policy.month, special } };
    }
    if (special) {
      priced = { ...base, automaticFeeConflict: false, rate: policy.specialHourly, rateUnit: "perHour", reviewed: false, feeGroupId: base.feeGroupId || "student-special", feeProjection: { ...base.feeProjection || { rate: base.rate, rateUnit: base.rateUnit, reviewed: base.reviewed }, sourceType: ["absence", "cancelMakeup", "lateMakeup", "free"].includes(base.kind) ? "bulk-fee-override" : "student-special-rate" } };
    }
    const amount = estimatedCharge(priced);
    if (amount === null || amount === 0 || !special && percent === 0) return priced;
    const result = Math.round(amount * (100 - percent) / 100);
    return { ...priced, studentDiscount: { base: amount, amount: result, percent, reason: course?.reason || policy.reason, month: policy.month, special } };
  });
}
var positiveMinutes = (value) => Number.isInteger(value) && value > 0 && value <= 1440;
function matchingRegularBillMinutes(lesson, rows) {
  if (!lesson || lesson.kind !== "late" || lesson.billMinutes !== null && lesson.billMinutes !== void 0) return null;
  const identity = mergeIdentity(lesson), month = String(lesson.date || "").slice(0, 7);
  if (!identity || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const amounts = new Set((rows || []).filter((row) => {
    const candidate = mergeIdentity(row);
    return row && !row.deletedAt && row.kind === "regular" && row.studentId === lesson.studentId && String(row.date || "").slice(0, 7) === month && candidate && candidate.course === identity.course && candidate.teacher === identity.teacher && candidate.actualMinutes === identity.actualMinutes && positiveMinutes(row.billMinutes);
  }).map((row) => row.billMinutes));
  return amounts.size === 1 && amounts.has(identity.actualMinutes) ? identity.actualMinutes : null;
}
function contractMinutes(name) {
  const match = /(?:^|[-\s])(\d+(?:\.\d+)?)\s*h\b/i.exec(name);
  const n = match ? Math.round(Number(match[1]) * 60) : NaN;
  return Number.isSafeInteger(n) && n > 0 && n <= 1440 ? n : null;
}
function automaticBillingTime(rows) {
  const base = rows.map((l) => {
    if (l.billMinutes !== null && l.billMinutes !== void 0) return l;
    const free = ["absence", "cancelMakeup", "lateMakeup", "free"].includes(
      l.kind
    );
    const contract = contractMinutes(l.className);
    const bill = free ? 0 : l.kind === "regular" || l.kind === "absenceMakeup" ? l.sourceMinutes : l.kind === "cancel" ? contract ?? l.sourceMinutes : null;
    return bill === null ? l : { ...l, billMinutes: bill, autoBill: true };
  });
  const used = /* @__PURE__ */ new Set();
  return base.map((l) => {
    if (l.billMinutes !== null && l.billMinutes !== void 0 || l.kind !== "late") return l;
    const contract = contractMinutes(l.className);
    const inferred = contract === null ? matchingRegularBillMinutes(l, base) : null;
    const total = contract ?? inferred;
    if (total === null) return l;
    const identity = inferred === null ? null : mergeIdentity(l);
    const key = identity ? JSON.stringify([l.studentId, l.date, identity.course, identity.teacher, identity.actualMinutes]) : JSON.stringify([l.studentId, l.date, l.className, l.teacher]);
    const allocated = base.filter(
      (x) => x.studentId === l.studentId && x.date === l.date && (identity ? (() => {
        const candidate = mergeIdentity(x);
        return candidate && candidate.course === identity.course && candidate.teacher === identity.teacher && candidate.actualMinutes === identity.actualMinutes;
      })() : x.className === l.className && x.teacher === l.teacher)
    ).reduce((s, x) => s + (x.billMinutes ?? 0), 0);
    const minutes = used.has(key) ? 0 : Math.max(0, total - allocated);
    used.add(key);
    return { ...l, billMinutes: minutes, autoBill: true };
  });
}
function continuousLessons(rows) {
  const buckets = /* @__PURE__ */ new Map();
  for (const row of rows.filter((l) => !l.deletedAt)) {
    const bucketKey = JSON.stringify([row.studentId, row.date, mergeTeacher(row.teacher), mergeCourse(row)]);
    const bucket = buckets.get(bucketKey) || [];
    bucket.push(row);
    buckets.set(bucketKey, bucket);
  }
  const groups = [];
  for (const bucket of buckets.values()) {
    const bucketGroups = [];
    for (const row of bucket.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.id.localeCompare(b.id))) {
      const previous = bucketGroups.at(-1), last = previous?.at(-1);
      if (last && compatibleSessionAttendance(last.kind, row.kind) && last.end === row.start) previous.push(row);
      else bucketGroups.push([row]);
    }
    groups.push(...bucketGroups);
  }
  return groups.map((members) => {
    const safe = members.every((l) => !!automaticCourseIdentity(l) && l.kind === "regular" && actualLessonMinutes(l) === l.sourceMinutes && l.billMinutes === l.sourceMinutes && estimatedCharge(l) !== null && (l.rateUnit || "perHour") === "perHour" && !l.automaticFeeConflict) && new Set(members.map((l) => estimatedCharge(l) / l.sourceMinutes)).size === 1;
    const key = JSON.stringify(members.map((l) => {
      const source = l.feeProjection ? { ...l, ...l.feeProjection } : l;
      return [source.id, source.studentId, source.date, source.start, source.end, source.className, source.teacher, source.kind, attendanceIdentity(source.status), source.sourceMinutes, source.billMinutes, source.rate, source.rateUnit || "perHour", source.rateOverride, source.note];
    }));
    const mixedAttendance = new Set(members.map((l) => l.kind)).size > 1;
    return { key, rows: members, ambiguous: members.length > 1 && !safe, reason: !safe ? mixedAttendance ? "\uD55C \uD68C\uCC28\uC758 \uC5EC\uB7EC \uCD9C\uACB0 \uAD6C\uAC04\uC778\uC9C0 \uD655\uC778\uD558\uC138\uC694. \uC6D0\uBCF8 \uCD9C\uACB0\uACFC \uC778\uC815\uC2DC\uC218\uB294 \uC720\uC9C0\uB429\uB2C8\uB2E4." : "\uCD9C\uACB0\xB7\uC2DC\uC218\xB7\uB2E8\uAC00 \uB610\uB294 \uD68C\uB2F9 \uCCAD\uAD6C \uAE30\uC900\uC744 \uD655\uC778\uD558\uC138\uC694." : "" };
  }).sort((a, b) => a.rows[0].studentId.localeCompare(b.rows[0].studentId) || a.rows[0].date.localeCompare(b.rows[0].date) || a.rows[0].start.localeCompare(b.rows[0].start) || a.rows[0].id.localeCompare(b.rows[0].id));
}
function sessionEvidenceKey(members) {
  return JSON.stringify(members.map((l) => {
    const source = l.feeProjection ? { ...l, ...l.feeProjection } : l;
    return [source.id, source.studentId, source.date, source.start, source.end, source.className, source.teacher, source.kind, attendanceIdentity(source.status), source.sourceMinutes, source.billMinutes, source.rate, source.rateUnit || "perHour", source.rateOverride, source.note];
  }));
}
var NovemberSessionPolicy = (() => {
  var B = Object.defineProperty;
  var H = Object.getOwnPropertyDescriptor;
  var Q = Object.getOwnPropertyNames;
  var W = Object.prototype.hasOwnProperty;
  var X = (t, s) => {
    for (var n in s) B(t, n, { get: s[n], enumerable: true });
  }, Y = (t, s, n, r) => {
    if (s && typeof s == "object" || typeof s == "function") for (let d of Q(s)) !W.call(t, d) && d !== n && B(t, d, { get: () => s[d], enumerable: !(r = H(s, d)) || r.enumerable });
    return t;
  };
  var Z = (t) => Y(B({}, "__esModule", { value: true }), t);
  var ne = {};
  X(ne, { applySessionEvidence: () => te, sessionEvidence: () => G });
  function K(t, s = false) {
    return s && t === "24:00" ? 1440 : typeof t != "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? null : Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  }
  function U(t, s) {
    let n = K(t), r = K(s, true);
    return n !== null && r !== null && r > n ? r - n : null;
  }
  var q = (t) => String(t || "").trim().replace(/\s+/g, "").replace(/-?\d+(?:\.\d+)?h$/i, "").replace(/\(([^)]+)\)/g, "-$1").replace(/개별정규/g, "\uAC1C\uBCC4").replace(/T(?=-|$)/gi, "").replace(/--+/g, "-");
  function m(t) {
    let s = (r) => String(r || "").replace(/^(\d):/, "0$1:"), n = U(s(t?.start), s(t?.end));
    return Number.isInteger(n) && n > 0 && n <= 720 ? n : null;
  }
  function h(t) {
    return String(t || "").trim().replace(/\s+/g, "").replace(/T$/i, "");
  }
  function I(t) {
    let s = h(t?.teacher), n = String(t?.className || "").trim();
    if (s) {
      let d = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      n = n.replace(new RegExp(`\\(${d}T?\\)`, "gi"), "").replace(new RegExp(`(?:^|[-\\s])${d}T?(?=[-\\s]|$)`, "gi"), "-");
    }
    return q(n).replace(/(?:-|\s)?\d+(?:\.\d+)?시간$/i, "").replace(/[\s_]+/g, "-").replace(/--+/g, "-").replace(/^-|-$/g, "").replace(/^(국어|영어|수학|과학|사회)(개별|1:1|2:1|3:1)/, "$1-$2");
  }
  function L(t) {
    let s = h(t?.teacher), n = m(t), r = String(t?.className || "").replace(/\s*:\s*/g, ":").replace(/개별\s*정규/g, "\uAC1C\uBCC4"), d = [...new Set(r.match(/\d+:\d+/g) || [])], y = [.../* @__PURE__ */ new Set([...r.match(/특강|컨설팅|수행평가|그룹|보충|자습/g) || [], ...t.kind === "special" ? ["\uD2B9\uAC15"] : []])].sort();
    if (d.length > 1) return null;
    let u = [t.singleIndividual ? "1\uBA85\uAC1C\uBCC4" : d[0] || (/1명개별/.test(r) ? "1\uBA85\uAC1C\uBCC4" : /개별/.test(r) ? "\uAC1C\uBCC4" : /정규/.test(r) ? "\uC815\uADDC" : ""), ...y].filter(Boolean).join("\xB7");
    return !s || /^(미입력|미정|강사미상|없음|-)$/i.test(s) || !u || n === null ? null : { teacher: s, type: u, actualMinutes: n };
  }
  var C = (t) => /(?:기존|원래).{0,90}(?:오늘만|변경|옮[겨김]|수정)|(?:시간|일정)\s*(?:변경|이동)\s*(?:확정|하여|으로|완료)/su.test(t), J = (t) => /(?:별도|별개|다른)\s*수업|(?:추가\s*(?:수업|진행)|(?:주간|수업)\s*추가)|미진행.{0,25}(?:보충|보강)/su.test(t);
  var x = (t) => ["regular", "late"].includes(t.kind), z = (t) => ["absence", "cancel"].includes(t.kind), M = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)), l = (t, s) => ({ decision: t, note: s }), g = () => l("review", "\uC6D0\uB798 \uD68C\uCC28\uC640 \uB2F9\uC77C \uBCC0\uACBD \uB0B4\uC5ED\uC744 \uD568\uAED8 \uD655\uC778\uD558\uC138\uC694."), w = /(?<![\d/:])(2[0-3]|[01]?\d)(?::([0-5]\d))?\s*(?:시)?\s*[-~–→]\s*(2[0-3]|[01]?\d)(?::([0-5]\d))?\s*시?/g;
  function ee(t, s, n) {
    return [...t.matchAll(w)].map((r) => {
      let d = +r[1] * 60 + (+r[2] || 0), y = +r[3] * 60 + (+r[4] || 0);
      return [0, 720].map((p) => [d + p, y + p]).filter(([p, u]) => u > p && u <= 1440).sort((p, u) => Math.abs(p[0] - s) + Math.abs(p[1] - n) - Math.abs(u[0] - s) - Math.abs(u[1] - n))[0];
    }).filter(Boolean);
  }
  var b = (t, s) => t[0] === s[0] && t[1] === s[1], P = /(?:시간|일정)(?:을|이|대)?\s*(?:옮[겨긴김기]|이동|변경)|(?:으로|로)\s*(?:옮[겨긴김기]|시간\s*변경)/;
  function G(t, s) {
    if (t.length < 2) return null;
    let n = t[0], r = t.at(-1), d = M(n.start), y = M(r.end), p = [d, y], u = L(n);
    if (!u || t.some((e, o) => e.deletedAt || e.studentId !== n.studentId || e.date !== n.date || h(e.teacher) !== u.teacher || L(e)?.type !== u.type || o && t[o - 1].end !== e.start)) return null;
    if (new Set(t.map(I)).size > 1) return l("separate", "\uBC18\uBA85\uC5D0 \uAE30\uB85D\uB41C \uACFC\uBAA9 \uB610\uB294 \uACFC\uC815\uC774 \uB2E4\uB985\uB2C8\uB2E4.");
    let i = [...new Set(t.map((e) => String(e.note || "")))].join(`
`);
    if (/(?:여부|시간|수업|추가|변경).{0,15}(?:미정|불명|인지\s*확인|여부\s*확인)|조퇴\s*(?:아님|예정|취소)|지각\s*(?:아님|취소)/.test(i)) return g();
    if (J(i)) return l("separate", "\uBE44\uACE0\uC5D0 \uBCC4\uB3C4 \uC218\uC5C5\xB7\uCD94\uAC00 \uC9C4\uD589 \uB610\uB294 \uBBF8\uC9C4\uD589\uBD84 \uBCF4\uCDA9\uC774 \uBA85\uC2DC\uB418\uC5B4 \uC788\uC2B5\uB2C8\uB2E4.");
    let f = ee(i, d, y), R = C(i) || P.test(i) || f.length >= 2 && /(?:에서|대신|→)/.test(i);
    if (R && f.length >= 2 && t.length === 2 && t.every((e) => f.some((o) => b(o, [M(e.start), M(e.end)]))) && !/(?:여부|미정|변경\s*없|변경\s*아님)/.test(i)) return l("separate", "\uAE30\uC874 \uD68C\uCC28\uC640 \uC62E\uAE34 \uD68C\uCC28\uC758 \uC2DC\uAC04\uB300\uAC00 \uB450 \uC6D0\uBCF8 \uAD6C\uAC04\uACFC \uAC01\uAC01 \uC77C\uCE58\uD569\uB2C8\uB2E4.");
    if (!t.every((e) => x(e) || z(e))) return null;
    let k = t.filter(x), v = t.filter(z);
    if (!v.length || !k.length) {
      if (C(i) || P.test(i)) return g();
      let e = t.every((a) => a.kind === "regular"), o = t.every((a) => a.kind === "absence");
      if ((e || o) && t.every((a) => m(a) === a.sourceMinutes && !a.rateOverride && !a.singleIndividual && !a.automaticFeeConflict) && !/(?:보충|추가|할인|환불|미정)/.test(i)) {
        let a = s.filter((c) => c.studentId === n.studentId && c.date !== n.date && Math.abs(Date.parse(c.date) - Date.parse(n.date)) <= 24192e5 && !c.deletedAt && x(c) && h(c.teacher) === u.teacher && I(c) === I(n) && c.start === n.start && c.end === r.end && m(c) === c.sourceMinutes && !c.attendanceSplit), T = o && !!n.note?.trim() && t.every((c) => (c.note || "").replace(/[^가-힣0-9]/g, "") === (n.note || "").replace(/[^가-힣0-9]/g, ""));
        if ((e && a.length >= 2 || T && a.length >= 1) && !s.some((c) => c.studentId === n.studentId && c.date === n.date && !c.deletedAt && !t.some((_) => _.id === c.id) && h(c.teacher) === u.teacher && c.start < r.end && c.end > n.start)) return l("group", "\uAC19\uC740 \uD559\uC0DD\xB7\uAC15\uC0AC\xB7\uACFC\uBAA9\uC758 \uC804\uCCB4 \uD68C\uCC28 \uC2DC\uAC04\uB300\uAC00 \uC77C\uCE58\uD558\uACE0 \uAD6C\uAC04\uBCC4 \uCD9C\uACB0\uC774 \uAC19\uC2B5\uB2C8\uB2E4.");
      }
      return n.kind === "late" && n.status === "\uC9C0\uAC01" && t.slice(1).every((a) => a.kind === "regular") && /지각|늦게.*등원/.test(i) ? C(i) || P.test(i) || /추가|특강|보충|할인|미정/.test(i) || t.some((a) => a.automaticFeeConflict || m(a) !== a.sourceMinutes) || s.some((a) => !t.some((T) => T.id === a.id) && !a.deletedAt && a.studentId === n.studentId && a.date === n.date && x(a) && a.start < r.end && a.end > n.start) ? g() : l("group", "\uCCAB \uAD6C\uAC04\uC758 \uC9C0\uAC01 \uCD9C\uACB0\uC774 \uAC19\uC740 \uC218\uC5C5\uC758 \uCD9C\uC11D \uAD6C\uAC04\uC73C\uB85C \uC774\uC5B4\uC9D1\uB2C8\uB2E4.") : null;
    }
    if (k.length !== 1 || t.length !== 2) return g();
    let $ = k[0], A = [M($.start), M($.end)];
    if (R) return f.length >= 2 && b(f[0], p) && b(f[1], A) ? l("group", "\uC6D0\uB798 \uC218\uC5C5 \uC2DC\uAC04 \uC548\uC5D0\uC11C \uC77C\uBD80 \uAD6C\uAC04\uB9CC \uC9C4\uD589\uD588\uB2E4\uACE0 \uBE44\uACE0\uC5D0 \uAE30\uB85D\uB418\uC5B4 \uC788\uC2B5\uB2C8\uB2E4.") : f.length >= 2 && f.some((e) => b(e, A)) && f.some((e) => !b(e, A) && !b(e, p)) ? l("separate", "\uAE30\uC874 \uC2DC\uAC04\uACFC \uC62E\uAE34 \uC218\uC5C5 \uC2DC\uAC04\uC774 \uBE44\uACE0\uC5D0 \uAD6C\uBD84\uB418\uC5B4 \uC788\uC2B5\uB2C8\uB2E4.") : /(?:옮[겨긴김기]|시간\s*이동|일정\s*이동)/.test(i) && !/(?:예정|문의|희망|검토)/.test(i) ? l("separate", "\uAE30\uC874 \uD68C\uCC28\uC758 \uC2DC\uAC04\uC744 \uC62E\uAE34 \uAE30\uB85D\uC785\uB2C8\uB2E4.") : g();
    if (t.some((e) => m(e) !== e.sourceMinutes) || t.some((e) => z(e) && e.status === "\uCD9C\uC11D")) return null;
    if (t.some((e) => e.singleIndividual || e.rateOverride != null || e.automaticFeeConflict) || /할인|환불|면제|별도\s*청구|무료|미정/.test(i)) return g();
    let V = new Set(t.map((e) => e.id));
    if (s.some((e) => !e.deletedAt && e.studentId === n.studentId && e.date === n.date && !V.has(e.id) && (x(e) || h(e.teacher) === u.teacher) && e.start < r.end && e.end > n.start) || /특강|보충|보강/.test(i)) return g();
    let S = s.filter((e) => !e.deletedAt && e.studentId === n.studentId && e.date !== n.date && Math.abs(Date.parse(e.date) - Date.parse(n.date)) <= 28 * 864e5 && new Date(e.date).getUTCDay() === new Date(n.date).getUTCDay() && h(e.teacher) === u.teacher && I(e) === I(n) && x(e) && !e.attendanceSplit && e.start < r.end && e.end > n.start && m(e) === e.sourceMinutes && !s.some((o) => o.id !== e.id && !o.deletedAt && o.studentId === e.studentId && o.date === e.date && h(o.teacher) === u.teacher && o.start <= e.end && o.end >= e.start)), E = S.filter((e) => e.start === n.start && M(e.end) < y && v[0] === n || e.end === r.end && M(e.start) > d && v[0] === r), F = A[1] - A[0];
    if (v[0].kind === "absence" && E.length && S.every((e) => m(e) === F) && E.some((e) => m(e) === F) && !/(?:조퇴|중간에|나머지|부분\s*결석)/.test(i)) return l("separate", "\uD1B5\uC0C1 \uD68C\uCC28\uC758 \uC2DC\uAC04\uC774 \uC55E\uB4A4\uB85C \uC774\uB3D9\uD588\uC2B5\uB2C8\uB2E4. \uCD9C\uC11D \uAD6C\uAC04\uC774 \uC815\uADDC \uD68C\uCC28 \uAE38\uC774\uC640 \uAC19\uACE0 \uAE30\uC874 \uC2DC\uAC04\uC758 \uC794\uC5EC \uAD6C\uAC04\uC740 \uACB0\uC11D\uC608\uACE0\uC785\uB2C8\uB2E4.");
    let O = S.filter((e) => e.start === n.start && e.end === r.end), N = O.length >= 2 || O.some((e) => e.rate > 0), D = f.some((e) => b(e, A)) && /오늘만|이날만/.test(i);
    if (D && !N) return g();
    if (v[0] === r && /조퇴|일찍\s*(?:귀가|하원)/.test(i)) return l("group", "\uCD9C\uC11D \uB4A4 \uC870\uD1F4\uB85C \uB0A8\uC740 \uC2DC\uAC04\uC758 \uCD9C\uACB0\uC774 \uB098\uB25C \uD55C \uD68C\uCC28\uC785\uB2C8\uB2E4.");
    if (v[0] === n && !D && /지각|늦[게었]|늦은\s*등원/.test(i) && (/지각|늦/.test(n.note || "") || N)) return l("group", "\uC55E \uAD6C\uAC04\uC758 \uBBF8\uCD9C\uC11D\uACFC \uB4A4 \uAD6C\uAC04\uC758 \uCD9C\uC11D\uC774 \uC9C0\uAC01 \uAE30\uB85D\uC73C\uB85C \uC774\uC5B4\uC9D1\uB2C8\uB2E4.");
    if (new Set(s.filter((e) => !e.deletedAt && e.kind === "regular" && e.studentId === n.studentId && e.date.slice(0, 7) === n.date.slice(0, 7) && e.date !== n.date && I(e) === I(n) && h(e.teacher) === u.teacher && m(e) === y - d && e.rate > 0).map((e) => e.rateUnit === "perClass" ? e.rate : Math.round(e.rate * (y - d) / 60))).size > 1) return g();
    let j = S.filter((e) => e.date < n.date).sort((e, o) => o.date.localeCompare(e.date))[0];
    return N && (!S.some((e) => e.start !== n.start || e.end !== r.end) || D && j?.start === n.start && j?.end === r.end) ? l("group", "\uAC19\uC740 \uC694\uC77C\xB7\uACFC\uBAA9\xB7\uAC15\uC0AC\uC758 \uC628\uC804\uD55C \uD68C\uCC28\uC640 \uC2DC\uC791\xB7\uC885\uB8CC\uAC00 \uC77C\uCE58\uD569\uB2C8\uB2E4.") : S.length && S.every((e) => e.start === $.start && e.end === $.end) ? l("separate", "\uCD9C\uC11D \uAD6C\uAC04\uB9CC\uC73C\uB85C \uAE30\uC874 \uC815\uADDC \uD68C\uCC28\uC758 \uC804\uCCB4 \uC2DC\uAC04\uACFC \uC77C\uCE58\uD569\uB2C8\uB2E4.") : null;
  }
  function te(t, s, n) {
    if (t.rows.length < 2 || n[t.key]) return t;
    let r = G(t.rows, s);
    return r ? { ...t, automaticDecision: r.decision, ambiguous: r.decision === "review", reason: r.note } : t;
  }
  return Z(ne);
})();
function reviewableSessions(rows, decisions) {
  const contracts = effectiveContractSessions(rows, decisions);
  const used = new Set(contracts.flatMap((group) => group.rows.map((row) => row.id)));
  const ordinary = continuousLessons(rows.filter((row) => !used.has(row.id)));
  const singleBuckets = /* @__PURE__ */ new Map();
  const sessions = [...contracts.map((group) => ({ ...group, displayKey: group.key, key: sessionEvidenceKey(group.rows) }))];
  for (const group of ordinary) {
    const row = group.rows[0], identity = automaticCourseIdentity(row);
    if (group.rows.length > 1 || !identity) {
      sessions.push(group);
      continue;
    }
    const key = JSON.stringify([row.studentId, row.date, identity.teacher, identity.type]);
    const bucket = singleBuckets.get(key) ?? [];
    bucket.push(row);
    singleBuckets.set(key, bucket);
  }
  for (const bucket of singleBuckets.values()) {
    let finish2 = function() {
      if (!chain.length) return;
      const multiple = chain.length > 1;
      sessions.push({
        key: sessionEvidenceKey(chain),
        rows: chain,
        manualOnly: multiple,
        ambiguous: multiple,
        reason: multiple ? "\uAD6C\uAC04\uBCC4 \uBE44\uACE0\uC640 \uCD9C\uACB0\uC744 \uD655\uC778\uD574 \uD55C \uD68C\uCC28\uC778\uC9C0 \uACB0\uC815\uD558\uC138\uC694." : ""
      });
    };
    var finish = finish2;
    let chain = [];
    for (const row of bucket) {
      const last = chain.at(-1);
      if (last && (last.end !== row.start || !(last.kind === row.kind || compatibleSessionAttendance(last.kind, row.kind)))) {
        finish2();
        chain = [];
      }
      chain.push(row);
    }
    finish2();
  }
  return sessions.map((g) => NovemberSessionPolicy.applySessionEvidence(g, rows, decisions)).sort((a, b) => a.rows[0].date.localeCompare(b.rows[0].date) || a.rows[0].start.localeCompare(b.rows[0].start));
}
function displayedLessonSessions(rows, decisions) {
  const saved = normalizeSessionDecisions(decisions);
  return reviewableSessions(rows, saved).flatMap((g) => g.rows.length > 1 && (saved[g.key] ?? g.automaticDecision) !== "separate" && (!g.ambiguous || saved[g.key] === "group") ? [g.displayKey ? { ...g, key: g.displayKey } : g] : g.rows.map((row) => ({ key: row.id, rows: [row], ambiguous: false, reason: "" }))).sort((a, b) => a.rows[0].date.localeCompare(b.rows[0].date) || a.rows[0].start.localeCompare(b.rows[0].start));
}
function effectiveContractSessions(rows, saved) {
  const explicit = contractLessonSessions(rows), ids = new Set(explicit.flatMap((s) => s.rows.map((l) => l.id)));
  return [...explicit, ...inferredLessonSessions(rows).filter((s) => s.rows.every((l) => !ids.has(l.id)))].filter((session) => !continuousLessons(session.rows).some((candidate) => saved[candidate.key] === "separate"));
}
function normalizeSessionKey(key) {
  try {
    const rows = JSON.parse(key);
    if (!Array.isArray(rows) || !rows.every(Array.isArray)) return key;
    return JSON.stringify(rows.map((r) => {
      const copy2 = [...r];
      copy2[12] ||= "perHour";
      return copy2;
    }));
  } catch {
    return key;
  }
}
function normalizeSessionDecisions(decisions) {
  return Object.fromEntries(Object.entries(decisions).map(([key, value]) => [normalizeSessionKey(key), value]));
}
function contractLessonSessions(rows) {
  const buckets = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const match = /(?:-|\s)(\d+(?:\.\d+)?)\s*(?:h|시간)\s*$/i.exec(row.className);
    const minutes = match ? Math.round(Number(match[1]) * 60) : 0, actual = actualLessonMinutes(row);
    if (row.deletedAt || row.singleIndividual || !minutes || !actual || actual >= minutes || !["regular", "late", "cancel", "absence"].includes(row.kind) || !automaticCourseIdentity(row)) continue;
    const key = JSON.stringify([row.studentId, row.date, mergeTeacher(row.teacher), mergeCourse(row), minutes]);
    const bucket = buckets.get(key) || { minutes, rows: [] };
    bucket.rows.push(row);
    buckets.set(key, bucket);
  }
  const result = [];
  for (const { minutes, rows: members } of buckets.values()) {
    const sorted = [...members].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    for (let i = 0; i < sorted.length; i++) {
      const group = [sorted[i]];
      let duration = actualLessonMinutes(sorted[i]);
      for (let j = i + 1; j < sorted.length && duration < minutes; j++) {
        if (group.at(-1).end !== sorted[j].start) break;
        group.push(sorted[j]);
        duration += actualLessonMinutes(sorted[j]);
      }
      if (group.length > 1 && duration === minutes && new Set(group.map((l) => l.kind)).size > 1) {
        if (rows.some((l) => !group.some((g) => g.id === l.id) && !l.deletedAt && l.studentId === group[0].studentId && l.date === group[0].date && mergeTeacher(l.teacher) === mergeTeacher(group[0].teacher) && l.start < group.at(-1).end && l.end > group[0].start)) continue;
        result.push({ key: "contract:" + JSON.stringify(group.map((l) => [l.id, l.start, l.end, l.kind, l.className])), rows: group, ambiguous: false, reason: "\uD55C \uD68C\uCC28\uC758 \uCD9C\uACB0 \uAD6C\uAC04", contract: true });
        i += group.length - 1;
      }
    }
  }
  return result;
}
function inferredLessonSessions(rows) {
  const exceptional2 = (l) => l.singleIndividual || l.automaticFeeConflict || l.rateOverride !== void 0 || Number(l.access?.discount || 0) !== 0 || /1\s*명|할인|전과목|무료|면제|환불|차감|보강|보충|조퇴|단축|연장|금액\s*예외/.test([l.className, l.note, l.reason].join(" "));
  const candidates = continuousLessons(rows);
  const evidence = rows.filter((l) => !l.deletedAt && l.kind === "regular" && !exceptional2(l) && l.sourceMinutes === actualLessonMinutes(l) && l.billMinutes === actualLessonMinutes(l) && estimatedCharge(l) !== null && estimatedCharge(l) > 0 && !["contract-session-rate", "session-course-rate"].includes(l.feeProjection?.sourceType || "") && !rows.some((other) => other.id !== l.id && !other.deletedAt && other.studentId === l.studentId && other.date === l.date && mergeTeacher(other.teacher) === mergeTeacher(l.teacher) && other.start <= l.end && other.end >= l.start));
  return candidates.filter((s) => {
    if (s.rows.length < 2 || new Set(s.rows.map((l) => l.kind)).size < 2 || s.rows.some((l) => exceptional2(l) || !["regular", "late", "cancel", "absence"].includes(l.kind) || !automaticCourseIdentity(l) || !/^(개별|\d+:\d+)$/.test(automaticCourseIdentity(l).type))) return false;
    const first = s.rows[0], last = s.rows.at(-1), virtual = { ...first, end: last.end }, minutes = actualLessonMinutes(virtual);
    if (!minutes || s.rows.some((l) => {
      const m = /(?:-|\s)(\d+(?:\.\d+)?)\s*(?:h|시간)\s*$/i.exec(l.className);
      return m && Math.round(Number(m[1]) * 60) !== minutes;
    })) return false;
    if (rows.some((l) => !l.deletedAt && !s.rows.some((r) => r.id === l.id) && l.studentId === first.studentId && l.date === first.date && mergeTeacher(l.teacher) === mergeTeacher(first.teacher) && l.start < last.end && l.end > first.start)) return false;
    const matches = evidence.filter((l) => l.date !== first.date && automaticCourseKey(l) === automaticCourseKey(virtual) && mergeCourse(l) === mergeCourse(first));
    return matches.length > 0 && new Set(matches.map((l) => estimatedCharge(l))).size === 1;
  }).map((s) => ({ ...s, ambiguous: false, contract: true, reason: "\uAC19\uC740 \uB2EC\uC758 \uB3D9\uC77C \uC218\uC5C5 \uC2DC\uAC04\xB7\uB2E8\uAC00\uB85C \uD655\uC778\uB41C \uD55C \uD68C\uCC28" }));
}
function fillSplitCancellationFees(rows, decisions) {
  const pending = (l) => l.kind === "cancel" && !l.deletedAt && l.rate === null && l.payMinutes === 0 && /조퇴/.test(l.note || "");
  if (!rows.some(pending)) return rows;
  const replacements = /* @__PURE__ */ new Map();
  const clean = (l) => !l.dailyDirty && !l.feeAllocation && !l.feeScopeIsolation && !l.billingDecision && !l.singleIndividual && !l.access?.billingAuthoritative && !l.studentDiscount && !l.access?.discount && !l.automaticFeeConflict && l.rateOverride === void 0 && !/할인|전과목|무료|면제|환불|차감|추가|중복|이중|미청구|보강|보충|금액|수강료|청구|단축|연장|미정|취소\s*(아님|아니)/.test(l.note || "") && l.sourceMinutes === actualLessonMinutes(l) && l.billMinutes === l.sourceMinutes;
  const sessions = continuousLessons(rows);
  for (const pair of sessions) {
    if (pair.rows.length !== 2 || decisions[pair.key] === "separate") continue;
    const [attended, cancel] = pair.rows;
    if (!pending(cancel) || cancel.scopedFee || cancel.reviewed || !clean(cancel) || !clean(attended) || attended.kind !== "regular" || attended.payMinutes !== attended.billMinutes || attended.scopedFee?.review || attended.scopedFee?.scope.scope !== "occurrence") continue;
    if ((cancel.warnings || []).some((w) => !["\uD2B9\uC774\uC0AC\uD56D \uD655\uC778", "\uCD9C\uACB0 \uB2F9\uC77C\uCDE8\uC18C: \uCCAD\uAD6C \uAE30\uC900 \uD655\uC778"].includes(w))) continue;
    const minutes = attended.billMinutes, paid = estimatedCharge(attended);
    if (!minutes || cancel.billMinutes !== minutes || !paid || !Number.isSafeInteger(paid) || paid > 1e7 || !mergeCourse(cancel) || !mergeTeacher(cancel.teacher)) continue;
    const sameStudentTeacher = (l) => l.studentId === cancel.studentId && mergeTeacher(l.teacher) === mergeTeacher(cancel.teacher) && !l.deletedAt;
    if (rows.some((l) => sameStudentTeacher(l) && l.date === cancel.date && l.id !== attended.id && l.id !== cancel.id && l.start < cancel.end && l.end > attended.start)) continue;
    const comparable = sessions.filter((s) => s.rows.length === 1).map((s) => s.rows[0]).filter((l) => sameStudentTeacher(l) && l.date !== cancel.date && l.date.slice(0, 7) === cancel.date.slice(0, 7) && mergeCourse(l) === mergeCourse(cancel) && l.kind === "regular" && l.billMinutes === 2 * minutes && clean(l));
    if (!comparable.length || !comparable.every((l) => estimatedCharge(l) === paid * 2)) continue;
    if (rows.some((l) => sameStudentTeacher(l) && l.date.slice(0, 7) === cancel.date.slice(0, 7) && l.kind === "regular" && mergeCourse(l) === mergeCourse(cancel) && l.billMinutes === minutes && clean(l) && estimatedCharge(l) !== null && estimatedCharge(l) !== paid)) continue;
    replacements.set(cancel, {
      ...cancel,
      rate: paid,
      rateUnit: "perClass",
      automaticFeeApplied: true,
      feeProjection: { rate: cancel.rate, reviewed: cancel.reviewed, rateUnit: cancel.rateUnit, sourceType: "split-cancel-rate" }
    });
  }
  return rows.map((l) => replacements.get(l) ?? l);
}
function standardMinutes(row) {
  const minutes = actualLessonMinutes(row);
  return !!minutes && row.billMinutes === minutes && row.sourceMinutes === minutes && !row.deletedAt && !row.dailyDirty && !row.automaticFeeConflict && !row.studentDiscount && !row.feeAllocation && !row.feeScopeIsolation && !row.singleIndividual && !row.billingDecision && !row.access?.billingAuthoritative && !Number(row.access?.discount || 0) && !/할인|무료|면제|환불|차감|추가\s*청구|금액|수강료|단가|미청구|보강|보충|단축|조퇴/.test(row.note || "");
}
function courseKey(row) {
  const key = automaticCourseKey(row);
  return key && JSON.stringify([key, mergeCourse(row)]);
}
function fillConfirmedGroupRates(rows, sessions, decisions) {
  if (!sessions.some((s) => s.rows.length > 1 && decisions[s.key] === "group")) return rows;
  const evidence = /* @__PURE__ */ new Map();
  const singles = /* @__PURE__ */ new Set();
  for (const session of sessions) {
    const parts = session.rows, first = parts[0];
    let basis = first, amount = estimatedCharge(first);
    if (parts.length === 1) {
      singles.add(first);
      if (first.kind !== "regular" || !standardMinutes(first) || amount === null) continue;
    } else {
      if (decisions[session.key] !== "group" || !parts.some((l) => l.kind === "regular") || !parts.every((l) => standardMinutes(l) && ["regular", "cancel"].includes(l.kind) && l.payMinutes === (l.kind === "cancel" ? 0 : l.billMinutes) && l.scopedFee?.scope.scope === "occurrence" && !l.scopedFee.review && !l.scopedFee.scope.allocation && mergeCourse(l) === mergeCourse(first))) continue;
      basis = { ...first, end: parts[parts.length - 1].end };
      const minutes = actualLessonMinutes(basis);
      const prices = parts.map(estimatedCharge);
      if (!minutes || parts.reduce((sum, l) => sum + l.sourceMinutes, 0) !== minutes || prices.some((p) => p === null || p <= 0 || !Number.isSafeInteger(p))) continue;
      amount = prices.reduce((sum, p) => sum + p, 0);
      if (parts.some((l, i) => Math.abs(prices[i] - amount * l.sourceMinutes / minutes) > 0.5)) continue;
    }
    const key = courseKey(basis);
    if (!key || amount === null) continue;
    const records = evidence.get(key) ?? [];
    records.push({ date: first.date, amount, grouped: parts.length > 1 });
    evidence.set(key, records);
  }
  return rows.map((l) => {
    if (!singles.has(l) || l.kind !== "regular" || !standardMinutes(l) || l.payMinutes !== l.billMinutes || l.scopedFee || l.reviewed || l.rate != null || l.rateOverride !== void 0 || estimatedCharge(l) !== null) return l;
    const key = courseKey(l);
    const earlier = evidence.get(key)?.filter((r) => r.date < l.date) ?? [];
    if (!earlier.some((r) => r.grouped) || new Set(earlier.map((r) => r.amount)).size !== 1) return l;
    const amount = earlier[0].amount;
    if (!Number.isSafeInteger(amount) || amount <= 0) return l;
    const priced = {
      ...l,
      rate: amount,
      rateUnit: "perClass",
      automaticFeeApplied: true,
      feeProjection: l.feeProjection ?? { rate: l.rate, rateUnit: l.rateUnit, reviewed: l.reviewed, sourceType: "confirmed-session-total" }
    };
    return estimatedCharge(priced) === amount ? priced : l;
  });
}
function applySessionFees(rows, decisions, _linkedStudentIds = [], periodFor) {
  const saved = normalizeSessionDecisions(decisions), sessions = displayedLessonSessions(rows, saved);
  const exceptional2 = (l) => !reusableLegacyEvidence(l) || !!l.singleIndividual || !!l.automaticFeeConflict || Number(l.access?.discount || 0) !== 0 || /1\s*명|할인|전과목|무료|면제|환불|차감|보강|보충|조퇴|단축|연장|금액\s*예외/.test([l.className, l.note, l.reason].join(" "));
  const regular = (l) => !exceptional2(l) && ["regular", "late"].includes(l.kind) && l.billMinutes === actualLessonMinutes(l) && l.sourceMinutes === actualLessonMinutes(l) && /^(개별|\d+:\d+)$/.test(automaticCourseIdentity(l)?.type || "");
  const evidence = /* @__PURE__ */ new Map();
  for (const s of sessions) {
    if (s.rows.length !== 1) continue;
    const l = s.rows[0], amount = estimatedCharge(l);
    if (l.kind !== "regular" || !regular(l) || amount === null || amount <= 0 || !Number.isSafeInteger(amount)) continue;
    const key = automaticCourseKey(l);
    const values = evidence.get(key) || /* @__PURE__ */ new Set();
    values.add(amount);
    evidence.set(key, values);
  }
  const replacements = /* @__PURE__ */ new Map();
  for (const s of sessions) {
    if (s.manualOnly) continue;
    const contractPart = (l) => !exceptional2(l) && ["regular", "late", "cancel", "absence"].includes(l.kind) && l.sourceMinutes === actualLessonMinutes(l) && l.billMinutes === (l.kind === "absence" ? 0 : actualLessonMinutes(l)) && (!["cancel", "absence"].includes(l.kind) || l.payMinutes === 0) && /^(개별|\d+:\d+)$/.test(automaticCourseIdentity(l)?.type || "");
    if (s.rows.length === 1 && estimatedCharge(s.rows[0]) !== null) continue;
    const mixedAttendance = new Set(s.rows.map((l) => l.kind)).size > 1;
    if (s.rows.length > 1 && !s.contract && saved[s.key] !== "group" || !s.rows.every((l) => (s.contract || mixedAttendance || s.rows.length === 1 ? contractPart(l) : regular(l)) && l.rateOverride === void 0 && !["bulk-fee-override", "daily-fee-override"].includes(l.feeProjection?.sourceType || "") && (l.kind === "absence" || estimatedCharge(l) !== 0))) continue;
    const virtual = { ...s.rows[0], end: s.rows.at(-1).end }, minutes = actualLessonMinutes(virtual);
    let scopedSource;
    let values = evidence.get(automaticCourseKey(virtual));
    const period = periodFor?.(virtual);
    if (!values && period && s.rows.length > 1) {
      const whole = { ...virtual, id: "session:" + s.key, kind: "regular", status: "\uCD9C\uC11D", sourceMinutes: minutes, billMinutes: minutes, payMinutes: minutes, rate: null, rateUnit: "perHour", feeProjection: void 0, access: void 0, rateOverride: void 0 };
      const priced = applyFees({ ...emptyStore(), lessons: [whole] }, whole.studentId, whole.date.slice(0, 7), period.assignments.filter((a) => !a.feeScope?.protectedLessonIds?.some((id) => s.rows.some((l) => l.id === id))), period.merges || []).lessons[0];
      const total2 = estimatedCharge(priced);
      if (total2 !== null && total2 > 0 && Number.isSafeInteger(total2) && !priced.automaticFeeConflict) {
        values = /* @__PURE__ */ new Set([total2]);
        scopedSource = priced.scopedFee?.scope;
      }
    }
    if (values?.size !== 1) continue;
    const total = [...values][0];
    if (s.rows.every((l) => estimatedCharge(l) !== null) && s.rows.reduce((sum, l) => sum + estimatedCharge(l), 0) === total * s.rows.reduce((n, l) => n + (l.billMinutes || 0), 0) / minutes) continue;
    let elapsed = 0, allocated = 0;
    const projected = s.rows.map((l) => {
      elapsed += actualLessonMinutes(l);
      const cumulative = Math.round(total * elapsed / minutes), amount = cumulative - allocated;
      allocated = cumulative;
      return { ...l, ...scopedSource ? { feeAllocation: { agreementId: scopedSource.agreementId, scope: scopedSource, sessionId: "session:" + s.key, sourceIds: s.rows.map((r) => r.id), amount, minutes: actualLessonMinutes(l), snapshot: Object.fromEntries(["date", "start", "end", "className", "teacher"].map((k) => [k, String(l[k])])) } } : {}, rate: amount, rateUnit: "perClass", reviewed: false, automaticFeeApplied: true, feeProjection: { ...l.feeProjection || { rate: l.rate, rateUnit: l.rateUnit, reviewed: l.reviewed }, sourceType: s.contract ? "contract-session-rate" : "session-course-rate" } };
    });
    if (projected.some((l) => estimatedCharge(l) === null)) continue;
    projected.forEach((l) => replacements.set(l.id, l));
  }
  return fillSplitCancellationFees(fillConfirmedGroupRates(rows.map((l) => replacements.get(l.id) || l), sessions, saved), saved);
}
function projectLessonPeriods(rows, studentId, periods, decisions, linkedStudentIds = []) {
  const fees = applyFeePeriods({ ...emptyStore(), lessons: automaticBillingTime(rows.filter((l) => !l.deletedAt)) }, studentId, periods);
  const beforeDiscount = decisions === null ? fees.lessons : applySessionFees(fees.lessons, decisions, linkedStudentIds, (l) => l.studentId === studentId ? periods[l.date.slice(0, 7)] : void 0);
  let lessons = beforeDiscount;
  for (const [month, period] of Object.entries(periods)) lessons = applyStudentDiscounts(lessons, studentId, month, period.discountPolicy);
  return { beforeDiscount, lessons };
}
function projectMonthlyLessons(rows, studentId, month, period, decisions, linked = false) {
  return projectLessonPeriods(rows, studentId, { [month]: period }, decisions, linked ? [studentId] : []).lessons;
}
function studentDeskExceptions(desk, studentId) {
  const records = [...desk.payments || [], ...desk.statuses || [], ...desk.contacts || []];
  const names = new Set(records.filter((r) => r.studentId === studentId).map((r) => r.studentName));
  return (desk.exceptions || []).filter((e) => (e.candidates || []).includes(studentId) || names.has(e.deskName));
}
function mergeDeskPayments(store, id, canonical, month, desk) {
  if (studentDeskExceptions(desk, canonical).length)
    return { store, state: "unlinked", statuses: [] };
  const names = (desk.mappings || []).filter((m) => m.studentId === canonical).map((m) => m.deskName);
  if (!names.length) return { store, state: "unlinked", statuses: [] };
  const rows = desk.payments.filter((p) => names.includes(p.studentName));
  const statuses = desk.statuses.filter(
    (p) => names.includes(p.studentName)
  );
  if (rows.some((p) => p.blocked))
    return { store, state: "blocked", statuses };
  const manual = store.payments.some(
    (p) => p.studentId === id && paymentMonth(p) === month && p.source !== "desk" && ["payment", "refund"].includes(p.kind || "payment")
  );
  const other = rows.some(
    (r) => store.payments.some((p) => p.externalId === r.id && p.studentId !== id)
  );
  if (manual || other) return { store, state: "conflict", statuses };
  const payments = rows.map((r) => ({
    id: "desk-" + r.id,
    externalId: r.id,
    studentId: id,
    date: r.date,
    accountingMonth: month,
    amount: r.amount,
    kind: r.kind,
    note: r.note,
    paymentType: r.paymentType || "",
    cardCompany: r.cardCompany || "",
    approvalNo: r.approvalNo || "",
    inputAt: r.inputAt || "",
    enteredBy: r.enteredBy || "",
    source: "desk"
  }));
  const previous = store.payments.filter(
    (p) => p.studentId === id && paymentMonth(p) === month && p.source === "desk"
  );
  const changed2 = JSON.stringify(previous) !== JSON.stringify(payments);
  return {
    state: "loaded",
    statuses,
    store: {
      ...store,
      payments: [
        ...store.payments.filter(
          (p) => !(p.studentId === id && paymentMonth(p) === month && p.source === "desk")
        ),
        ...payments
      ],
      paymentChecks: changed2 ? store.paymentChecks.filter((k) => k !== id + "|" + month) : store.paymentChecks
    }
  };
}
function projectBalanceMonth(student, month, rows, period, decisions, desk) {
  const lessons = projectMonthlyLessons(rows.map((l) => ({ ...l, studentId: student.id })), student.id, month, period, decisions, true);
  const merged = mergeDeskPayments({ ...emptyStore(), students: [student], lessons }, student.id, student.id, month, desk);
  if (merged.state !== "loaded") throw Error(`${month} \uC218\uB0A9 \uC5F0\uACB0\uC744 \uD655\uC778\uD558\uC138\uC694.`);
  const ledger = monthLedger(merged.store, { ...student, originMonth: month, opening: 0 }, month);
  return { month, charges: ledger.charges, paid: ledger.paid, unresolved: ledger.unresolved };
}
function lessonRateType(text) {
  const value = text.replace(/\s/g, "").replace(/：/g, ":");
  const ratios = [...new Set((text.replace(/：/g, ":").match(/\d+\s*:\s*\d+/g) || []).map((v) => v.replace(/\s/g, "")))];
  if (ratios.length > 1) return "";
  if (ratios.length) return ratios[0];
  if (/1명개별/.test(value)) return "1\uBA85\uAC1C\uBCC4";
  if (/특강|컨설팅|수행평가|보충|자습/.test(value)) return "";
  return /개별|정규/.test(value) ? "\uAC1C\uBCC4\uC815\uADDC" : "";
}
var billingModelVersion = "6610c13976f5b0a8c07aae2b37eb5f99d24baec0bbf5e65334aacdd00e70d4f9";

// lessonTime.js
function lessonClockMinutes2(value, allowEndOfDay = false) {
  if (allowEndOfDay && value === "24:00") return 1440;
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
function lessonTimeSpan2(start, end) {
  const a = lessonClockMinutes2(start), b = lessonClockMinutes2(end, true);
  return a !== null && b !== null && b > a ? b - a : null;
}

// contracts.js
function validMonth(m) {
  return typeof m === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(m);
}
function deskMonth(m) {
  const v = String(m || "").replace(/s$/i, "");
  return /^\d{2}-\d{2}$/.test(v) ? "20" + v : v;
}
function deskMonthVariants(m) {
  if (!validMonth(m)) throw Error("\uC870\uD68C \uC6D4\uC744 \uD655\uC778\uD558\uC138\uC694.");
  return [m, m + "s", m.slice(2), m.slice(2) + "s"];
}
function validIsoDate(value) {
  const date = String(value || "").trim();
  return /^20\d{2}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}
function validImportTimestamp(value) {
  const timestamp = String(value || "").trim();
  return /^20\d{2}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(timestamp) && validIsoDate(timestamp.slice(0, 10));
}
function isTrustedDeskPaymentLink(row, amount = Number(row?.amount)) {
  const event = String(row?.importEventType || "").trim();
  const cancelledAt = String(row?.importCancelledAt || "").trim();
  if (row?.source !== "desk_portal_payment_link" || row?.entryKind !== "payment" || row?.countsAsPayment !== true || !validImportTimestamp(row?.importOriginalPaidAt)) return false;
  if (event === "\uACB0\uC81C") return amount < 0 && !cancelledAt;
  return event === "\uD658\uBD88" && amount > 0 && validImportTimestamp(cancelledAt);
}
function isDeskSettlementAdjustment(row) {
  return row?.source === "desk_portal_adjustment" && row?.entryKind === "adjustment" && row?.countsAsPayment === false && row?.itemName === "\uC218\uAC15\uB8CC \uC815\uC815" && row?.paymentType === "\uC218\uAC15\uB8CC \uC815\uC815" && row?.approvalNo === "PORTAL-ADJ";
}
function isDeskLedgerPayment(row) {
  return isDeskSettlementAdjustment(row) || row?.countsAsPayment !== false && row?.entryKind !== "adjustment" && row?.source !== "desk_portal_adjustment" && !(row?.paymentType === "\uC218\uAC15\uB8CC \uC815\uC815" && row?.approvalNo === "PORTAL-ADJ");
}
function deskPayment(id, row) {
  const accountingMonth = deskMonth(
    row.sourceDueMonth || row.sourceMonth || row.originMonth
  );
  if (!validMonth(accountingMonth))
    return {
      id,
      studentName: String(row.studentName || ""),
      studentId: String(row.studentId || ""),
      amount: 0,
      blocked: "\uC218\uB0A9 \uADC0\uC18D\uC6D4 \uD655\uC778 \uD544\uC694"
    };
  let paid = String(row.paidAt || "").trim().replace(/\./g, "/");
  if (/^\d{1,2}\/\d{1,2}$/.test(paid)) {
    const [m, d] = paid.split("/");
    paid = `${accountingMonth.slice(0, 4)}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  } else if (/^\d{2}-\d{2}-\d{2}$/.test(paid)) paid = "20" + paid;
  const amount = Number(row.amount);
  const validDate = validIsoDate(paid);
  const adjustment = isDeskSettlementAdjustment(row);
  const manualRefund = row.source === "desk_portal" && row.entryKind === "payment" && row.countsAsPayment === true && row.itemName === "\uD658\uBD88\uAE08\uC561" && amount > 0;
  const acceptedItem = manualRefund || row.itemName === "\uB0A9\uBD80\uAE08\uC561" || isTrustedDeskPaymentLink(row, amount) || adjustment;
  const branch = String(row.business || "").trim().replace(/관$/, "");
  const campus = ["\uBC18\uD3EC", "\uBC18\uD3EC2", "\uC138\uACE1", "\uC555\uAD6C\uC815", "\uB300\uCE58"].includes(branch) ? branch + "\uAD00" : "";
  const linkLifecycleCandidate = row?.source === "desk_portal_payment_link";
  const blocked = !validDate ? "\uC2E4\uC81C \uB0A9\uBD80\uC77C \uD655\uC778 \uD544\uC694" : !Number.isSafeInteger(amount) || !amount || Math.abs(amount) > 1e10 ? "\uB0A9\uBD80\uAE08\uC561 \uD655\uC778 \uD544\uC694" : !acceptedItem ? linkLifecycleCandidate ? "\uACB0\uC81C\uB9C1\uD06C \uACB0\uC81C\xB7\uD658\uBD88 \uAE30\uB85D \uD655\uC778 \uD544\uC694" : "\uC218\uB0A9 \uD56D\uBAA9 \uD655\uC778 \uD544\uC694" : !campus ? "\uC218\uB0A9 \uAD00 \uD655\uC778 \uD544\uC694" : null;
  return {
    id,
    studentName: String(row.studentName || ""),
    studentId: String(row.studentId || ""),
    accountingMonth,
    date: paid,
    campus,
    amount: Math.abs(amount),
    kind: amount < 0 ? "payment" : "refund",
    ...adjustment ? { adjustment: true } : {},
    note: String(row.issueMemo || ""),
    paymentType: String(row.paymentType || ""),
    cardCompany: String(row.cardCompany || ""),
    approvalNo: String(row.approvalNo || ""),
    inputAt: String(row.inputAt || ""),
    enteredBy: String(row.enteredBy || row.inputByName || row.createdByName || ""),
    updatedAt: String(row.updatedAt || ""),
    blocked
  };
}

// portalChanges.js
var sentLessons = (p) => p.publishedLessons || (p.status === "sent" ? p.lessons : []) || [];
var fields = ["date", "className", "teacher", "kind", "start", "end", "payMinutes", "note"];
var sameField = (before, after, key) => {
  if (key === "note") return String(before?.note || "") === String(after?.note || "");
  return before?.[key] === after?.[key];
};
var changed = (a, b) => !(a.kind === "study" && (b.kind === "study" || b.deletedAt)) && (!!b.deletedAt || fields.some((k) => !sameField(a, b, k)));

// makeupHours.js
function restoreImportedMakeupHours(lesson) {
  const l = (
    /** @type {any} */
    lesson
  );
  if (!l || !["teacher-portal-history", "access-history"].includes(l.source) || !["cancelMakeup", "absenceMakeup"].includes(l.kind) || l.deletedAt || l.dailyDirty || l.teacherReviewed || l.reviewed || l.sourceMinutes !== 0 || l.payMinutes !== 0 || l.history?.hours !== 0) return lesson;
  const minutes = lessonTimeSpan2(l.start, l.end);
  if (minutes === null) return lesson;
  return { ...l, sourceMinutes: minutes, payMinutes: minutes };
}

// savedBillingLessons.js
function savedBillingLessons(current = {}, history = {}, drafts = [], studentId, month, { includeDeleted = false } = {}) {
  const fail2 = (message) => {
    throw Object.assign(Error(message), { status: 409 });
  };
  for (const period of [current, history]) {
    if (period.studentId && period.studentId !== studentId) fail2("\uC218\uC5C5 \uBB38\uC11C\uC758 \uD559\uC0DD \uC815\uBCF4\uAC00 \uC77C\uCE58\uD558\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4.");
    for (const list of [period.lessons || [], period.publishedLessons || []]) {
      if (!Array.isArray(list) || list.some((l) => !l || l.studentId && l.studentId !== studentId)) fail2("\uC218\uC5C5 \uAE30\uB85D\uC758 \uD559\uC0DD \uC815\uBCF4\uAC00 \uC77C\uCE58\uD558\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4.");
      if (list.length > 1e3) throw Object.assign(Error("\uD559\uC0DD \uC6D4 \uC218\uC5C5 \uC870\uD68C \uD55C\uB3C4\uB97C \uCD08\uACFC\uD588\uC2B5\uB2C8\uB2E4."), { status: 413 });
    }
  }
  const deleted = new Set(current.publishedDeletedIds || []);
  const rows = new Map([...history.lessons || [], ...sentLessons(current), ...current.lessons || []].filter((l) => !deleted.has(l.id)).map((l) => [l.id, { ...l, studentId: l.studentId ?? studentId }]));
  const publishedAt = current.updatedAt?.toMillis?.() || Date.parse(current.updatedAt || "") || 0;
  for (const draft of drafts) {
    const lesson = draft.lesson;
    if (!lesson || lesson.studentId !== studentId || lesson.date?.slice(0, 7) !== month || draft.month && draft.month !== month) continue;
    if (deleted.has(lesson.id) && !lesson.deletedAt && !(Date.parse(draft.updatedAt || "") > publishedAt)) continue;
    const newer = !lesson.deletedAt && rows.has(lesson.id) && !changed(rows.get(lesson.id), lesson) && !["teacher-portal-history", "access-history"].includes(lesson.source) && publishedAt > Date.parse(draft.updatedAt || "");
    rows.set(lesson.id, { ...newer ? rows.get(lesson.id) : lesson, inputBy: draft.createdBy, inputAt: draft.createdAt, draftRevision: draft.revision, ...!newer && draft.updatedAt ? { draftUpdatedAt: draft.updatedAt } : {}, dailyDirty: false });
  }
  return [...rows.values()].filter((l) => l.studentId === studentId && l.date?.slice(0, 7) === month && (includeDeleted || !l.deletedAt)).map(restoreImportedMakeupHours);
}

// studentDiscounts.js
var startOf = (policy) => policy.startDate ?? policy.month + "-01";
var byStart = (a, b) => startOf(a).localeCompare(startOf(b));
function discountPolicyFor(data, month) {
  const sorted = [...data?.policies || []].filter((p) => p.month <= month).sort(byStart);
  const latest = sorted.at(-1);
  if (!latest) return null;
  const prior = sorted.filter((p) => p.month < month).slice(-1);
  const timeline = [...prior, ...sorted.filter((p) => p.month === month)];
  return timeline.length === 1 ? latest : { ...latest, timeline };
}

// feeMerge.js
var feeClassKey4 = (value) => String(value || "").trim().replace(/\s+/g, "").replace(/-?\d+(?:\.\d+)?h$/i, "").replace(/\(([^)]+)\)/g, "-$1").replace(/개별정규/g, "\uAC1C\uBCC4").replace(/T(?=-|$)/gi, "").replace(/--+/g, "-");
function actualLessonMinutes2(lesson) {
  const normalize = (value) => String(value || "").replace(/^(\d):/, "0$1:");
  const minutes = lessonTimeSpan2(normalize(lesson?.start), normalize(lesson?.end));
  return Number.isInteger(minutes) && minutes > 0 && minutes <= 720 ? minutes : null;
}
function mergeTeacher2(value) {
  return String(value || "").trim().replace(/\s+/g, "").replace(/T$/i, "");
}
function mergeCourse2(lesson) {
  const teacher = mergeTeacher2(lesson?.teacher);
  let value = String(lesson?.className || "").trim();
  if (teacher) {
    const escaped = teacher.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    value = value.replace(new RegExp(`\\(${escaped}T?\\)`, "gi"), "").replace(new RegExp(`(?:^|[-\\s])${escaped}T?(?=[-\\s]|$)`, "gi"), "-");
  }
  const course = feeClassKey4(value).replace(/(?:-|\s)?\d+(?:\.\d+)?시간$/i, "").replace(/[\s_]+/g, "-").replace(/--+/g, "-").replace(/^-|-$/g, "");
  return course.replace(/^(국어|영어|수학|과학|사회)(개별|1:1|2:1|3:1)/, "$1-$2");
}
function mergeIdentity2(lesson) {
  const course = mergeCourse2(lesson), teacher = mergeTeacher2(lesson?.teacher);
  const actualMinutes = actualLessonMinutes2(lesson);
  return course && teacher && actualMinutes !== null ? { course, teacher, actualMinutes } : null;
}
function mergeMatches2(merge, lesson) {
  if (merge?.identityVersion === 2) {
    const identity2 = automaticCourseIdentity2(lesson);
    return Boolean(identity2 && identity2.type === merge.type && identity2.teacher === merge.teacher && identity2.actualMinutes === merge.actualMinutes);
  }
  const identity = mergeIdentity2(lesson);
  return Boolean(identity && merge && identity.course === merge.course && identity.teacher === merge.teacher && identity.actualMinutes === merge.actualMinutes && Array.isArray(merge.lessonIds) && merge.lessonIds.includes(lesson.id));
}
function automaticCourseIdentity2(lesson) {
  const teacher = mergeTeacher2(lesson?.teacher);
  const actualMinutes = actualLessonMinutes2(lesson);
  const name = String(lesson?.className || "").replace(/\s*:\s*/g, ":").replace(/개별\s*정규/g, "\uAC1C\uBCC4");
  const ratios = [...new Set(name.match(/\d+:\d+/g) || [])];
  const special = [.../* @__PURE__ */ new Set([...name.match(/특강|컨설팅|수행평가|그룹|보충|자습/g) || [], ...lesson.kind === "special" ? ["\uD2B9\uAC15"] : []])].sort();
  if (ratios.length > 1) return null;
  const base = lesson.singleIndividual ? "1\uBA85\uAC1C\uBCC4" : ratios[0] || (/1명개별/.test(name) ? "1\uBA85\uAC1C\uBCC4" : /개별/.test(name) ? "\uAC1C\uBCC4" : /정규/.test(name) ? "\uC815\uADDC" : "");
  const type = [base, ...special].filter(Boolean).join("\xB7");
  if (!teacher || /^(미입력|미정|강사미상|없음|-)$/i.test(teacher) || !type || actualMinutes === null) return null;
  return { teacher, type, actualMinutes };
}

// feeScope.js
function scopeMatches2(scope, lesson) {
  if (scope?.protectedThrough && lesson.date <= scope.protectedThrough) return false;
  if (scope?.protectedLessonIds?.includes(lesson.id)) return false;
  if (!scope || scope.version !== 1 || scope.studentId !== lesson.studentId || lesson.date < scope.effectiveFrom || scope.effectiveThrough && lesson.date > scope.effectiveThrough) return false;
  if (scope.repairSnapshots) {
    const snapshot = scope.repairSnapshots[lesson.id];
    if (!snapshot || Object.entries(snapshot).some(([k, v]) => lesson[k] !== v)) return false;
  }
  if (scope.allocation) return Object.entries(scope.allocation.snapshot).every(([k, v]) => lesson[k] === v);
  const identity = automaticCourseIdentity2(lesson);
  if (!identity || ["teacher", "type", "actualMinutes"].some((k) => identity[k] !== scope.identity[k]) || mergeCourse2(lesson) !== scope.identity.course) return false;
  return scope.scope !== "occurrence" || scope.lessonId === lesson.id && Object.entries(scope.snapshot).every(([k, v]) => lesson[k] === v);
}
function scopedAmount2(scope, lesson) {
  if (!scopeMatches2(scope, lesson)) return null;
  if (["absence", "cancelMakeup", "lateMakeup", "free", "study"].includes(lesson.kind)) return 0;
  const minutes = lesson.kind === "cancel" ? scope.allocation?.minutes ?? scope.identity.actualMinutes : lesson.billMinutes;
  if (!Number.isSafeInteger(minutes) || minutes < 0) return null;
  if (scope.allocation) return minutes > 0 ? scope.allocation.amount : 0;
  return scope.rateUnit === "perClass" ? minutes > 0 ? scope.amount : 0 : Math.round(scope.amount * minutes / 60);
}

// feeApplications.js
var fail = (message) => {
  throw Object.assign(Error(message), { status: 409 });
};
async function attachFeeApplications(db, studentId, month, period, tx) {
  return attachFeeApplicationRecords(period, await readFeeApplicationRecords(db, studentId, tx));
}
async function readFeeApplicationRecords(db, studentId, tx) {
  const query = db.collection("intranetFeeApplications").where("studentId", "==", studentId).limit(121);
  const docs = await (tx ? tx.get(query) : query.get());
  return feeApplicationRecords(docs);
}
function feeApplicationRecords(docs) {
  if (docs.size > 120) fail("\uC57D\uC815 \uC801\uC6A9 \uC774\uB825\uC758 \uC870\uD68C \uAE30\uAC04 \uD55C\uB3C4\uB97C \uB118\uC5C8\uC2B5\uB2C8\uB2E4.");
  const records = docs.docs.flatMap((d) => d.data().records || []);
  if (records.length > 1e4) fail("\uC57D\uC815 \uC801\uC6A9 \uC774\uB825 \uC870\uD68C \uD55C\uB3C4\uB97C \uB118\uC5C8\uC2B5\uB2C8\uB2E4.");
  return records;
}
function replacementOccurrence(record, period) {
  const { scope, lessonId } = record;
  if (scope.scope !== "occurrence" || scope.lessonId !== lessonId || record.allocation || scope.allocation || scope.withdrawn) return null;
  const candidates = (period.assignments || []).filter((a2) => a2.kind === "lesson" && a2.target === lessonId);
  if (candidates.length !== 1) return null;
  const [a] = candidates, snapshot = a.lessonSnapshot;
  if (a.feeScope || a.source !== "fee-bulk" || a.bulkMode !== "manual" || !snapshot || snapshot.kind !== "regular" || !(Date.parse(a.updatedAt) > Date.parse(record.recordedAt)) || !Number.isSafeInteger(snapshot.billMinutes) || snapshot.billMinutes <= 0 || !Number.isSafeInteger(a.amount) || a.amount <= 0 || !["perHour", "perClass"].includes(a.rateUnit)) return null;
  const lesson = { ...snapshot, id: lessonId, studentId: period.studentId };
  if (!scopeMatches2(scope, lesson) || Object.entries(record.snapshot).some(([k, v]) => lesson[k] !== v)) return null;
  const amount = a.rateUnit === "perClass" ? a.amount : Math.round(a.amount * snapshot.billMinutes / 60);
  const merges = (period.merges || []).filter((m) => mergeMatches2(m, lesson));
  if (merges.some((m) => m.conflict || m.amount !== a.amount || m.rateUnit !== a.rateUnit)) return null;
  const explicitlyCorrected = a.confirmedGroupPrice === true && a.bulkMerge && merges.some((m) => m.scope === "month" && m.updatedAt === a.updatedAt && m.lessonIds?.includes(lessonId));
  if (!explicitlyCorrected && amount !== scopedAmount2(scope, lesson)) return null;
  return {
    repairSnapshots: { ...scope.repairSnapshots, [lessonId]: snapshot },
    reuseMatchingRate: false,
    ...explicitlyCorrected ? { amount: a.amount, rateUnit: a.rateUnit, valueMode: "base" } : {}
  };
}
function attachFeeApplicationRecords(period, records) {
  const assignments = (period.assignments || []).map((a) => a.feeScope ? { ...a, feeScope: { ...a.feeScope, agreementId: a.rateId, applications: records.filter((r) => r.agreementId === a.rateId) } } : a);
  for (const r of records) {
    if (assignments.some((a) => a.rateId === r.agreementId)) continue;
    const restored = replacementOccurrence(r, period) || { withdrawn: true };
    const feeScope = { ...r.scope, agreementId: r.agreementId, applications: records.filter((x) => x.agreementId === r.agreementId), ...restored };
    assignments.push({ kind: "lesson", target: r.lessonId, rateId: r.agreementId, amount: feeScope.amount, rateUnit: feeScope.rateUnit, feeScope });
  }
  return { ...period, assignments };
}

// feeHistory.js
import { createHash } from "node:crypto";
var historyId = (value) => createHash("sha256").update(value).digest("hex");
function feeClassKey5(value) {
  return String(value).trim().replace(/\s+/g, "").replace(/-?\d+(?:\.\d+)?h$/i, "").replace(/\(([^)]+)\)/g, "-$1").replace(/개별정규/g, "\uAC1C\uBCC4").replace(/T(?=-|$)/gi, "").replace(/--+/g, "-");
}
function inheritFees2(period, baseline, month) {
  const inherited = (baseline?.assignments || []).filter(
    (a) => a.sourceMonth <= month && !(period.suppressedTargets || []).includes(feeClassKey5(a.target)) && !period.assignments.some(
      (x) => x.kind === "class" && feeClassKey5(x.target) === feeClassKey5(a.target)
    )
  );
  return { ...period, assignments: [...inherited, ...period.assignments] };
}
function recoverIssueFees2(issues, month, period) {
  const recovered = [];
  for (const issue of issues) {
    if (issue.type !== "fee" || issue.status !== "open" || !issue.studentId) continue;
    const evidence = (issue.evidence || []).filter((e2) => e2.sourceMonth === month);
    if (!evidence.length || evidence.some((e2) => e2.unit !== "perClass" || !Number.isInteger(e2.rate) || e2.rate <= 0 || !(e2.hours > 0))) continue;
    if ((issue.reasons || []).some((r) => /할인|형제|학생 연결|비정형|수업 구분/.test(r))) continue;
    const signatures = new Set(evidence.map((e2) => `${e2.rate}|${e2.hours}|${feeClassKey5(e2.className)}`));
    if (signatures.size !== 1) continue;
    const e = evidence[0], target = feeClassKey5(e.className);
    if ((period.suppressedTargets || []).some((t) => feeClassKey5(t) === target) || (period.assignments || []).some((a) => a.kind === "class" && feeClassKey5(a.target) === target)) continue;
    recovered.push({ kind: "class", target, rateId: `recovered-${issue.id}`, amount: e.rate, rateUnit: "perClass", durationHours: e.hours, label: e.className, updatedAt: issue.createdAt || "", updatedBy: "\uC6D0\uBCF8 \uD68C\uB2F9 \uB2E8\uAC00 \uBCF5\uAD6C", sourceMonth: month });
  }
  return recovered.filter((a) => recovered.every((b) => b.target !== a.target || b.amount === a.amount && b.durationHours === a.durationHours));
}

// publishedView.js
function publishedView(period = {}, historyLessons = []) {
  const deletedIds = new Set(period.publishedDeletedIds || []);
  const lessons = new Map(
    [...historyLessons, ...sentLessons(period)].map((lesson) => [lesson.id, lesson])
  );
  return [...lessons.values()].filter((lesson) => !deletedIds.has(lesson.id) && !lesson.deletedAt).map(restoreImportedMakeupHours);
}

// carriedFees.js
var firstBasePriceSourceMonth = "2026-10";
var exceptionalTariff = (value) => /할인|무료|면제|환불|차감|금액\s*예외|보강|보충|일회성|이번만|(?:이|해당)\s*수업만/.test(String(value || ""));
function matchesSavedLesson(snapshot, lesson) {
  return ["date", "start", "end", "kind", "className", "teacher"].every((key) => snapshot[key] === lesson[key]);
}
function isReusableScope(scope, lesson) {
  if (!["occurrence", "month"].includes(scope?.scope) || scope.withdrawn || scope.allocation || scope.reuseMatchingRate === false || !scopeMatches2(scope, lesson)) return false;
  return scope.valueMode === "base" || scope.scope === "occurrence" && scope.valueMode === "final" && scope.reuseMatchingRate === true;
}
function recurringLessonAssignment(assignment, lesson, acceptBasePrices) {
  if (assignment.feeScope) {
    return acceptBasePrices && !exceptionalTariff(assignment.note) && isReusableScope(assignment.feeScope, lesson);
  }
  if (assignment.sourceType === "historical-recovery") return true;
  if (exceptionalTariff(assignment.note) || feeClassKey5(assignment.label) !== feeClassKey5(lesson.className)) return false;
  if (acceptBasePrices && assignment.source === "fee-bulk" && assignment.sourceType === "bulk-fee-override") {
    return !!assignment.lessonSnapshot && matchesSavedLesson(assignment.lessonSnapshot, lesson);
  }
  return assignment.source === "fee-review" && !assignment.sourceType && (!assignment.lessonSnapshot || matchesSavedLesson(assignment.lessonSnapshot, lesson));
}
function confirmsSavedOverride(lesson, assignments) {
  if (lesson.rateOverride !== lesson.rate || !Number.isFinite(lesson.rate)) return false;
  const amount = lesson.rateUnit === "perClass" ? lesson.rate : Math.round(lesson.rate * lesson.billMinutes / 60);
  return assignments.some((a) => a.target === lesson.id && a.source === "billing-confirmation" && a.feeScope?.reuseMatchingRate === true && isReusableScope(a.feeScope, lesson) && scopedAmount2(a.feeScope, lesson) === amount);
}
function carryMonthlyFees(current, history, month) {
  const periods = history.filter((p) => p.month < month).sort((a, b) => b.month.localeCompare(a.month));
  const suppressed = new Set((current.suppressedTargets || []).map(feeClassKey5));
  const merges = (current.merges || []).filter((m) => !suppressed.has(feeClassKey5(m.course)));
  const assignments = [...current.assignments || []];
  const scopedIds = new Set(assignments.filter((a) => a.feeScope).map((a) => a.rateId));
  const identity = (m) => JSON.stringify([m.type, m.teacher, m.actualMinutes]);
  const seen = new Set(merges.filter((m) => m.identityVersion === 2).map(identity));
  const classes = new Set(assignments.filter((a) => a.kind === "class").map((a) => feeClassKey5(a.target)));
  const resolved = /* @__PURE__ */ new Set([...classes, ...merges.map((m) => feeClassKey5(m.course)), ...suppressed]);
  for (const period of periods) {
    const temporary = new Set((period.monthOnlySuppressedTargets || []).map(feeClassKey5));
    for (const target of period.suppressedTargets || []) {
      const key = feeClassKey5(target);
      if (temporary.has(key) || resolved.has(key)) continue;
      suppressed.add(key);
      resolved.add(key);
      classes.add(key);
    }
    for (const m of period.merges || []) {
      if (m.scope === "month" || m.identityVersion !== 2 || seen.has(identity(m))) continue;
      if (suppressed.has(feeClassKey5(m.course)) || classes.has(feeClassKey5(m.course))) continue;
      seen.add(identity(m));
      resolved.add(feeClassKey5(m.course));
      merges.push({ ...m, id: `carry:${period.month}:${m.id}`, lessonIds: [], sourceMonth: period.month });
    }
    for (const a of period.assignments || []) {
      if (a.feeScope) {
        const s = a.feeScope;
        if (s.scope === "contract" && !scopedIds.has(a.rateId) && (!s.effectiveThrough || s.effectiveThrough >= month + "-01")) {
          assignments.push({ ...a, sourceMonth: period.month });
          scopedIds.add(a.rateId);
        }
        continue;
      }
      const key = feeClassKey5(a.target);
      if (a.kind !== "class" || classes.has(key) || suppressed.has(key)) continue;
      classes.add(key);
      resolved.add(key);
      assignments.push({ ...a, sourceMonth: period.month });
    }
  }
  return { ...current, merges, assignments, suppressedTargets: [...suppressed] };
}
function confirmedFeeHistory(studentId, month, periods, sources, baseline, issues = []) {
  const history = periods.filter((p) => p.month < month).map((p) => ({ ...p, assignments: [...p.assignments || []], merges: [...p.merges || []] }));
  for (const source of sources) {
    if (source.month >= month) continue;
    const stored = history.find((p) => p.month === source.month) || { studentId, month: source.month, assignments: [], merges: [] };
    const fees = inheritFees2({ ...stored, assignments: [...stored.assignments], merges: [...stored.merges] }, baseline, source.month);
    fees.assignments.push(...recoverIssueFees2(issues, source.month, fees));
    const originals = source.lessons.filter((l) => l.studentId === studentId && l.date?.slice(0, 7) === source.month && !l.deletedAt);
    const acceptBasePrices = source.month >= firstBasePriceSourceMonth;
    const exceptionalMonthScopes = new Set(fees.assignments.filter((a) => a.feeScope?.scope === "month" && exceptionalTariff(a.note)).map((a) => a.rateId));
    const eligible = new Set(originals.filter((l) => {
      const identity = automaticCourseIdentity(l);
      return identity && ["regular", "special"].includes(l.kind) && l.billMinutes === identity.actualMinutes && !l.singleIndividual && (l.rateOverride === void 0 || acceptBasePrices && confirmsSavedOverride(l, fees.assignments)) && !l.studentDiscount && !l.feeProjection && (!l.access?.sessionMinutes || l.access.sessionMinutes === identity.actualMinutes || l.access.billingAuthoritative && (l.rateUnit || "perHour") === "perHour" && l.rate === l.access.hourlyRate && Number.isSafeInteger(l.access.amount) && l.access.amount > 0 && Math.abs(l.access.amount - l.rate * identity.actualMinutes / 60) <= 1) && !Number(l.access?.discount || 0) && !exceptionalTariff([l.note, l.reason].join(" ")) && !fees.assignments.some((a) => a.kind === "lesson" && a.target === l.id && !recurringLessonAssignment(a, l, acceptBasePrices)) && !(stored.suppressedTargets || []).some((t) => [feeClassKey5(l.className), feeClassKey5(mergeCourse(l))].includes(feeClassKey5(t)));
    }).map((l) => l.id));
    if (!eligible.size) continue;
    const originalById = new Map(originals.map((l) => [l.id, l]));
    const groups = /* @__PURE__ */ new Map();
    for (const l of projectMonthlyLessons(originals, studentId, source.month, { ...fees, discountPolicy: null }, {}, true)) {
      if (l.scopedFee && (!acceptBasePrices || l.scopedFee.review || exceptionalMonthScopes.has(l.scopedFee.scope.agreementId) || !isReusableScope(l.scopedFee.scope, l))) continue;
      if (!eligible.has(l.id) || l.feeAllocation || l.billingDecision || ["session-course-rate", "contract-session-rate"].includes(l.feeProjection?.sourceType)) continue;
      const identity = automaticCourseIdentity(l), amount = estimatedCharge(l);
      if (!identity || !Number.isSafeInteger(amount) || amount <= 0) continue;
      const key = JSON.stringify([identity.type, identity.teacher, identity.actualMinutes]);
      const group = groups.get(key) || { ...identity, course: feeClassKey5(l.className), amounts: /* @__PURE__ */ new Set(), evidence: [], reviewOnly: true };
      group.amounts.add(amount);
      group.evidence.push({ studentId, date: l.date, amount, hourly: amount * 60 / identity.actualMinutes, lessonIds: [l.id] });
      const original = originalById.get(l.id);
      group.reviewOnly &&= fees.assignments.some((a) => a.kind === "lesson" && a.target === l.id && a.source === "fee-review") || original?.rate == null && !fees.assignments.some((a) => a.kind === "class" && feeClassKey5(a.target) === feeClassKey5(l.className));
      groups.set(key, group);
    }
    for (const [key, g] of groups) {
      const existingGroup = stored.merges.find((m) => m.identityVersion === 2 && JSON.stringify([m.type, m.teacher, m.actualMinutes]) === key);
      if (existingGroup && (!acceptBasePrices || existingGroup.scope !== "month" || existingGroup.conflict || exceptionalTariff(existingGroup.note))) continue;
      stored.merges.push({
        id: `confirmed:${source.month}:${historyId(key)}`,
        identityVersion: 2,
        lessonIds: [],
        teacher: g.teacher,
        type: g.type,
        actualMinutes: g.actualMinutes,
        course: g.course,
        amount: g.amounts.size === 1 ? [...g.amounts][0] : 0,
        conflict: g.amounts.size > 1,
        rateUnit: "perClass",
        evidence: g.evidence,
        reviewOnly: !existingGroup && g.reviewOnly,
        sourceType: "prior-confirmed-rate",
        sourceMonth: source.month,
        note: "\uD655\uC778\uB41C \uC774\uC804 \uB2EC \uD68C\uB2F9 \uB2E8\uAC00",
        updatedBy: "\uC790\uB3D9 \uC2B9\uACC4",
        updatedAt: ""
      });
    }
    if (!history.includes(stored)) history.push(stored);
  }
  const ordered = [...history].sort((a, b) => b.month.localeCompare(a.month));
  for (let i = 0; i < ordered.length; i++) for (const m of ordered[i].merges) {
    if (m.sourceType !== "prior-confirmed-rate" || m.conflict) continue;
    const previous = ordered.slice(i + 1).flatMap((p) => p.merges.map((v) => ({ ...v, sourceMonth: p.month }))).find((v) => v.identityVersion === 2 && v.type === m.type && v.teacher === m.teacher && v.actualMinutes === m.actualMinutes);
    if (!previous || previous.conflict || previous.amount === m.amount) continue;
    m.continuity = {
      previousMonth: previous.sourceMonth,
      previousAmount: previous.amount,
      sourceMonth: ordered[i].month,
      sourceAmount: m.amount,
      evidence: previous.evidence || [],
      blocked: !!m.reviewOnly
    };
    if (m.reviewOnly) m.conflict = true;
  }
  return history;
}
async function readConfirmedFeeSources(db, studentId, month, tx, loaded) {
  if (tx) loaded = void 0;
  const read = (query) => tx ? tx.get(query) : query.get();
  const [snapshots, draftSnapshot] = await Promise.all([
    loaded?.snapshots || Promise.all(["intranetStudentPeriods", "intranetLegacyPeriods"].map((name) => read(db.collection(name).where("studentId", "==", studentId).limit(241)))),
    loaded?.draftSnapshot || read(db.collection("intranetLessonDrafts").where("lesson.studentId", "==", studentId).limit(1001))
  ]);
  if (draftSnapshot.docs.length > 1e3) throw Object.assign(Error("\uB2E8\uAC00 \uC2B9\uACC4 \uC218\uC815\uBCF8 \uC870\uD68C \uD55C\uB3C4\uB97C \uCD08\uACFC\uD588\uC2B5\uB2C8\uB2E4."), { status: 413 });
  const drafts = draftSnapshot.docs.map((d) => d.data());
  if (snapshots.some((s) => s.docs.length > 240)) throw Object.assign(Error("\uD559\uC0DD\uC758 \uB2E8\uAC00 \uC2B9\uACC4 \uC870\uD68C \uD55C\uB3C4\uB97C \uCD08\uACFC\uD588\uC2B5\uB2C8\uB2E4."), { status: 413 });
  const maps = snapshots.map((s) => new Map(s.docs.map((d) => d.data()).filter((p) => p.month && p.month < month).map((p) => [p.month, p])));
  const months = [...new Set(maps.flatMap((m) => [...m.keys()]))];
  return months.map((m) => {
    const current = maps[0].get(m) || {}, legacy = maps[1].get(m) || {};
    for (const p of [current, legacy]) {
      if (p.studentId && p.studentId !== studentId) throw Object.assign(Error("\uB2E8\uAC00 \uC2B9\uACC4 \uC218\uC5C5\uC758 \uD559\uC0DD \uC815\uBCF4\uAC00 \uC77C\uCE58\uD558\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4."), { status: 409 });
      if ((p.lessons || []).length > 1e3 || (p.publishedLessons || []).length > 1e3) throw Object.assign(Error("\uD559\uC0DD \uC6D4 \uC218\uC5C5 \uC870\uD68C \uD55C\uB3C4\uB97C \uCD08\uACFC\uD588\uC2B5\uB2C8\uB2E4."), { status: 413 });
    }
    const published = publishedView(current, legacy.lessons || []), ids = new Set(published.map((l) => l.id));
    return { month: m, lessons: savedBillingLessons(
      { ...current, lessons: published },
      {},
      drafts.filter((d) => ids.has(d.lesson?.id)),
      studentId,
      m
    ) };
  });
}
var loadedHistories = /* @__PURE__ */ new WeakMap();
async function readConfirmedHistory(db, studentId, month, tx, loaded) {
  const read = (query) => tx ? tx.get(query) : query.get();
  const [past, sources, baseline, issues] = await Promise.all([
    loaded?.past || read(db.collection("intranetStudentFees").where("studentId", "==", studentId).limit(241)),
    readConfirmedFeeSources(db, studentId, month, tx, loaded),
    loaded?.baseline || read(db.doc(`intranetFeeBaselines/${studentId}`)),
    loaded?.issues || read(db.collection("intranetIssues").where("studentId", "==", studentId).limit(1001))
  ]);
  if (past.docs.length > 240 || issues.docs.length > 1e3) throw Object.assign(Error("\uD559\uC0DD\uC758 \uB2E8\uAC00 \uC2B9\uACC4 \uC870\uD68C \uD55C\uB3C4\uB97C \uCD08\uACFC\uD588\uC2B5\uB2C8\uB2E4."), { status: 413 });
  return confirmedFeeHistory(studentId, month, past.docs.map((d) => d.data()), sources, baseline.data(), issues.docs.map((d) => ({ ...d.data(), id: d.id })));
}
async function readCarriedFees(db, studentId, month, current, tx, loaded) {
  if (tx) loaded = void 0;
  let history;
  if (loaded) {
    let cache = loadedHistories.get(loaded);
    if (!cache) {
      cache = /* @__PURE__ */ new Map();
      loadedHistories.set(loaded, cache);
    }
    const key = JSON.stringify([studentId, month]);
    if (!cache.has(key)) cache.set(key, readConfirmedHistory(db, studentId, month, void 0, loaded));
    history = await cache.get(key);
  } else history = await readConfirmedHistory(db, studentId, month, tx);
  const carried = carryMonthlyFees(current, history, month);
  return loaded?.applications ? attachFeeApplicationRecords(carried, feeApplicationRecords(loaded.applications)) : attachFeeApplications(db, studentId, month, carried, tx);
}

// validatedReviewReads.js
var stores = /* @__PURE__ */ new WeakMap();
var versionOf = (doc) => {
  const t = doc.updateTime;
  return Number.isSafeInteger(t?.seconds) && Number.isInteger(t?.nanoseconds) ? `${t.seconds}:${t.nanoseconds}` : null;
};
var MAX_BYTES = 48 * 1024 * 1024;
function copy(value) {
  if (Array.isArray(value)) return value.map(copy);
  if (value && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)]));
  return value;
}
var isolated = (value) => {
  const data = copy(value.data());
  return { id: value.id, data: () => data };
};
async function validatedReviewRead(db, query, key, stats = {}) {
  if (typeof query.select !== "function" || typeof db.getAll !== "function") return query.get();
  let cache = stores.get(db);
  if (!cache) {
    cache = { docs: /* @__PURE__ */ new Map(), queries: /* @__PURE__ */ new Set(), bytes: 0 };
    stores.set(db, cache);
  }
  const remember = (doc) => {
    const data = doc.data(), bytes = Buffer.byteLength(JSON.stringify(data));
    const value = { id: doc.id, version: versionOf(doc), data: () => data };
    const path = doc.ref.path, previous = cache.docs.get(path);
    if (previous) cache.bytes -= previous.bytes;
    cache.docs.delete(path);
    cache.docs.set(path, { value, bytes });
    cache.bytes += bytes;
    while (cache.bytes > MAX_BYTES && cache.docs.size) {
      const [k, v] = cache.docs.entries().next().value;
      cache.docs.delete(k);
      cache.bytes -= v.bytes;
    }
    return value;
  };
  if (!cache.queries.has(key)) {
    const snapshot2 = await query.get();
    stats.full = (stats.full || 0) + snapshot2.docs.length;
    const docs2 = snapshot2.docs.map(remember);
    cache.queries.add(key);
    if (cache.queries.size > 128) cache.queries.delete(cache.queries.values().next().value);
    return { docs: docs2.map(isolated), size: docs2.length };
  }
  const snapshot = await query.select().get();
  stats.validated = (stats.validated || 0) + snapshot.docs.length;
  const docs = /* @__PURE__ */ new Map(), missing = [];
  for (const doc of snapshot.docs) {
    const old = cache.docs.get(doc.ref.path), version = versionOf(doc);
    if (old && version && old.value.version === version) docs.set(doc.ref.path, old.value);
    else missing.push(doc.ref);
  }
  for (let i = 0; i < missing.length; i += 100) {
    const fresh = await db.getAll(...missing.slice(i, i + 100));
    stats.full = (stats.full || 0) + fresh.length;
    for (const doc of fresh) if (doc.exists) docs.set(doc.ref.path, remember(doc));
  }
  const result = snapshot.docs.map((d) => docs.get(d.ref.path)).filter(Boolean);
  return { docs: result.map(isolated), size: result.length };
}

// reviewFeeInputs.js
var decodedDoc = (doc) => {
  const value = doc.data();
  return { id: doc.id, data: () => value };
};
async function reviewFeeInputs(db, ids, inputs, stats = {}, tx) {
  ids = [...ids].sort();
  const baselines = new Map(inputs.baselines.docs.map(decodedDoc).map((d) => [d.id, d]));
  const issues = /* @__PURE__ */ new Map();
  for (const d of inputs.issues.docs.map(decodedDoc)) {
    const id = d.data().studentId;
    if (!issues.has(id)) issues.set(id, []);
    issues.get(id).push(d);
  }
  const result = new Map(ids.map((id) => [id, { baseline: baselines.get(id) || { data: () => void 0 }, issues: { docs: issues.get(id) || [] } }]));
  const specs = [["intranetStudentFees", "studentId", "past", 241], ["intranetStudentPeriods", "studentId", "current", 241], ["intranetLegacyPeriods", "studentId", "legacy", 241], ["intranetLessonDrafts", "lesson.studentId", "draftSnapshot", 1001], ["intranetFeeApplications", "studentId", "applications", 121]];
  for (let offset = 0; offset < ids.length; offset += 40) {
    await Promise.all([ids.slice(offset, offset + 20), ids.slice(offset + 20, offset + 40)].filter((chunk) => chunk.length).map(async (chunk) => {
      await Promise.all(specs.map(async ([collection, field, key, limit]) => {
        const query = db.collection(collection).where(field, "in", chunk).limit(limit * chunk.length);
        const snapshot = tx ? await tx.get(query) : await validatedReviewRead(db, query, JSON.stringify([collection, field, [...chunk].sort()]), stats);
        const grouped = new Map(chunk.map((id) => [id, []]));
        for (const raw of snapshot.docs) {
          const doc = decodedDoc(raw);
          const id = field.split(".").reduce((value, k) => value?.[k], doc.data());
          grouped.get(id)?.push(doc);
        }
        if (snapshot.docs.length >= limit * chunk.length) throw Object.assign(Error("\uC6D4\uBCC4 \uB2E8\uAC00 \uC870\uD68C \uD55C\uB3C4\uB97C \uCD08\uACFC\uD588\uC2B5\uB2C8\uB2E4."), { status: 413 });
        for (const id of chunk) {
          const docs = grouped.get(id);
          result.get(id)[key] = { docs, size: docs.length };
        }
      }));
    }));
  }
  for (const value of result.values()) value.snapshots = [value.current, value.legacy];
  return result;
}

// deskLinks.js
var nameKey = (value) => String(value || "").normalize("NFC").trim();
function resolveDeskLinks(students, payments, statuses, manual = []) {
  const roster = students.filter((s) => s.name && !s.isAlias);
  const byId = new Map(roster.map((s) => [s.id, s]));
  const groups = /* @__PURE__ */ new Map();
  for (const s of roster) {
    const key = nameKey(s.name);
    groups.set(key, [...groups.get(key) || [], s]);
  }
  const rowsByName = /* @__PURE__ */ new Map();
  for (const row of [...payments, ...statuses]) {
    if (!rowsByName.has(row.studentName)) rowsByName.set(row.studentName, []);
    rowsByName.get(row.studentName).push(row);
  }
  const names = new Set(rowsByName.keys());
  for (const s of roster) names.add(s.name);
  const mappings = [], exceptions = [];
  for (const deskName of names) {
    const rows = rowsByName.get(deskName) || [];
    const ids = [...new Set(rows.map((r) => r.studentId).filter(Boolean))];
    const saved = manual.find((m) => m.deskName === deskName);
    const candidates = groups.get(nameKey(deskName)) || [];
    let studentId = "", method = "", reason = "";
    if (ids.length > 1 || ids.some((id) => !byId.has(id))) reason = "\uC218\uB0A9 \uC6D0\uBCF8\uC758 \uD559\uC0DD ID \uD655\uC778 \uD544\uC694";
    else if (saved && !byId.has(saved.studentId)) reason = "\uAE30\uC874 \uC5F0\uACB0 \uD559\uC0DD\uC774 \uB300\uD45C \uBA85\uBD80\uC5D0 \uC5C6\uC2B5\uB2C8\uB2E4.";
    else if (saved && ids.length && saved.studentId !== ids[0]) reason = "\uAE30\uC874 \uC5F0\uACB0\uACFC \uC218\uB0A9 \uC6D0\uBCF8 ID\uAC00 \uB2E4\uB985\uB2C8\uB2E4.";
    else if (saved) {
      studentId = saved.studentId;
      method = "manual";
    } else if (ids.length === 1 && rows.some((r) => !r.studentId) && (candidates.length !== 1 || candidates[0].id !== ids[0])) reason = "ID \uC5C6\uB294 \uB3D9\uBA85 \uAE30\uB85D\uC774 \uD568\uAED8 \uC788\uC2B5\uB2C8\uB2E4.";
    else if (ids.length === 1) {
      studentId = ids[0];
      method = "id";
    } else if (candidates.length === 1) {
      studentId = candidates[0].id;
      method = "name";
    } else reason = candidates.length ? "\uB3D9\uBA85\uC774\uC778: \uD559\uAD50\uC640 \uD559\uB144\uC744 \uD655\uC778\uD574 \uC5F0\uACB0\uD558\uC138\uC694." : "\uBA85\uBD80\uC640 \uD559\uC0DD\uBA85\uC774 \uB2E4\uB985\uB2C8\uB2E4.";
    if (studentId) mappings.push({ deskName, studentId, method });
    else if (rows.length) exceptions.push({ deskName, reason, candidates: [.../* @__PURE__ */ new Set([...candidates.map((s) => s.id), ...ids.filter((id) => byId.has(id)), ...saved && byId.has(saved.studentId) ? [saved.studentId] : []])], recordCount: rows.length });
  }
  return { mappings, exceptions };
}

// feecalcDesk.js
async function readMonthlyDesk(db, month, students) {
  const variants = deskMonthVariants(month);
  const [a, b, follow, contacts, mapped] = await Promise.all([
    ...["sourceMonth", "sourceDueMonth"].map((field) => db.collection("tuitionPayments").where(field, "in", variants).limit(5001).get()),
    db.collection("tuitionFollowups").where("monthName", "in", variants).limit(5001).get(),
    db.collection("tuitionContactLogs").where("monthName", "in", variants).limit(5001).get(),
    db.collection("intranetDeskStudentMappings").where("month", "==", month).limit(5001).get()
  ]);
  if ([a, b, follow, contacts, mapped].some((s) => s.size > 5e3)) throw Object.assign(Error("\uC6D4\uBCC4 \uC218\uB0A9 \uC870\uD68C \uD55C\uB3C4\uB97C \uCD08\uACFC\uD588\uC2B5\uB2C8\uB2E4."), { status: 413 });
  const docs = new Map([...a.docs, ...b.docs].map((d) => [d.id, d]));
  const payments = [...docs.values()].filter((d) => isDeskLedgerPayment(d.data())).map((d) => deskPayment(d.id, d.data())).filter((p) => p.accountingMonth === month || p.blocked);
  const statuses = [...follow.docs, ...contacts.docs].map((d) => ({ studentId: d.data().studentId || "", studentName: d.data().studentName || "" }));
  const links = resolveDeskLinks(students, payments, statuses, mapped.docs.map((d) => d.data()));
  return { payments, statuses: [], ...links };
}

// balanceAnchor.js
var BALANCE_START = "2026-09";
function balanceHistoryStart(month, periods = {}) {
  return Object.keys(periods).filter((m) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(m) && m <= month && periods[m]?.opening?.amount != null).sort().at(-1) || BALANCE_START;
}
function resolveBalanceOpening(month, periods, loadedMonths, summaries) {
  let opening = 0;
  for (let m = balanceHistoryStart(month, periods); m <= month; ) {
    const saved = periods[m]?.opening?.amount;
    if (saved != null) opening = Number.isFinite(saved) ? saved : null;
    if (m === month) break;
    const row = summaries.find((s) => s.month === m);
    const paid = periods[m]?.paid?.amount ?? row?.paid;
    opening = opening === null || !loadedMonths.includes(m) || !row || row.unresolved || !Number.isFinite(row.charges) || !Number.isFinite(paid) ? null : Math.round((opening + row.charges - paid) * 100) / 100;
    const [year, number] = m.split("-").map(Number);
    m = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`;
  }
  return opening;
}

// balanceHistory.js
function historyMonths(start, end) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(start) || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(end) || start > end) throw Object.assign(Error("\uC774\uC6D4 \uC870\uD68C \uAE30\uAC04 \uC624\uB958"), { status: 400 });
  const months = [];
  for (let m = start; m < end; ) {
    months.push(m);
    const [y, n] = m.split("-").map(Number);
    m = n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, "0")}`;
  }
  if (months.length > 240) throw Object.assign(Error("\uC774\uC6D4 \uC870\uD68C \uAE30\uAC04\uC740 240\uAC1C\uC6D4 \uC774\uB0B4\uB85C \uC120\uD0DD\uD558\uC138\uC694."), { status: 413 });
  return months;
}
export {
  balanceHistoryStart,
  billingModelVersion,
  discountPolicyFor,
  estimatedCharge,
  historyMonths,
  inheritFees,
  projectBalanceMonth,
  projectMonthlyLessons,
  readCarriedFees,
  readMonthlyDesk,
  recoverIssueFees,
  resolveBalanceOpening,
  resolveDeskLinks,
  reviewFeeInputs,
  savedBillingLessons
};
