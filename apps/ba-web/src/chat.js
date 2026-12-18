/**
 * BA Agent — Chat Workspace Script
 *
 * Handles:
 * - 8 sections navigation (2 groups)
 * - Chat messaging with SSE streaming
 * - Real-time flags/data updates
 * - Workspace form rendering
 */

// Platform: login, project context and read-only mode (must load first).
import { isEmbedded } from './platform.js';
import { sendChatMessage, reconcileContinuity, getFeature, getChatHistory, exportFeature, exportAndOpenDesigner, getFeatureWikiPreview, getFeatureDocuments, downloadBpmn, saveTouchpoints } from './api.js';
import { initColumnResize } from './column-resize.js';
import { escapeHtml, formatChatMarkdown } from './markdown.js';
import { extractAgentChoices, extractFeedbackFixChoices, formatBatchSubmission, formatChoiceSubmission, isLocalDismissChoice, isNextSectionNavigationChoice, isProceduralChoicePrompt, isUpdateChoice, resolveOptionTargetSection, stripAgentChoicesTag } from './agent-choices.js';
import { buildAgentFixPrompt, groupValidationFindings } from './validation-fix.js';
import { destroyBpmnPreview, fitBpmnPreview, renderBpmnDiagram, resizeBpmnPreview } from './bpmn-viewer.js';
import { createBpmnStoryViews } from './bpmn-story-views.js';
import { renderApprovedWikiDocs } from './wiki-docs-list.js';

// ── Section Definitions ──────────────────────────────────────

const TIER1_IDS = ['feature_definition', 'business_rules', 'workflow', 'use_cases'];

const SECTIONS = [
  {
    id: 'feature_definition', group: 1, num: 'SEC-01',
    title: 'Feature Definition', sub: 'Định nghĩa tính năng',
    flags: [
      { id: 'FD-F1', label: 'Goal (Mục tiêu & Giá trị nghiệp vụ)', severity: 'blocker' },
      { id: 'FD-F2', label: 'Actors (Tác nhân ≥ 2)', severity: 'blocker' },
      { id: 'FD-F3', label: 'Scope In (Phạm vi bao gồm ≥ 1)', severity: 'blocker' },
      { id: 'FD-F5', label: 'No scope conflict (Scope In vs Out)', severity: 'blocker' },
      { id: 'FD-F4', label: 'Scope Out (Phạm vi ngoại trừ ≥ 1)', severity: 'warning' },
      { id: 'FD-F6', label: 'Continuity (Liên kết & Bàn giao feature)', severity: 'blocker' },
      { id: 'FD-F7', label: 'Screen Specs (Màn hình & Điều hướng ≥ 1)', severity: 'blocker' },
    ],
  },
  {
    id: 'business_rules', group: 1, num: 'SEC-02',
    title: 'Business Rules', sub: 'Quy tắc nghiệp vụ',
    flags: [
      { id: 'BR-F1', label: 'Min rules count >= 2', severity: 'blocker' },
      { id: 'BR-F2', label: 'All have source', severity: 'warning' },
      { id: 'BR-F3', label: 'Statements measurable', severity: 'blocker' },
      { id: 'BR-F4', label: 'No contradiction (BR & Scope In)', severity: 'blocker' },
      { id: 'BR-F5', label: 'True business rules', severity: 'warning' },
    ],
  },
  {
    id: 'workflow', group: 1, num: 'SEC-03',
    title: 'Workflow', sub: 'Quy trình luồng',
    flags: [
      { id: 'WF-F1', label: 'Main flow defined', severity: 'blocker' },
      { id: 'WF-F2', label: 'End-to-end & Scope In coverage', severity: 'blocker' },
      { id: 'WF-F3', label: 'Exception flows exist', severity: 'warning' },
      { id: 'WF-F4', label: 'Actor consistency', severity: 'blocker' },
      { id: 'WF-F5', label: 'BR references', severity: 'blocker' },
      { id: 'WF-F6', label: 'End states match handoffs', severity: 'blocker' },
      { id: 'WF-F7', label: 'Workflow BPMN connections', severity: 'blocker' },
    ],
  },
  {
    id: 'use_cases', group: 1, num: 'SEC-04',
    title: 'User Stories', sub: 'User stories + AC',
    flags: [
      { id: 'UC-F1', label: 'Min use cases >= 1', severity: 'blocker' },
      { id: 'UC-F2', label: 'Statement format', severity: 'blocker' },
      { id: 'UC-F3', label: 'Actor validity', severity: 'blocker' },
      { id: 'UC-F4', label: 'Rule linkage', severity: 'warning' },
      { id: 'UC-F5', label: 'No duplicate scope', severity: 'blocker' },
      { id: 'UC-F6', label: 'Actor coverage', severity: 'blocker' },
      { id: 'UC-F7', label: 'AC exists', severity: 'blocker' },
      { id: 'UC-F8', label: 'Happy path AC & Scope In coverage', severity: 'blocker' },
    ],
  },
  {
    id: 'bpmn_reference', group: 2, num: 'SEC-05',
    title: 'BPMN Reference', sub: 'Sơ đồ BPMN (Auto)',
    flags: [],
  },
  {
    id: 'ui_touchpoints', group: 2, num: 'SEC-06',
    title: 'UI Touchpoints', sub: 'Điểm chạm UI (Auto)',
    flags: [],
  },
  {
    id: 'open_questions', group: 2, num: 'SEC-07',
    title: 'Open Questions', sub: 'Câu hỏi tồn đọng',
    flags: [],
  },
  {
    id: 'assumptions', group: 2, num: 'SEC-08',
    title: 'Assumptions', sub: 'Giả định thiết kế',
    flags: [],
  },
];

// ── State ────────────────────────────────────────────────────

let activeSectionIndex = 0;
const activeSectionStorageKey = (id) => `ba.active-section.${id}`;
let sessionId = '';
let featureTitle = '';
let chatHistories = {};    // { sectionId: [{ sender, text }] }
let sectionStates = {};    // { sectionId: { status, flagValues, data, is_completable } }
let isSending = false;
const internalStartTriggeredSections = new Set();
let pendingEdits = [];     // [{ id, type: 'REMOVE'|'ADD', field: string, value: string, timestamp: number }]
let dbStateBackup = {};    // Backup data for canceling pending edits
let receivedStateUpdate = false;
let featureStatus = 'DRAFT';
let packageExported = false;
let designerEnabled = false;
let projectId = '';
let projectMemoryContext = {};
let bpmnExpanded = false;
let openQuestions = [];
let assumptions = [];
let wikiDocuments = [];
let wikiCompanyDocuments = null;
let wikiProjectDocuments = null;
let wikiValidationSummary = null;
let wikiDocsExpanded = false;
let wikiDocsDismissed = false;
/** Catalog UI only — hide until Validate is unlocked (not during FD/BR/WF/US drafting). */
let canProceedToValidation = false;
let lastValidation = null;
let canGenerateBpmn = false;
let activeUserStoryId = null;
/** Per-section workspace pane: form | spec | diagram | xml */
const workspaceViewBySection = {};

/** Normalize flag map values to status strings (PASS / WARNING / …). */
function flagStatusOf(value) {
  if (value == null) return 'PENDING';
  if (typeof value === 'string') return value.toUpperCase();
  if (typeof value === 'object' && value.status) return String(value.status).toUpperCase();
  return 'PENDING';
}

function normalizeFlagMap(rawFlags) {
  if (!rawFlags || typeof rawFlags !== 'object') return {};
  const out = {};
  for (const [key, val] of Object.entries(rawFlags)) {
    // Accept both FD-F1 and legacy FD_F1
    const id = key.replace(/_/g, '-');
    out[id] = flagStatusOf(val);
  }
  return out;
}

const FLAG_TONE_CLASS = { pass: 'done', warning: 'warning', fail: 'fail' };
const FLAG_TONE_ICON = { pass: '✓', warning: '!', fail: '✕' };

/**
 * Visual tone from evaluation status, not flag role.
 * PASS → green; optional-role open/pending → yellow; required incomplete or FAIL → red.
 */
function flagVisualTone(flag, rawStatus) {
  const status = flagStatusOf(rawStatus);
  if (status === 'PASS') return 'pass';
  if (status === 'FAIL') return 'fail';
  if (flag.severity === 'blocker') return 'fail';
  return 'warning';
}

function visibleSectionFlags(sec, flagValues) {
  const fd = sectionStates.feature_definition?.data || {};
  return sec.flags
    .map((flag) => flag.conditionalRequired
      ? { ...flag, severity: fd.continuity?.has_successor === false ? 'warning' : 'blocker' }
      : flag);
}

/** Count flags by visual status so header/sidebar match the grid colors. */
function flagProgress(sec, flagValues) {
  let pass = 0;
  let warning = 0;
  let fail = 0;
  visibleSectionFlags(sec, flagValues).forEach((f) => {
    const tone = flagVisualTone(f, flagValues[f.id]);
    if (tone === 'pass') pass += 1;
    else if (tone === 'warning') warning += 1;
    else fail += 1;
  });
  return { pass, warning, fail };
}

function formatFlagProgressParts(sec, flagValues) {
  if (!visibleSectionFlags(sec, flagValues).length) return null;
  const p = flagProgress(sec, flagValues);
  return {
    pass: `${p.pass} đạt`,
    warnings: `${p.warning} cảnh báo`,
    fails: p.fail ? `${p.fail} chưa đạt` : '',
  };
}

function formatFlagProgressCompact(sec, flagValues) {
  const parts = formatFlagProgressParts(sec, flagValues);
  if (!parts) return '';
  const bits = [parts.pass, parts.warnings];
  if (parts.fails) bits.push(parts.fails);
  return bits.join(' · ');
}

function unlockNextTier1(completedSectionId) {
  const curIdx = TIER1_IDS.indexOf(completedSectionId);
  if (curIdx < 0 || curIdx + 1 >= TIER1_IDS.length) return;
  const nextId = TIER1_IDS[curIdx + 1];
  const next = sectionStates[nextId];
  if (next && next.status === 'locked') {
    next.status = 'active';
  }
}

function applyCompletable(secId, completable) {
  const state = sectionStates[secId];
  if (!state) return;
  state.is_completable = Boolean(completable);
  if (completable) {
    state.status = 'completed';
    unlockNextTier1(secId);
    return;
  }
  if (state.status === 'completed') {
    state.status = 'in_progress';
  }
}

function applyStateUpdate(stateData, fallbackSectionId) {
  if (!stateData) return;
  receivedStateUpdate = true;

  const targetSecId = stateData.select_section || fallbackSectionId;
  const targetState = sectionStates[targetSecId] || sectionStates[fallbackSectionId];
  if (!targetState) return;

  if (stateData.flags && typeof stateData.flags === 'object') {
    for (const sid of TIER1_IDS) {
      const key = flagKeyForSection(sid);
      if (key && stateData.flags[key] && sectionStates[sid]) {
        sectionStates[sid].flagValues = normalizeFlagMap(stateData.flags[key]);
      }
    }
  }

  const nested = stateData.flags && stateData.flags[flagKeyForSection(targetSecId)];
  const secFlags =
    stateData.flags_for_section
    || nested
    || stateData[`${targetSecId}_flags`]
    || stateData.feature_definition_flags;
  const secData =
    stateData.data
    || stateData[`${targetSecId}_data`]
    || stateData.feature_definition_data
    || artifactDataForSection(stateData.artifacts, targetSecId);

  if (secFlags) targetState.flagValues = normalizeFlagMap(secFlags);
  if (secData) targetState.data = unwrapSectionData(secData, targetSecId);

  const statusMap = stateData.sections_status || {};
  const focusId = stateData.select_section || targetSecId;
  if (statusMap[targetSecId] === 'completed') {
    applyCompletable(targetSecId, true);
  } else if (statusMap[targetSecId]) {
    applyCompletable(targetSecId, false);
  } else if (focusId === targetSecId) {
    applyCompletable(targetSecId, Boolean(stateData.section_completable));
  }

  if (stateData.sections_status) {
    for (const [sid, st] of Object.entries(stateData.sections_status)) {
      if (!sectionStates[sid] || st == null) continue;
      if (st === 'needs_review') {
        sectionStates[sid].is_completable = false;
        sectionStates[sid].status = 'needs_review';
      } else if (st === 'completed') {
        applyCompletable(sid, true);
      } else if (TIER1_IDS.includes(sid)) {
        applyCompletable(sid, false);
        if (st === 'in_progress' && sectionStates[sid].status === 'locked') {
          sectionStates[sid].status = 'in_progress';
        }
      } else {
        sectionStates[sid].status = st;
      }
    }
  }

  if (stateData.feature_status) {
    featureStatus = stateData.feature_status;
  }
  if (stateData.project_context && typeof stateData.project_context === 'object') {
    projectMemoryContext = stateData.project_context;
  }
  if (stateData.package_exported != null) {
    packageExported = Boolean(stateData.package_exported);
  }
  if (stateData.designer_enabled != null) {
    designerEnabled = Boolean(stateData.designer_enabled);
  }
  if (stateData.chat_frozen) {
    packageExported = true;
  }
  if (Array.isArray(stateData.open_questions)) {
    openQuestions = stateData.open_questions;
  }
  if (Array.isArray(stateData.assumptions)) {
    assumptions = stateData.assumptions;
  }
  if (stateData.last_validation && Object.keys(stateData.last_validation).length) {
    lastValidation = stateData.last_validation;
  }
  if (stateData.active_user_story_id !== undefined) {
    activeUserStoryId = stateData.active_user_story_id || null;
  }
  if (stateData.can_proceed_to_validation != null) {
    const newlyUnlocked =
      Boolean(stateData.can_proceed_to_validation) && !canProceedToValidation;
    canProceedToValidation = Boolean(stateData.can_proceed_to_validation);
    if (newlyUnlocked) {
      void loadWikiDocuments().then(() => renderWikiDocuments());
    }
  }
  unlockGroup2IfReady();
  syncControlButtons(stateData);

  renderChatHeader();
  renderChecklist();
  renderWikiDocuments();
  renderWorkspace();
  renderSectionList();
  updateGlobalProgress();
}

const VALIDATE_STATUSES = ['PENDING_VALIDATION', 'VALIDATED', 'VALIDATION_FAILED', 'EXPORTED'];
const CHAT_FROZEN_REASON = 'Chat đã khoá sau khi Export';
const INFLIGHT_REASON = 'Đang xử lý — chờ lượt hiện tại kết thúc';
const CHAT_FROZEN_HINT = 'Chat đã khoá sau khi Export. Vẫn có thể Validate và Export lại theo wiki đã duyệt mới nhất.';

function isChatFrozen() {
  return packageExported || featureStatus === 'EXPORTED';
}

/** Mutate lock for regenerate — API uses EXPORTED status only (not package_exported). */
function isReadonlyFeature() {
  return featureStatus === 'EXPORTED';
}

function lastValidationPassed() {
  const outcome = lastValidation && lastValidation.status;
  return !outcome || outcome === 'passed' || outcome === 'passed_with_warnings';
}

function factoryPageHref(page) {
  const q = new URLSearchParams();
  if (sessionId) q.set('session', sessionId);
  if (featureTitle) q.set('title', featureTitle);
  if (projectId) q.set('project_id', projectId);
  return `${page}?${q.toString()}`;
}

function syncFactoryDockLinks() {
  const wiki = document.getElementById('linkDockWiki');
  const va = document.getElementById('linkDockVa');
  if (wiki) wiki.href = factoryPageHref('wiki.html');
  if (va) va.href = factoryPageHref('va.html');
}

function unlockGroup2IfReady() {
  const allDone = TIER1_IDS.every((id) => sectionStates[id] && sectionStates[id].status === 'completed');
  if (!allDone) return;
  canGenerateBpmn = true;
  for (const id of ['bpmn_reference', 'ui_touchpoints']) {
    if (sectionStates[id] && sectionStates[id].status === 'locked') {
      sectionStates[id].status = 'active';
    }
  }
}

function hasBpmnXml() {
  return Boolean(sectionStates.bpmn_reference?.data?.bpmn_xml_content);
}

function setControlEnabled(el, enabled, reason) {
  if (!el) return;
  el.disabled = !enabled;
  if (enabled || !reason) {
    el.removeAttribute('title');
    el.removeAttribute('aria-description');
  } else {
    el.title = reason;
    el.setAttribute('aria-description', reason);
  }
}

function setSendBusy(busy, { allowCancel = true } = {}) {
  const sendBtn = document.getElementById('btnSend');
  const cancelBtn = document.getElementById('btnCancelSend');
  const showCancel = Boolean(busy && allowCancel);
  if (sendBtn) {
    sendBtn.hidden = showCancel;
    sendBtn.classList.toggle('is-sending', busy);
    sendBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    sendBtn.setAttribute('aria-label', busy ? 'Đang xử lý...' : 'Gửi cho Agent');
  }
  if (cancelBtn) {
    cancelBtn.hidden = !showCancel;
    cancelBtn.disabled = !showCancel;
  }
}

function syncControlButtons(stateData = {}) {
  if (stateData.package_exported != null) {
    packageExported = Boolean(stateData.package_exported);
  }
  if (stateData.chat_frozen) {
    packageExported = true;
  }
  const chatFrozen = isChatFrozen();
  if (stateData.can_generate_bpmn != null) {
    canGenerateBpmn = Boolean(stateData.can_generate_bpmn) || hasBpmnXml();
  }
  const hasBpmn = hasBpmnXml();
  const canValidateBtn = !isSending && (
    canProceedToValidation || VALIDATE_STATUSES.includes(featureStatus)
  );
  const canExportPkg = !isSending && (
    featureStatus === 'VALIDATED'
    || (featureStatus === 'EXPORTED' && lastValidationPassed())
  );
  const canBpmn = hasBpmn || canGenerateBpmn;
  const canSend = !chatFrozen && !isSending;

  const lockReason = chatFrozen ? CHAT_FROZEN_REASON : (isSending ? INFLIGHT_REASON : '');
  setControlEnabled(
    document.getElementById('btnValidate'),
    canValidateBtn,
    canValidateBtn ? '' : (isSending ? INFLIGHT_REASON : 'Validate when Group 1 is complete and critical OQs are clear'),
  );
  setControlEnabled(
    document.getElementById('btnExport'),
    canExportPkg,
    canExportPkg ? '' : (featureStatus !== 'VALIDATED' && featureStatus !== 'EXPORTED' ? 'Export requires VALIDATED' : INFLIGHT_REASON),
  );
  setControlEnabled(
    document.getElementById('btnExportDesigner'),
    canExportPkg && designerEnabled,
    canExportPkg ? (designerEnabled ? '' : 'Designer handoff is disabled in BA configuration') : 'Designer handoff requires VALIDATED',
  );
  setControlEnabled(
    document.getElementById('btnExportBpmn'),
    canBpmn,
    canBpmn ? '' : 'BPMN unlocks after FD → BR → WF → UC',
  );
  const canRegen = canBpmn && !isReadonlyFeature() && !isSending;
  setControlEnabled(
    document.getElementById('btnRegenBpmn'),
    canRegen,
    canRegen
      ? ''
      : (isReadonlyFeature()
        ? 'BPMN regenerate locked after EXPORTED'
        : (canBpmn ? INFLIGHT_REASON : 'BPMN unlocks after FD → BR → WF → UC')),
  );
  setControlEnabled(document.getElementById('btnSend'), canSend, lockReason);
  const inputEl = document.getElementById('chatInput');
  if (inputEl) {
    inputEl.disabled = chatFrozen;
    inputEl.title = chatFrozen ? CHAT_FROZEN_REASON : '';
  }

  const hint = document.getElementById('composerLockHint');
  if (hint) {
    if (chatFrozen) {
      hint.hidden = false;
      hint.textContent = CHAT_FROZEN_HINT;
    } else if (isSending) {
      hint.hidden = false;
      hint.textContent = INFLIGHT_REASON;
    } else {
      hint.hidden = true;
      hint.textContent = '';
    }
  }

  syncFactoryDockLinks();

  const stampEl = document.getElementById('featureStatusBadge');
  if (stampEl) {
    stampEl.textContent = featureStatus;
    stampEl.dataset.status = featureStatus;
  }
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function flagKeyForSection(sectionId) {
  return ({
    feature_definition: 'fd',
    business_rules: 'br',
    workflow: 'wf',
    use_cases: 'uc',
  })[sectionId] || '';
}

function artifactDataForSection(artifacts, sectionId) {
  if (!artifacts) return null;
  if (sectionId === 'feature_definition') return artifacts.feature_definition || {};
  if (sectionId === 'business_rules') return { business_rules: artifacts.business_rules || [] };
  if (sectionId === 'workflow') return artifacts.workflow || {};
  if (sectionId === 'use_cases') return { use_cases: artifacts.use_cases || [] };
  if (sectionId === 'ui_touchpoints') {
    const items = artifacts.ui_touchpoints;
    if (Array.isArray(items)) return { ui_touchpoints: items };
    return items || null;
  }
  return artifacts[sectionId] || null;
}

function unwrapSectionData(data, sectionId) {
  if (!data || typeof data !== 'object') return {};
  if (sectionId === 'feature_definition') return data;
  if (sectionId === 'business_rules') {
    return Array.isArray(data.business_rules) ? data : { business_rules: data.business_rules || [] };
  }
  if (sectionId === 'use_cases') {
    return Array.isArray(data.use_cases) ? data : { use_cases: data.use_cases || [] };
  }
  if (sectionId === 'ui_touchpoints') {
    return Array.isArray(data.ui_touchpoints) ? data : { ui_touchpoints: data.ui_touchpoints || data.items || [] };
  }
  return data;
}

// ── DOM References ───────────────────────────────────────────

const chatStream = document.getElementById('chatStream');
const btnScrollBottom = document.getElementById('btnScrollBottom');
const chatInput = document.getElementById('chatInput');
const SCROLL_BOTTOM_THRESHOLD_PX = 80;
const COPY_FEEDBACK_RESET_MS = 1500;
let userScrolledUp = false;

function isNearBottom(el) {
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight <= SCROLL_BOTTOM_THRESHOLD_PX;
}

function updateScrollBottomBtn() {
  if (!btnScrollBottom || !chatStream) return;
  const shouldShow = userScrolledUp && !isNearBottom(chatStream);
  btnScrollBottom.hidden = !shouldShow;
}

function scrollChatToBottom(force = false) {
  if (!chatStream) return;
  if (force || !userScrolledUp) {
    chatStream.scrollTop = chatStream.scrollHeight;
    if (force) userScrolledUp = false;
  }
  updateScrollBottomBtn();
}

if (chatStream) {
  chatStream.addEventListener('scroll', () => {
    userScrolledUp = !isNearBottom(chatStream);
    updateScrollBottomBtn();
  });
}

if (btnScrollBottom) {
  btnScrollBottom.addEventListener('click', () => {
    userScrolledUp = false;
    if (chatStream) {
      chatStream.scrollTo({ top: chatStream.scrollHeight, behavior: 'smooth' });
    }
    btnScrollBottom.hidden = true;
  });
}
const btnSend = document.getElementById('btnSend');
const btnCancelSend = document.getElementById('btnCancelSend');
let activeChatAbortController = null;

function cancelActiveChat() {
  if (activeChatAbortController) {
    activeChatAbortController.abort();
    activeChatAbortController = null;
  }
}
const checklistGrid = document.getElementById('checklistGrid');
const pendingEditsBanner = document.getElementById('pendingEditsBanner');
const referenceAssetInput = document.getElementById('referenceAssetInput');
const btnAttachReference = document.getElementById('btnAttachReference');
function setAttachLabel(text) {
  const label = btnAttachReference?.querySelector('.attach-label');
  if (label) label.textContent = text;
}
let referenceAssets = [];

function readReferenceAsset(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error(`${file.name}: chỉ hỗ trợ file hình ảnh`));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      reject(new Error(`${file.name}: kích thước tối đa là 5MB`));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve({
      id: `reference-${crypto.randomUUID()}`,
      type: 'image',
      filename: file.name,
      uri: reader.result,
      usage: 'reference',
      instruction: 'Dùng làm hình ảnh tham khảo; được phép điều chỉnh theo layout UI.',
    });
    reader.onerror = () => reject(new Error(`Không đọc được ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function handleReferenceAssetChange() {
  const files = Array.from(referenceAssetInput?.files || []);
  try {
    const added = await Promise.all(files.slice(0, 3).map(readReferenceAsset));
    referenceAssets.push(...added);
    setAttachLabel(`Ảnh tham chiếu (${referenceAssets.length})`);
  } catch (err) {
    window.alert(err.message);
  } finally {
    if (referenceAssetInput) referenceAssetInput.value = '';
  }
}

// ── Pending Edits Banner Handler ──────────────────────────────

function renderPendingEditsBanner() {
  if (!pendingEditsBanner) return;

  if (pendingEdits.length === 0) {
    pendingEditsBanner.style.display = 'none';
    pendingEditsBanner.innerHTML = '';
    return;
  }

  const itemsHtml = pendingEdits.map(edit => {
    const verb = edit.type === 'REMOVE' ? 'Xóa' : 'Thêm';
    const prep = edit.type === 'REMOVE' ? 'khỏi' : 'vào';
    return `<div>• ${verb} "${escapeHtml(edit.value)}" ${prep} ${edit.field}</div>`;
  }).join('');

  pendingEditsBanner.style.display = 'flex';
  pendingEditsBanner.innerHTML = `
    <div>
      <div class="pending-edits-title">
        <span>⚡ Thay đổi thủ công chờ gửi (${pendingEdits.length}):</span>
      </div>
      <div class="pending-edits-list">
        ${itemsHtml}
      </div>
    </div>
    <button class="btn-clear-edits" id="btnClearEdits">✕ Hủy tất cả</button>
  `;

  const btnClear = document.getElementById('btnClearEdits');
  if (btnClear) {
    btnClear.onclick = handleClearPendingEdits;
  }
}

function handleClearPendingEdits() {
  pendingEdits = [];
  // Restore section data from backup if available
  const sec = SECTIONS[activeSectionIndex];
  if (dbStateBackup[sec.id]) {
    sectionStates[sec.id].data = JSON.parse(JSON.stringify(dbStateBackup[sec.id]));
  }
  renderPendingEditsBanner();
  renderWorkspace();
}

function handleRemoveTag(field, index) {
  const sec = SECTIONS[activeSectionIndex];
  const stateData = sectionStates[sec.id].data || {};
  const currentList = stateData[field] || [];

  if (index < 0 || index >= currentList.length) return;

  const itemToRemove = currentList[index];
  const tagValue = typeof itemToRemove === 'string'
    ? itemToRemove
    : (itemToRemove.name || itemToRemove.item || itemToRemove.id || itemToRemove.statement || '');

  // Save backup if not already saved
  if (!dbStateBackup[sec.id]) {
    dbStateBackup[sec.id] = JSON.parse(JSON.stringify(stateData));
  }

  // Remove locally
  currentList.splice(index, 1);
  stateData[field] = currentList;

  // Track pending edit
  pendingEdits.push({
    id: 'edit_' + Date.now(),
    type: 'REMOVE',
    field: field,
    value: tagValue,
    timestamp: Date.now(),
  });

  renderPendingEditsBanner();
  renderWorkspace();
}

function bindWorkspaceRemovals(wsEl, field) {
  wsEl.querySelectorAll(`.tag-chip-remove[data-field="${field}"], .ws-item-remove[data-field="${field}"]`).forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const index = parseInt(btn.getAttribute('data-index'), 10);
      handleRemoveTag(field, index);
    });
  });
}

function emptyWorkspaceHint(text) {
  return `<div style="font-size: 11.5px; color: var(--text-dim); padding: 8px 0;">${escapeHtml(text)}</div>`;
}

function workspaceTabsFor(sec) {
  if (sec.id === 'bpmn_reference') {
    return [
      { id: 'diagram', label: 'Diagram' },
      { id: 'xml', label: 'XML' },
    ];
  }
  if (sec.id === 'ui_touchpoints') {
    return [
      { id: 'form', label: 'List' },
      { id: 'spec', label: 'Spec' },
    ];
  }
  if (sec.group === 1) {
    return [
      { id: 'form', label: 'Form Editor' },
      { id: 'spec', label: 'Spec Output' },
    ];
  }
  return [];
}

function defaultWorkspaceView(sec) {
  const tabs = workspaceTabsFor(sec);
  if (!tabs.length) return null;
  if (sec.id === 'bpmn_reference') return 'diagram';
  return tabs[0].id;
}

function getWorkspaceView(sec) {
  const tabs = workspaceTabsFor(sec);
  const stored = workspaceViewBySection[sec.id];
  if (stored && tabs.some((t) => t.id === stored)) return stored;
  return defaultWorkspaceView(sec);
}

function setWorkspaceView(viewId) {
  const sec = SECTIONS[activeSectionIndex];
  workspaceViewBySection[sec.id] = viewId;
  renderWorkspace();
  const tab = document.querySelector(`.ws-seg-tab[data-ws-view="${CSS.escape(viewId)}"]`);
  if (tab) tab.focus();
}

function specPayloadFor(sec, data) {
  if (sec.id === 'ui_touchpoints') return { ui_touchpoints: data.ui_touchpoints || [] };
  if (sec.id === 'open_questions') return openQuestions;
  if (sec.id === 'assumptions') return assumptions;
  return data;
}

function renderSpecOutput(wsEl, payload, emptyHint) {
  const has = Array.isArray(payload)
    ? payload.length > 0
    : payload && typeof payload === 'object'
      ? Object.keys(payload).length > 0
      : Boolean(payload && String(payload).trim());
  if (!has) {
    wsEl.innerHTML = emptyWorkspaceHint(emptyHint || 'Chưa có spec.');
    return;
  }
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  wsEl.innerHTML = `
    <div class="field-group">
      <label class="field-label">Spec</label>
      <pre class="ws-json-fallback">${escapeHtml(text)}</pre>
    </div>
  `;
}

function renderBpmnXmlWorkspace(wsEl, data, state) {
  if (state.status === 'locked' && !data.bpmn_xml_content) {
    wsEl.innerHTML = emptyWorkspaceHint('BPMN mở sau khi hoàn tất tuần tự FD → BR → WF → UC.');
    return;
  }
  const xml = data.bpmn_xml_content || '';
  wsEl.innerHTML = `
    <div class="field-group">
      <label class="field-label">BPMN XML</label>
      ${xml
        ? `<pre class="ws-json-fallback">${escapeHtml(xml)}</pre>`
        : emptyWorkspaceHint('Chưa sinh BPMN. Hoàn tất UC rồi bấm Export BPMN.')}
    </div>
    <div class="ws-bpmn-actions">
      <button class="btn btn-cyan" type="button" id="btnWsExportBpmn" ${xml || canGenerateBpmn ? '' : 'disabled'}>Tải file .bpmn</button>
      <button class="btn" type="button" id="btnWsRegenBpmn" ${canGenerateBpmn && !isReadonlyFeature() ? '' : 'disabled'} title="${isReadonlyFeature() ? 'Feature is EXPORTED — BPMN regenerate is locked' : 'Rebuild diagram (ELK if available) and refresh preview'}">Regenerate diagram</button>
    </div>
  `;
  const btn = document.getElementById('btnWsExportBpmn');
  if (btn) btn.addEventListener('click', handleExportBpmn);
  const regen = document.getElementById('btnWsRegenBpmn');
  if (regen) regen.addEventListener('click', handleRegenerateBpmn);
}

function renderWorkspaceHeader(sec, view) {
  const tablist = document.getElementById('workspaceTablist');
  const tag = document.getElementById('workspaceTypeTag');
  const chrome = tablist && tablist.closest('.ws-chrome');
  if (tag) tag.textContent = sec.title || 'Workspace';
  if (!tablist) return;

  const tabs = workspaceTabsFor(sec);
  if (chrome) chrome.classList.toggle('is-plain', tabs.length === 0);
  if (!tabs.length) {
    tablist.hidden = true;
    tablist.innerHTML = '';
    return;
  }

  tablist.hidden = false;
  tablist.innerHTML = tabs.map((t) => {
    const selected = t.id === view;
    return `
      <button
        type="button"
        class="ws-seg-tab"
        role="tab"
        id="ws-tab-${t.id}"
        data-ws-view="${t.id}"
        aria-selected="${selected ? 'true' : 'false'}"
        tabindex="${selected ? '0' : '-1'}"
        aria-controls="workspaceBody"
      >${escapeHtml(t.label)}</button>
    `;
  }).join('');

  const body = document.getElementById('workspaceBody');
  const activeTab = tablist.querySelector(`[data-ws-view="${CSS.escape(view || '')}"]`);
  if (body) {
    if (activeTab) body.setAttribute('aria-labelledby', activeTab.id);
    else body.removeAttribute('aria-labelledby');
  }
}

function bindWorkspaceHeader() {
  const tablist = document.getElementById('workspaceTablist');
  if (!tablist || tablist.dataset.bound) return;
  tablist.dataset.bound = '1';

  tablist.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ws-view]');
    if (!btn || !tablist.contains(btn)) return;
    setWorkspaceView(btn.getAttribute('data-ws-view'));
  });

  tablist.addEventListener('keydown', (e) => {
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    if (!tabs.length) return;
    const current = document.activeElement;
    const idx = tabs.indexOf(current);
    let next = idx;
    if (e.key === 'ArrowRight') next = idx < 0 ? 0 : (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = idx < 0 ? tabs.length - 1 : (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    else return;
    e.preventDefault();
    setWorkspaceView(tabs[next].getAttribute('data-ws-view'));
  });
}

let bpmnViewSelection = { sessionId: '', key: 'overview' };

function renderBpmnWorkspace(wsEl, data, state) {
  const centerStage = document.getElementById('bpmnCenterStage');
  const chatStream = document.getElementById('chatStream');
  const chatPanel = document.querySelector('main.chat-panel');
  const xml = data.bpmn_xml_content || '';
  const stories = xml ? createBpmnStoryViews(xml, sectionStates.use_cases?.data?.use_cases) : [];
  const views = [
    { key: 'overview', label: 'Tổng quan' },
    ...stories.map(story => ({ ...story, key: `story:${story.id}` })),
    { key: 'full', label: 'Toàn bộ BPMN' },
  ];
  const isBpmnCenter = state.status !== 'locked' || Boolean(xml);
  if (centerStage) centerStage.hidden = !isBpmnCenter;
  if (chatStream) chatStream.hidden = isBpmnCenter;
  if (chatPanel) chatPanel.classList.toggle('bpmn-center-mode', isBpmnCenter);
  if (!isBpmnCenter) {
    wsEl.innerHTML = emptyWorkspaceHint('BPMN is available after FD, BR, WF, and UC are complete.');
    return;
  }
  if (centerStage) centerStage.innerHTML = `
    <div class="bpmn-center-heading bpmn-canvas-heading">
      BPMN diagram
      ${xml ? '<button type="button" class="btn" id="btnFitBpmn">Vừa khung</button>' : ''}
    </div>
    ${xml ? `
      ${stories.length ? `<nav class="bpmn-view-tabs" aria-label="Chế độ xem BPMN">${views.map(view => `
        <button type="button" class="btn" data-bpmn-view="${escapeHtml(view.key)}" title="${escapeHtml(view.label)}">${escapeHtml(view.label)}</button>
      `).join('')}</nav>` : ''}
      <div class="bpmn-preview" id="bpmnPreviewCanvas" aria-label="BPMN diagram preview"></div>
    ` : emptyWorkspaceHint('BPMN has not been generated yet. Complete UC, then choose Regenerate diagram or Export BPMN.')}
  `;
  wsEl.innerHTML = `
    <div class="field-group">
      <label class="field-label">BPMN Reference</label>
      <div class="ws-meta-row">
        <span class="ws-meta-pill">${escapeHtml(data.artifact_id || 'BPMN')}</span>
        <span class="ws-meta-pill">v${escapeHtml(data.version || 'unknown')}</span>
        <span class="ws-meta-pill">${escapeHtml(data.source || 'deterministic')}</span>
        <span class="ws-meta-pill">${escapeHtml(data.layout_engine || (String(xml).includes('exporterVersion') ? 'elk' : 'diy'))}</span>
      </div>
    </div>
    ${xml ? `
      <label class="bpmn-preview-hint"><input type="checkbox" id="bpmnShowLabels"> Hiện nhãn điều kiện và lỗi</label>
      <p class="bpmn-preview-hint" id="bpmnSelectionHint">Bấm vào task, đường nối hoặc sự kiện để đọc đầy đủ nội dung.</p>
      <p class="bpmn-preview-hint" id="bpmnSelectionDetails" aria-live="polite"></p>
      <details class="bpmn-view-transitions" id="bpmnBranchList" hidden></details>
    ` : ''}
    <div class="ws-bpmn-actions">
      <button class="btn btn-cyan" type="button" id="btnWsExportBpmn" ${xml || canGenerateBpmn ? '' : 'disabled'}>Download .bpmn</button>
      <button class="btn" type="button" id="btnWsRegenBpmn" ${canGenerateBpmn && !isReadonlyFeature() ? '' : 'disabled'} title="${isReadonlyFeature() ? 'Feature is EXPORTED; BPMN regenerate is locked' : 'Rebuild diagram (ELK if available) and refresh preview'}">Regenerate diagram</button>
    </div>
    ${stories.length ? `
      <nav class="bpmn-view-list" aria-label="Luồng đang xem">
        <span class="field-label">Luồng đang xem</span>
        ${views.map(view => `
          <button type="button" class="btn" data-bpmn-view="${escapeHtml(view.key)}">
            <span>${escapeHtml(view.label)}</span>${view.tasks ? `<small>${view.tasks.size} bước</small>` : ''}
          </button>
        `).join('')}
      </nav>
      <div id="bpmnStoryTransitions"></div>
    ` : ''}
  `;
  const btn = document.getElementById('btnWsExportBpmn');
  if (btn) btn.addEventListener('click', handleExportBpmn);
  const regen = document.getElementById('btnWsRegenBpmn');
  if (regen) regen.addEventListener('click', handleRegenerateBpmn);
  if (xml) {
    const canvas = document.getElementById('bpmnPreviewCanvas');
    const showLabels = wsEl.querySelector('#bpmnShowLabels');
    const fit = centerStage.querySelector('#btnFitBpmn');
    fit.addEventListener('click', fitBpmnPreview);
    let labelPreference;
    const selectionDetails = wsEl.querySelector('#bpmnSelectionDetails');
    const branchList = wsEl.querySelector('#bpmnBranchList');
    const buttons = [...centerStage.querySelectorAll('[data-bpmn-view]'), ...wsEl.querySelectorAll('[data-bpmn-view]')];
    const transitionPanel = wsEl.querySelector('#bpmnStoryTransitions');
    const defaultKey = stories.length ? 'overview' : 'full';
    const render = key => {
      const selected = views.find(view => view.key === key) || views.find(view => view.key === defaultKey);
      bpmnViewSelection = { sessionId, key: selected.key };
      for (const button of buttons) {
        button.setAttribute('aria-pressed', String(button.dataset.bpmnView === selected.key));
      }
      selectionDetails.textContent = '';
      if (transitionPanel) {
        transitionPanel.innerHTML = selected.transitions?.length ? `
          <details class="bpmn-view-transitions">
            <summary>Bước nối ngoài phạm vi (${selected.transitions.length})</summary>
            <ul>${selected.transitions.map(edge => `
              <li><strong>${edge.incoming ? 'Vào' : 'Ra'}</strong> ·
                ${escapeHtml(edge.from.name)} → ${escapeHtml(edge.to.name)}
                ${edge.label ? `<small>${escapeHtml(edge.label)}</small>` : ''}
              </li>`).join('')}
            </ul>
          </details>` : '';
      }
      const showOverview = selected.key === 'overview';
      fit.hidden = showOverview;
      showLabels.parentElement.hidden = showOverview;
      branchList.hidden = true;
      showLabels.checked = labelPreference ?? Boolean(selected.tasks);
      wsEl.querySelector('#bpmnSelectionHint').hidden = showOverview;
      canvas.classList.toggle('bpmn-overview', showOverview);
      if (!showOverview) {
        renderBpmnDiagram(canvas, selected.getXml ? selected.getXml() : xml, {
          showBranchLabels: showLabels.checked,
          selectionDetails,
          branchList,
          transitions: selected.transitions,
          relayout: selected.key === 'full' && data.source === 'deterministic_workflow',
        });
        return;
      }
      destroyBpmnPreview();
      delete canvas.dataset.bpmnReady;
      delete canvas.dataset.bpmnError;
      canvas.innerHTML = `
        <div class="bpmn-overview-map">
          <div class="bpmn-overview-root">Luồng nghiệp vụ</div>
          <div class="bpmn-overview-branches">
            ${stories.map(story => `
              <button type="button" data-bpmn-view="${escapeHtml(`story:${story.id}`)}" class="bpmn-overview-card">
                <span class="bpmn-overview-marker" aria-hidden="true">+</span>
                <span><strong>${escapeHtml(story.label)}</strong><small>${escapeHtml(story.id)} · ${story.tasks.size} bước</small></span>
              </button>
            `).join('')}
          </div>
        </div>`;
      for (const button of canvas.querySelectorAll('[data-bpmn-view]')) {
        button.addEventListener('click', () => {
          render(button.dataset.bpmnView);
          buttons.find(tab => tab.dataset.bpmnView === button.dataset.bpmnView)?.focus();
        });
      }
    };
    for (const button of buttons) button.addEventListener('click', () => render(button.dataset.bpmnView));
    showLabels.addEventListener('change', () => {
      labelPreference = showLabels.checked;
      render(bpmnViewSelection.key);
    });
    render(bpmnViewSelection.sessionId === sessionId ? bpmnViewSelection.key : defaultKey);
  }
}

function toggleBpmnExpand() {
  bpmnExpanded = !bpmnExpanded;
  const wrap = document.getElementById('bpmnPreviewWrap');
  const btn = document.getElementById('btnBpmnExpand');
  if (wrap) wrap.classList.toggle('is-expanded', bpmnExpanded);
  document.body.classList.toggle('bpmn-expanded', bpmnExpanded);
  if (btn) {
    btn.textContent = bpmnExpanded ? 'Collapse' : 'Expand';
    btn.setAttribute('aria-label', bpmnExpanded ? 'Collapse BPMN' : 'Expand BPMN');
  }
  requestAnimationFrame(() => resizeBpmnPreview());
}

function collapseBpmnExpand() {
  if (!bpmnExpanded) return;
  toggleBpmnExpand();
}

function renderTouchpointsWorkspace(wsEl, data, state) {
  if (state.status === 'locked') {
    wsEl.innerHTML = emptyWorkspaceHint('UI Touchpoints mở sau khi hoàn tất FD → BR → WF → UC (sau BPMN).');
    return;
  }
  const items = Array.isArray(data.ui_touchpoints) ? data.ui_touchpoints : [];
  // Older packages may hold a markdown table rule (":---") parsed as a screen: not shown.
  const isRule = (tp) => /^[\s:|-]*$/.test(String(tp.name || tp.screen || ''));
  const shown = items.filter((tp) => !isRule(tp)).length;
  const readonly = featureStatus === 'EXPORTED';
  // Read-only (after export): plain wrapping text instead of inputs.
  const field = (idx, name, value, label, placeholder = '') => readonly
    ? `<div class="tp-row"><span class="tp-row-label">${label}</span><span class="tp-value">${escapeHtml(value) || '—'}</span></div>`
    : `<label class="tp-row">
      <span class="tp-row-label">${label}</span>
      <input class="tp-input tp-field" data-field="${name}" data-index="${idx}" value="${escapeHtml(value)}" placeholder="${placeholder}" />
    </label>`;
  const cards = items.length === 0
    ? emptyWorkspaceHint('Chưa có touchpoint. Hoàn tất UC để Agent sinh danh sách màn hình.')
    : items.map((tp, idx) => {
      if (isRule(tp)) return '';
      const name = tp.name || tp.screen || '';
      const ucs = (tp.related_uc_ids || []).join(', ');
      const summary = [tp.actor, ucs, tp.notes].filter(Boolean).map(escapeHtml).join(' · ');
      return `
        <details class="tp-card" data-tp-index="${idx}" ${idx === items.findIndex((t) => !isRule(t)) ? 'open' : ''}>
          <summary class="tp-head">
            <span class="tp-num">${escapeHtml(tp.id || `UIT-${idx + 1}`)}</span>
            <span class="tp-title">
              <strong>${escapeHtml(name) || 'Màn hình chưa đặt tên'}</strong>
              <small>${summary || '—'}</small>
            </span>
            <span class="tp-kind">${escapeHtml(tp.interaction || 'form')}</span>
            <svg class="tp-chevron" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </summary>
          <div class="tp-body">
            ${field(idx, 'name', name, 'Màn hình', 'Tên màn hình')}
            <div class="tp-grid">
              ${field(idx, 'actor', tp.actor || '', 'Actor', 'ACT-…')}
              ${field(idx, 'related_uc_ids', ucs, 'UC', 'UC-01, UC-02')}
            </div>
            ${field(idx, 'trigger', tp.trigger || '', 'Trigger', 'Khi nào màn hình xuất hiện')}
            ${field(idx, 'goal', tp.goal || '', 'Mục tiêu', 'Người dùng cần làm được gì')}
            ${readonly
              ? field(idx, 'notes', tp.notes || '', 'Ghi chú')
              : `<label class="tp-row tp-row-top">
              <span class="tp-row-label">Ghi chú</span>
              <textarea class="tp-input tp-notes tp-field" data-field="notes" data-index="${idx}" rows="2" placeholder="BR liên quan, lưu ý cho Designer">${escapeHtml(tp.notes || '')}</textarea>
            </label>`}
            ${tp.bpmn_node_id ? `<span class="tp-node">BPMN · ${escapeHtml(tp.bpmn_node_id)}</span>` : ''}
          </div>
        </details>`;
    }).join('');
  const centerStage = document.getElementById('bpmnCenterStage');
  const chatStreamEl = document.getElementById('chatStream');
  const chatPanel = document.querySelector('main.chat-panel');
  const fullHtml = `
    <div class="tp-section ${readonly ? 'is-readonly' : ''}">
      <div class="tp-section-head">
        <div>
          <strong>Màn hình cho Designer</strong>
          <small>${readonly ? 'Đã bàn giao — chỉ xem' : 'Kiểm tra và chỉnh trước khi bàn giao'}</small>
        </div>
        <span class="count-pill">${shown}</span>
      </div>
      ${cards}
    </div>
    ${readonly ? '' : '<button class="btn btn-cyan tp-save" type="button" id="btnSaveTouchpoints">Lưu touchpoints</button>'}
  `;
  if (centerStage) {
    centerStage.hidden = false;
    if (chatStreamEl) chatStreamEl.hidden = true;
    if (chatPanel) chatPanel.classList.add('bpmn-center-mode');
    centerStage.innerHTML = `<div class="tp-center-stage">${fullHtml}</div>`;
    wsEl.innerHTML = `
      <div class="tp-section">
        <div class="tp-section-head">
          <div>
            <strong>Màn hình cho Designer</strong>
            <small>Đang hiển thị và chỉnh sửa ở khung chính giữa.</small>
          </div>
          <span class="count-pill">${shown}</span>
        </div>
      </div>
    `;
    const btn = centerStage.querySelector('#btnSaveTouchpoints');
    if (btn) {
      btn.addEventListener('click', () => handleSaveTouchpoints(centerStage));
    }
    return;
  }
  wsEl.innerHTML = fullHtml;
  const btn = document.getElementById('btnSaveTouchpoints');
  if (btn) {
    btn.addEventListener('click', () => handleSaveTouchpoints(wsEl));
  }
}

async function handleSaveTouchpoints(wsEl) {
  const items = Array.isArray(sectionStates.ui_touchpoints?.data?.ui_touchpoints)
    ? sectionStates.ui_touchpoints.data.ui_touchpoints.map((tp) => ({ ...tp }))
    : [];
  wsEl.querySelectorAll('.tp-field').forEach((el) => {
    const idx = Number(el.getAttribute('data-index'));
    const field = el.getAttribute('data-field');
    if (!items[idx]) return;
    if (field === 'related_uc_ids') {
      items[idx][field] = el.value.split(',').map((s) => s.trim()).filter(Boolean);
    } else {
      items[idx][field] = el.value;
      if (field === 'name') items[idx].screen = el.value;
    }
  });
  try {
    const saved = await saveTouchpoints(sessionId, items);
    sectionStates.ui_touchpoints.data = { ui_touchpoints: saved.ui_touchpoints || items };
    renderWorkspace();
  } catch (err) {
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({ sender: 'agent', text: `⚠️ Touchpoints: ${err.message}` });
    renderChatMessages();
  }
}


function truncateChatError(message, maxLen = 480) {
  const text = String(message || 'Unknown error').trim() || 'Unknown error';
  // Prefer first line of API/HTML dumps so the bubble stays readable.
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) || text;
  const compact = firstLine.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1)}…`;
}

function buildOpenQuestionsIntro() {
  const questions = Array.isArray(openQuestions) ? openQuestions : [];
  const unresolved = questions.filter((item) =>
    String(item.status || 'open').toLowerCase() !== 'resolved',
  );
  const pendingSync = questions.filter((item) =>
    ['pending', 'failed'].includes(String(item.sync_status || '').toLowerCase()),
  );
  const formatQuestion = (item) => {
    const id = item.id || 'OQ';
    const severity = item.severity ? ` (${item.severity})` : '';
    const question = item.question || 'Cần làm rõ quyết định nghiệp vụ.';
    let prompt = 'Hãy chốt quyết định cụ thể cho mục này.';
    if (/sso|đồng bộ tài khoản/i.test(question)) {
      prompt = 'Chốt tài khoản phải có sẵn hay được tạo khi đăng nhập lần đầu; nêu thêm điều kiện liên kết nếu có.';
    } else if (/mật khẩu|password/i.test(question)) {
      prompt = 'Chốt độ dài, nhóm ký tự bắt buộc và các giới hạn/lịch đổi mật khẩu.';
    } else if (/otp|mã xác thực/i.test(question)) {
      prompt = 'Chốt thời hạn OTP, số lần nhập sai và thời gian chờ gửi lại.';
    }
    return `- **${id}${severity}:** ${question}${unresolved.includes(item) ? `\n  ${prompt}` : ''}`;
  };

  if (unresolved.length) {
    return [
      `Mình đã rà soát BA package. **SEC-07 có ${unresolved.length} câu hỏi cần bạn chốt trước khi Validate:**`,
      unresolved.map(formatQuestion).join('\n'),
      'Bạn có thể trả lời một hoặc nhiều câu trong cùng tin nhắn theo mã, ví dụ: `OQ-001: yêu cầu tài khoản GJU tồn tại trước khi đăng nhập SSO`. Sau đó mình sẽ cập nhật artifact liên quan, rà soát các bước bị ảnh hưởng và báo kết quả. Nếu đồng bộ chưa xong, mình sẽ nêu rõ và không báo hoàn tất.',
    ].join('\n\n');
  }

  if (pendingSync.length) {
    return [
      `Bạn đã chốt ${questions.length} câu hỏi Open Questions. Các câu hỏi và câu trả lời hiện có ở panel bên phải; còn ${pendingSync.length} mục cần đồng bộ vào artifact.`,
      questions.map(formatQuestion).join('\n'),
      'Mình sẽ phản hồi tại đây sau khi thử cập nhật và rà soát các bước liên quan. Chưa nên Validate cho tới khi đồng bộ xong.',
    ].join('\n\n');
  }

  if (questions.length) {
    return [
      'Mình đã rà soát các Open Questions; hiện không còn câu nào chờ bạn chốt.',
      questions.map(formatQuestion).join('\n'),
      'Nếu bạn sửa quyết định nghiệp vụ, hãy nêu mã OQ và nội dung mới để mình cập nhật, rà soát ảnh hưởng rồi báo lại.',
    ].join('\n\n');
  }

  return 'Mình đã rà soát BA package và hiện chưa có Open Question cần chốt. Nếu bạn bổ sung hoặc sửa nghiệp vụ, hãy mô tả tại đây để mình rà soát các bước liên quan trước khi Validate.';
}

function isOpenQuestionsIntroText(text) {
  const s = String(text || '').trim();
  return (
    s.startsWith('Mình đã rà soát BA package') ||
    s.startsWith('Mình đã rà soát các Open Questions')
  );
}

function ensureOpenQuestionsIntro(sectionId) {
  if (sectionId !== 'open_questions') return;
  const rawHistory = chatHistories[sectionId] || [];
  const questionIds = (Array.isArray(openQuestions) ? openQuestions : [])
    .map((item) => String(item.id || '').toUpperCase())
    .filter(Boolean)
    .sort();
  const storageKey = `ba-open-questions-intro:${sessionId}`;
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
  } catch (_) {
    saved = null;
  }
  if (!saved || saved.questionIds?.join('|') !== questionIds.join('|')) {
    saved = { questionIds, text: buildOpenQuestionsIntro() };
    try {
      localStorage.setItem(storageKey, JSON.stringify(saved));
    } catch (_) {
      // Keep the in-memory transcript usable when browser storage is unavailable.
    }
  }
  let keptIntro = false;
  const history = rawHistory.filter((message) => {
    if (message.sender === 'agent' && (isOpenQuestionsIntroText(message.text) || message.text === saved.text)) {
      if (keptIntro) return false;
      keptIntro = true;
      message.text = saved.text;
    }
    return true;
  });
  if (!keptIntro) {
    history.unshift({ sender: 'agent', text: saved.text });
  }
  chatHistories[sectionId] = history;
}

const SECTION_INTRO_CONFIG = {
  feature_definition: [
    'Chúng ta sẽ chốt **SEC-01 · Feature Definition** với các nội dung cốt lõi sau:',
    '',
    '1. **Goal** — Mục tiêu & giá trị nghiệp vụ của tính năng',
    '2. **Actors** — Các tác nhân (người dùng / hệ thống) tham gia',
    '3. **Scope In / Scope Out** — Phạm vi thực hiện và phạm vi loại trừ',
    '4. **Screen Specs** — Danh sách màn hình & luồng điều hướng trong tính năng',
    '5. **Continuity** — Điểm bàn giao sang tính năng khác (nếu có)',
  ].join('\n'),
  business_rules: [
    'Chúng ta sẽ chốt **SEC-02 · Business Rules** với các nội dung cốt lõi sau:',
    '',
    '1. **Danh sách Business Rules** — Các quy tắc nghiệp vụ dạng *điều kiện → kết quả đo được* (tối thiểu 2 quy tắc)',
    '2. **Source & Consistency** — Nguồn quy định (nếu có) và đảm bảo khớp với **Scope In**',
  ].join('\n'),
  workflow: [
    'Chúng ta sẽ chốt **SEC-03 · Workflow** với các nội dung cốt lõi sau:',
    '',
    '1. **Main Flow** — Luồng xử lý chính (tối thiểu 3 bước) bao phủ **Scope In** và gắn đúng **Actors**',
    '2. **Alternative & Exception Flows** — Các nhánh rẽ/xử lý lỗi gắn với **Business Rules**',
    '3. **End States** — Trạng thái kết thúc và điểm bàn giao khớp **Continuity**',
  ].join('\n'),
  use_cases: [
    'Chúng ta sẽ chốt **SEC-04 · User Stories** với các nội dung cốt lõi sau:',
    '',
    '1. **User Stories** — Dạng *"Là …, tôi muốn … để …"* bao phủ đầy đủ **Actors** & **Scope In**',
    '2. **Acceptance Criteria** — Tiêu chí nghiệm thu **Given / When / Then** gắn với **Business Rules**',
  ].join('\n'),
};

const dismissedStarterSections = new Set();

function buildSectionIntro(sectionId) {
  return SECTION_INTRO_CONFIG[sectionId] || '';
}

async function loadSectionHistory(sectionId, { refresh = false } = {}) {
  const local = Array.isArray(chatHistories[sectionId]) ? chatHistories[sectionId] : [];
  const sectionIntro = buildSectionIntro(sectionId);
  try {
    const historyRes = await getChatHistory(sessionId, sectionId);
    if (historyRes && historyRes.messages && historyRes.messages.length > 0) {
      const serverMessages = historyRes.messages.map(m => ({
        sender: m.sender,
        text: m.text,
      }));
      // On section navigation the persisted server transcript is authoritative;
      // otherwise a cached transcript can hide updates made in another step/tab.
      // Keep local-only messages during the initial load in case a just-sent turn
      // has not been persisted yet.
      if (!refresh && local.length > serverMessages.length) {
        chatHistories[sectionId] = local;
      } else {
        chatHistories[sectionId] = serverMessages;
      }
      if (
        sectionIntro &&
        chatHistories[sectionId].length > 0 &&
        !chatHistories[sectionId].some((m) => m.sender === 'agent' && m.text.startsWith('Chuyển sang **'))
      ) {
        chatHistories[sectionId] = [{ sender: 'agent', text: sectionIntro }, ...chatHistories[sectionId]];
      }
    } else if (local.length > 0) {
      // Keep rendered history when the API returns empty after an error/reload race.
      chatHistories[sectionId] = local;
    } else {
      chatHistories[sectionId] = [];
      if (TIER1_IDS.includes(sectionId) && sectionIntro) {
        chatHistories[sectionId].push({ sender: 'agent', text: sectionIntro, isLocalIntro: true });
      } else if (sectionIntro) {
        chatHistories[sectionId].push({ sender: 'agent', text: sectionIntro });
      }
    }
  } catch (err) {
    console.warn('Failed to load chat history:', err);
    if (local.length > 0) {
      chatHistories[sectionId] = local;
    }
  } finally {
    ensureOpenQuestionsIntro(sectionId);
    renderChatMessages();
  }
}

// ── Initialization ───────────────────────────────────────────

function setupChecklistToggle() {
  const card = document.getElementById('checklistCard');
  const head = card?.querySelector('.checklist-header');
  if (!card || !head) return;
  let collapsed = false;
  try { collapsed = localStorage.getItem('ba.checklist.collapsed') === '1'; } catch { /* private mode */ }
  card.classList.toggle('is-collapsed', collapsed);
  head.setAttribute('aria-expanded', String(!collapsed));
  head.addEventListener('click', () => {
    const next = !card.classList.contains('is-collapsed');
    card.classList.toggle('is-collapsed', next);
    head.setAttribute('aria-expanded', String(!next));
    try { localStorage.setItem('ba.checklist.collapsed', next ? '1' : '0'); } catch { /* ignore */ }
  });
}

async function init() {
  setupChecklistToggle();
  // Parse URL params
  const params = new URLSearchParams(window.location.search);
  sessionId = params.get('session') || '';
  featureTitle = params.get('title') || 'Feature';
  projectId = params.get('project_id') || '';

  if (!sessionId) {
    alert('Thiếu session ID. Vui lòng tạo dự án mới từ Document Manager.');
    window.location.href = 'index.html';
    return;
  }

  // Set header info (the title comes from the feature itself when the URL has none)
  document.getElementById('headerFeatureTitle').textContent = featureTitle;
  if (!params.get('title')) {
    getFeature(sessionId).then((f) => {
      const title = f?.title || f?.feature_title;
      if (title) {
        featureTitle = title;
        document.getElementById('headerFeatureTitle').textContent = title;
      }
    }).catch(() => {});
  }
  document.getElementById('sessionTag').textContent = projectId
    ? `Phiên ${sessionId.slice(0, 8)} · ${projectId}`
    : `Phiên ${sessionId.slice(0, 8)}`;

  // Initialize chat histories
  SECTIONS.forEach(sec => {
    chatHistories[sec.id] = [];
    const viewOnly = sec.id === 'open_questions' || sec.id === 'assumptions';
    sectionStates[sec.id] = {
      status: sec.group === 1
        ? (sec.id === 'feature_definition' ? 'active' : 'locked')
        : (viewOnly ? 'active' : 'locked'),
      flagValues: {},
      data: {},
      is_completable: false,
    };
  });

  try {
    const savedId = localStorage.getItem(activeSectionStorageKey(sessionId));
    const savedIndex = SECTIONS.findIndex((sec) => sec.id === savedId);
    if (savedIndex >= 0) activeSectionIndex = savedIndex;
  } catch { /* storage may be unavailable */ }

  // Reconcile legacy scope before loading flags; no synthetic chat turn.
  try { await reconcileContinuity(sessionId); } catch (err) { console.warn('Continuity sync:', err); }
  // Try to load existing data from DB
  try {
    const feature = await getFeature(sessionId);
    if (feature) {
      if (feature.project_context && typeof feature.project_context === 'object') projectMemoryContext = feature.project_context;
      if (feature.feature_status) featureStatus = feature.feature_status;
      if (feature.package_exported != null) packageExported = Boolean(feature.package_exported);
      if (feature.designer_enabled != null) designerEnabled = Boolean(feature.designer_enabled);
      if (feature.chat_frozen) packageExported = true;
      if (feature.project_id) projectId = feature.project_id;
      if (Array.isArray(feature.open_questions)) openQuestions = feature.open_questions;
      if (Array.isArray(feature.assumptions)) assumptions = feature.assumptions;
      if (feature.last_validation) lastValidation = feature.last_validation;
      if (feature.can_generate_bpmn) canGenerateBpmn = true;
      if (feature.can_proceed_to_validation != null) {
        canProceedToValidation = Boolean(feature.can_proceed_to_validation);
      }
      if (feature.active_user_story_id !== undefined) {
        activeUserStoryId = feature.active_user_story_id || null;
      }
      if (feature.sections) {
        for (const [secId, secData] of Object.entries(feature.sections)) {
          if (sectionStates[secId]) {
            sectionStates[secId].data = unwrapSectionData(secData.data || {}, secId);
            sectionStates[secId].flagValues = normalizeFlagMap(secData.flags || {});
            applyCompletable(secId, Boolean(secData.is_completable));
            if (secData.status === 'needs_review') {
              sectionStates[secId].is_completable = false;
              sectionStates[secId].status = 'needs_review';
            }
          }
        }
        unlockGroup2IfReady();
      }
      syncControlButtons(feature);
    }
  } catch (err) {
    console.warn('Could not load existing feature data:', err);
  }

  bindEvents();
  initColumnResize(document.querySelector('.app-container'), 'ba-chat-column-widths');
  const vaLink = document.getElementById('linkOpenVa');
  if (vaLink && sessionId) {
    vaLink.href = factoryPageHref('va.html');
  }
  syncFactoryDockLinks();
  await loadSectionHistory(SECTIONS[activeSectionIndex].id);
  if (canProceedToValidation) {
    await loadWikiDocuments();
  }
  renderAll();
}

async function loadWikiDocuments() {
  if (!sessionId || !canProceedToValidation) return;
  try {
    const payload = await getFeatureDocuments(sessionId);
    wikiDocuments = payload.documents || [];
    wikiCompanyDocuments = payload.company_documents || null;
    wikiProjectDocuments = payload.project_documents || null;
    wikiValidationSummary = payload.wiki_validation || null;
  } catch (err) {
    console.warn('Could not load wiki documents:', err);
  }
}

function bindEvents() {
  btnSend.addEventListener('click', handleSend);
  if (btnCancelSend) btnCancelSend.addEventListener('click', cancelActiveChat);
  if (btnAttachReference && referenceAssetInput) {
    btnAttachReference.addEventListener('click', () => referenceAssetInput.click());
    referenceAssetInput.addEventListener('change', handleReferenceAssetChange);
  }

  const btnValidate = document.getElementById('btnValidate');
  if (btnValidate) {
    btnValidate.addEventListener('click', handleValidate);
  }
  const btnExport = document.getElementById('btnExport');
  if (btnExport) {
    btnExport.addEventListener('click', handleExport);
  }
  const btnExportDesigner = document.getElementById('btnExportDesigner');
  if (btnExportDesigner) {
    btnExportDesigner.addEventListener('click', openBaWikiApproval);
  }
  const btnExportBpmn = document.getElementById('btnExportBpmn');
  if (btnExportBpmn) {
    btnExportBpmn.addEventListener('click', handleExportBpmn);
  }
  const btnRegenBpmn = document.getElementById('btnRegenBpmn');
  if (btnRegenBpmn) {
    btnRegenBpmn.addEventListener('click', handleRegenerateBpmn);
  }

  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });

  bindWorkspaceHeader();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') collapseBpmnExpand();
  });
}

// ── Rendering ────────────────────────────────────────────────

function renderAll() {
  renderSectionList();
  renderChatHeader();
  renderChecklist();
  renderWikiDocuments();
  renderChatMessages();
  renderWorkspace();
  updateGlobalProgress();
}

function renderWikiDocuments() {
  const card = document.getElementById('wikiDocsCard');
  const showButton = document.getElementById('btnWikiToggle');
  const closeButton = document.getElementById('btnWikiClose');
  if (closeButton) {
    closeButton.onclick = () => {
      wikiDocsDismissed = true;
      renderWikiDocuments();
    };
  }
  if (showButton) {
    showButton.onclick = () => {
      wikiDocsDismissed = false;
      renderWikiDocuments();
    };
  }
  // Evidence catalog is for Validate — do not show during Tier-1 drafting.
  if (card) {
    card.hidden = !canProceedToValidation || wikiDocsDismissed;
  }
  if (showButton) showButton.hidden = !canProceedToValidation || !wikiDocsDismissed;
  if (!canProceedToValidation) return;
  renderApprovedWikiDocs(wikiDocuments, {
    escapeHtml,
    expanded: wikiDocsExpanded,
    projectId,
    companyDocuments: wikiCompanyDocuments || undefined,
    projectDocuments: wikiProjectDocuments || undefined,
    wikiValidation: wikiValidationSummary || undefined,
    onToggle: (next) => {
      wikiDocsExpanded = next;
      renderWikiDocuments();
    },
  });
}

function renderSectionList() {
  const g1El = document.getElementById('group1List');
  const g2El = document.getElementById('group2List');
  g1El.innerHTML = '';
  g2El.innerHTML = '';
  const valGrouped = groupValidationFindings(lastValidation, SECTIONS);

  SECTIONS.forEach((sec, idx) => {
    const state = sectionStates[sec.id];
    const isActive = idx === activeSectionIndex;
    if (sec.id === 'open_questions' && (!Array.isArray(openQuestions) || openQuestions.length === 0) && !isActive) {
      return;
    }
    if (sec.id === 'assumptions' && (!Array.isArray(assumptions) || assumptions.length === 0) && !isActive) {
      return;
    }
    const isLocked = state.status === 'locked';

    const flagValues = state.flagValues || {};
    const progress = formatFlagProgressParts(sec, flagValues);
    const valBucket = valGrouped.bySection.get(sec.id);
    const valErrCount = valGrouped.isFailed && valBucket ? valBucket.errors.length : 0;

    const item = document.createElement('div');
    item.className = `section-item ${isActive ? 'active' : ''} ${isLocked ? 'locked' : ''}`;
    item.dataset.sectionId = sec.id;

    if (!isLocked) {
      item.addEventListener('click', () => selectSection(idx));
    }

    const stampHtml = REGISTER_IDS.has(sec.id) ? getRegisterStamp(sec.id) : getStatusStamp(state.status);
    const valBadgeHtml = valErrCount > 0 ? `<span class="section-val-err">${valErrCount} lỗi VA</span>` : '';
    const failStat = progress && progress.fails
      ? `<span class="stat-fail">${progress.fails}</span>`
      : '';
    const statsAria = progress
      ? [progress.pass, progress.warnings, progress.fails].filter(Boolean).join(', ')
      : '';
    const statsHtml = progress
      ? `<span class="section-item-stats" aria-label="${statsAria}">
          <span class="stat-pass">${progress.pass}</span>
          <span class="stat-warn">${progress.warnings}</span>
          ${failStat}
        </span>`
      : '';

    item.innerHTML = `
      <div class="section-item-head">
        <span class="mono section-item-id">${sec.num}</span>
        <span class="section-item-title">${sec.title}</span>
        ${valBadgeHtml}
        ${stampHtml}
      </div>
      <div class="section-item-body">
        <span class="section-item-sub">${sec.sub}</span>
        ${statsHtml}
      </div>
    `;

    if (sec.group === 1) g1El.appendChild(item);
    else g2El.appendChild(item);
  });
}

// SEC-07/08 are registers the agent fills while analysing (not steps to work through):
// their stamp reflects what they hold instead of a workflow status.
const REGISTER_IDS = new Set(['open_questions', 'assumptions']);

function getRegisterStamp(sectionId) {
  if (sectionId === 'open_questions') {
    if (!openQuestions.length) return '<span class="stamp stamp-pending">Chưa có</span>';
    const open = openQuestions.filter((oq) =>
      (oq.status || 'open') !== 'resolved' || ['pending', 'failed'].includes(oq.sync_status),
    );
    const syncing = open.filter((oq) => ['pending', 'failed'].includes(oq.sync_status)).length;
    if (syncing) {
      const label = open.some((oq) => oq.sync_status === 'failed') ? 'Cần đồng bộ lại' : 'Chờ đồng bộ';
      return `<span class="stamp stamp-warning" title="Câu trả lời đã ghi nhận, artifact liên quan chưa đồng bộ xong">${label} ${syncing}</span>`;
    }
    if (!open.length) return '<span class="stamp stamp-approved">Đã giải quyết</span>';
    const critical = open.filter((oq) => oq.severity === 'critical').length;
    const title = critical ? ` title="${critical} câu critical chặn bước Validate"` : '';
    return `<span class="stamp stamp-warning"${title}>Còn ${open.length} mở${critical ? ` · ${critical} critical` : ''}</span>`;
  }
  if (!assumptions.length) return '<span class="stamp stamp-pending">Chưa có</span>';
  return `<span class="stamp stamp-draft">${assumptions.length} giả định</span>`;
}

function getStatusStamp(status) {
  const map = {
    locked: '<span class="stamp stamp-pending">Khoá</span>',
    active: '<span class="stamp stamp-auto">Đang làm</span>',
    in_progress: '<span class="stamp stamp-draft">Đang xử lý</span>',
    completed: '<span class="stamp stamp-approved">Hoàn thành</span>',
    needs_review: '<span class="stamp stamp-warning">Cần rà soát lại</span>',
  };
  return map[status] || map.active;
}

function renderChatHeader() {
  const sec = SECTIONS[activeSectionIndex];
  const state = sectionStates[sec.id];

  const numEl = document.getElementById('activeSecNum');
  if (numEl) numEl.textContent = sec.num;

  const titleEl = document.getElementById('activeSecTitle');
  if (titleEl) titleEl.textContent = `${sec.title} (${sec.sub})`;

  const stampEl = document.getElementById('activeSecStamp');
  if (stampEl) {
    stampEl.innerHTML = REGISTER_IDS.has(sec.id) ? getRegisterStamp(sec.id) : getStatusStamp(state.status);
  }
}

function renderChecklist() {
  const sec = SECTIONS[activeSectionIndex];
  const state = sectionStates[sec.id];
  const flagValues = state.flagValues || {};

  checklistGrid.innerHTML = '';

  const visibleFlags = visibleSectionFlags(sec, flagValues);
  visibleFlags.forEach((flag) => {
    const value = flagStatusOf(flagValues[flag.id]);
    const tone = flagVisualTone(flag, value);
    const isRequired = flag.severity === 'blocker';
    const role = isRequired ? 'bắt buộc' : 'tuỳ chọn';

    const el = document.createElement('div');
    el.className = `check-item ${FLAG_TONE_CLASS[tone]}`;
    el.dataset.flagId = flag.id;
    el.dataset.tone = tone;
    el.dataset.status = value;
    el.title = `${flag.id} · ${role} · ${value}`;
    el.innerHTML = `
      <div class="check-icon">${FLAG_TONE_ICON[tone]}</div>
      <span>${flag.label}<span class="check-sev">${role}</span></span>
    `;
    checklistGrid.appendChild(el);
  });

  document.getElementById('checkProgressRatio').textContent =
    visibleFlags.length > 0 ? formatFlagProgressCompact(sec, flagValues) : 'N/A';
}

const CHOICE_DISMISSED_KEY = 'ba.dismissedChoices.v3';
const CHOICE_LAST_QUESTION_KEY = 'ba.lastChoiceQuestion.v4';
const CHOICE_MAX_STORED_ENTRIES = 100;

function readJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore storage quota errors */
  }
}

const dismissedChoiceKeys = new Set(readJsonStorage(CHOICE_DISMISSED_KEY, []));
const sessionDismissedChoiceKeys = new Set();
const lastAnsweredQuestionBySec = readJsonStorage(CHOICE_LAST_QUESTION_KEY, {});
let activeChoiceState = { key: '', answers: {}, pendingConfirmText: '', minimized: false };

function choiceSessionKey(secId) {
  return `${sessionId || ''}:${secId || ''}`;
}

function getLastAnsweredChoice(secId) {
  return lastAnsweredQuestionBySec[choiceSessionKey(secId)] || '';
}

function setLastAnsweredChoice(secId, signature) {
  if (!secId || !signature) return;
  const key = choiceSessionKey(secId);
  delete lastAnsweredQuestionBySec[key];
  lastAnsweredQuestionBySec[key] = signature;
  const keys = Object.keys(lastAnsweredQuestionBySec);
  while (keys.length > CHOICE_MAX_STORED_ENTRIES) {
    delete lastAnsweredQuestionBySec[keys.shift()];
  }
  writeJsonStorage(CHOICE_LAST_QUESTION_KEY, lastAnsweredQuestionBySec);
}

function clearLastAnsweredChoice(secId) {
  const key = choiceSessionKey(secId);
  if (lastAnsweredQuestionBySec[key]) {
    delete lastAnsweredQuestionBySec[key];
    writeJsonStorage(CHOICE_LAST_QUESTION_KEY, lastAnsweredQuestionBySec);
  }
}

function markChoiceHandled(msgKey, secId, signature, { sessionOnly = false } = {}) {
  if (sessionOnly) {
    sessionDismissedChoiceKeys.add(msgKey);
    return;
  }
  dismissedChoiceKeys.add(msgKey);
  writeJsonStorage(CHOICE_DISMISSED_KEY, Array.from(dismissedChoiceKeys).slice(-CHOICE_MAX_STORED_ENTRIES));
  setLastAnsweredChoice(secId, signature);
}

function renderSectionActionBar() {
  const bar = document.getElementById('sectionActionBar');
  if (!bar) return;
  const sec = SECTIONS[activeSectionIndex];
  if (!sec || isSending || remotePending || streamingMsg || isChatFrozen()) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }

  const actions = [];
  const secStatus = sectionStates[sec.id]?.status;
  const tier1Idx = TIER1_IDS.indexOf(sec.id);

  if (tier1Idx >= 0 && tier1Idx < TIER1_IDS.length - 1 && secStatus === 'completed') {
    const nextId = TIER1_IDS[tier1Idx + 1];
    const nextIdx = SECTIONS.findIndex((s) => s.id === nextId);
    const nextSec = nextIdx >= 0 ? SECTIONS[nextIdx] : null;
    if (nextSec && sectionStates[nextId]?.status !== 'locked') {
      actions.push({
        label: `Sang ${nextSec.num} (${nextSec.title}) →`,
        tone: 'primary',
        onClick: () => void selectSection(nextIdx),
      });
    }
  }

  const allTier1Done = TIER1_IDS.every((id) => sectionStates[id]?.status === 'completed');
  if (allTier1Done && featureStatus !== 'VALIDATED' && !isChatFrozen()) {
    actions.push({
      label: 'Chạy Validate ngay',
      tone: 'primary',
      onClick: () => document.getElementById('btnValidate')?.click(),
    });
  }

  if (lastValidation && lastValidation.status === 'failed') {
    actions.push({
      label: 'Xem lỗi Validate cần sửa',
      tone: 'warn',
      onClick: () => openValidationFixModal(),
    });
  }

  if (!actions.length) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }

  bar.hidden = false;
  bar.innerHTML = '';
  actions.forEach((act) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `section-action-chip is-${act.tone}`;
    btn.textContent = act.label;
    btn.addEventListener('click', act.onClick);
    bar.appendChild(btn);
  });
}

function getChoiceAnswerState(qIdx) {
  if (!activeChoiceState.answers[qIdx]) {
    activeChoiceState.answers[qIdx] = { selected: new Set(), useCustom: false, customText: '' };
  }
  return activeChoiceState.answers[qIdx];
}

function isQuestionAnswered(ans) {
  return Boolean(ans && (ans.selected.size > 0 || (ans.useCustom && ans.customText.trim().length > 0)));
}

const pendingCrossSectionChoiceBySec = {};
const pendingReturnToSecBySec = {};
const crossReturnCountByPair = {};

function renderAgentChoiceCard() {
  const card = document.getElementById('agentChoiceCard');
  if (!card) return;
  const sec = SECTIONS[activeSectionIndex];
  const messages = (sec && chatHistories[sec.id]) || [];
  const lastMsg = messages[messages.length - 1];

  const isTier1Completed = TIER1_IDS.includes(sec.id) && sectionStates[sec.id]?.status === 'completed';

  if (isSending || remotePending || streamingMsg || isChatFrozen()) {
    card.hidden = true;
    card.innerHTML = '';
    return;
  }

  const crossDraft = pendingCrossSectionChoiceBySec[sec.id];
  if (crossDraft) {
    const originSec = crossDraft.fromSecId ? SECTIONS.find((s) => s.id === crossDraft.fromSecId) : null;
    card.hidden = false;
    card.classList.remove('is-multi', 'is-minimized');
    card.classList.add('is-single');
    card.innerHTML = `
      <div class="agent-choice-head">
        <div class="agent-choice-title-wrap">
          <strong>Thực hiện cập nhật được chuyển sang ${escapeHtml(sec.num)} (${escapeHtml(sec.title)})</strong>
          <small class="agent-choice-confirm-summary">${escapeHtml(crossDraft.summary || crossDraft.text)}</small>
        </div>
        <div class="agent-choice-head-actions">
          <button type="button" class="agent-choice-close" aria-label="Ẩn khung lựa chọn" title="Ẩn khung lựa chọn">✕</button>
        </div>
      </div>
      <div class="agent-choice-list" role="radiogroup">
        <button type="button" class="agent-choice-opt" data-cross-action="apply">
          <span class="agent-choice-num">1</span>
          <span class="agent-choice-label">Áp dụng tại ${escapeHtml(sec.num)}${originSec ? ` &amp; tự đồng bộ lại ${escapeHtml(originSec.num)}` : ''}</span>
          <span class="agent-choice-badge">Đề xuất</span>
        </button>
        <button type="button" class="agent-choice-opt" data-cross-action="edit">
          <span class="agent-choice-num">2</span>
          <span class="agent-choice-label">Đưa vào ô nhập để tôi chỉnh sửa thêm</span>
        </button>
      </div>
    `;
    const clearCross = () => {
      delete pendingCrossSectionChoiceBySec[sec.id];
      delete pendingReturnToSecBySec[sec.id];
      card.hidden = true;
      card.innerHTML = '';
    };
    card.querySelector('.agent-choice-close')?.addEventListener('click', clearCross);
    card.querySelector('[data-cross-action="apply"]')?.addEventListener('click', () => {
      const text = crossDraft.text;
      const returnSecId = crossDraft.fromSecId || '';
      clearCross();
      if (returnSecId) pendingReturnToSecBySec[sec.id] = returnSecId;
      chatInput.value = text;
      void handleSendWithAction(null, { fromChoiceCard: true, returnToSecId: returnSecId });
    });
    card.querySelector('[data-cross-action="edit"]')?.addEventListener('click', () => {
      const text = crossDraft.text;
      const returnSecId = crossDraft.fromSecId || '';
      clearCross();
      if (returnSecId) pendingReturnToSecBySec[sec.id] = returnSecId;
      chatInput.value = text;
      chatInput.focus();
    });
    return;
  }

  const starterKey = `${sessionId || ''}:${sec.id}`;
  const showStarterChoices =
    TIER1_IDS.includes(sec.id) &&
    !isTier1Completed &&
    sectionStates[sec.id]?.status !== 'locked' &&
    messages.length === 1 &&
    Boolean(messages[0]?.isLocalIntro);

  if (showStarterChoices) {
    if (dismissedStarterSections.has(starterKey)) {
      card.hidden = true;
      card.innerHTML = '';
      return;
    }
    card.hidden = false;
    card.classList.remove('is-multi', 'is-minimized');
    card.classList.add('is-single');
    card.innerHTML = `
      <div class="agent-choice-head">
        <div class="agent-choice-title-wrap">
          <strong>Bạn muốn bắt đầu ${escapeHtml(sec.num)} (${escapeHtml(sec.title)}) theo cách nào?</strong>
          <small class="agent-choice-confirm-summary">Chọn cách khởi đầu phù hợp — bạn luôn có thể nhắn trực tiếp ở khung bên dưới</small>
        </div>
        <div class="agent-choice-head-actions">
          <button type="button" class="agent-choice-close" aria-label="Ẩn khung lựa chọn" title="Ẩn khung lựa chọn">✕</button>
        </div>
      </div>
      <div class="agent-choice-list" role="radiogroup">
        <button type="button" class="agent-choice-opt" data-starter-action="proposal">
          <span class="agent-choice-num">1</span>
          <span class="agent-choice-label">Để AI đề xuất bản nháp trọn bộ từ thông tin hiện có để tôi duyệt</span>
          <span class="agent-choice-badge">Đề xuất</span>
        </button>
        <button type="button" class="agent-choice-opt" data-starter-action="guided">
          <span class="agent-choice-num">2</span>
          <span class="agent-choice-label">Hỏi tôi từng ý ngắn gọn để cùng xây dựng từng bước</span>
        </button>
        <button type="button" class="agent-choice-opt" data-starter-action="manual">
          <span class="agent-choice-num">3</span>
          <span class="agent-choice-label">Tôi sẽ tự nhập / dán nội dung của mình</span>
        </button>
      </div>
    `;
    const dismissStarter = () => {
      dismissedStarterSections.add(starterKey);
      card.hidden = true;
      card.innerHTML = '';
    };
    card.querySelector('.agent-choice-close')?.addEventListener('click', dismissStarter);
    card.querySelector('[data-starter-action="proposal"]')?.addEventListener('click', () => {
      dismissStarter();
      void handleSendWithAction(null, { internalStart: true, internalStartMode: 'proposal' });
    });
    card.querySelector('[data-starter-action="guided"]')?.addEventListener('click', () => {
      dismissStarter();
      void handleSendWithAction(null, { internalStart: true, internalStartMode: 'guided' });
    });
    card.querySelector('[data-starter-action="manual"]')?.addEventListener('click', () => {
      dismissStarter();
      chatInput.focus();
    });
    return;
  }

  if (!lastMsg || lastMsg.sender !== 'agent' || lastMsg.isLocalIntro || sec.id === 'open_questions') {
    card.hidden = true;
    card.innerHTML = '';
    return;
  }

  const msgKey = `${sessionId || ''}:${sec.id}:${messages.length}:${String(lastMsg.text || '').slice(0, 64)}`;
  const hasBlockingReview = /Required checks remain/i.test(lastMsg.text);
  const isDismissed = hasBlockingReview ? sessionDismissedChoiceKeys.has(msgKey) : dismissedChoiceKeys.has(msgKey);
  if (isDismissed) {
    card.hidden = true;
    card.innerHTML = '';
    return;
  }

  let batch = extractAgentChoices(lastMsg.text, {
    activeSection: sec.id,
    sectionCompleted: sectionStates[sec.id]?.status === 'completed',
    hasFailedValidation: lastValidation?.status === 'failed',
  });
  const hasConfirmUpdateBatch = Boolean(
    batch?.questions?.some((q) => q?.kind === 'confirm_update')
  );
  const isCompletedOqOnly = Boolean(
    isTier1Completed &&
    !hasBlockingReview &&
    !hasConfirmUpdateBatch &&
    /(?:\bOQ-\d+\b|Open\s+Questions\s*\(OQ\)|câu\s+hỏi\s+tồn\s+đọng|câu\s+hỏi\s+mở)/i.test(lastMsg.text)
  );
  if (isCompletedOqOnly) {
    card.hidden = true;
    card.innerHTML = '';
    return;
  }
  const hasUnresolvedSecFail = !isTier1Completed && (sec.flags || []).some((f) => {
    const st = flagStatusOf(sectionStates[sec.id]?.flagValues?.[f.id]);
    return st === 'FAIL' || st === 'NOT_YET_REASONABLE';
  });
  const lastAnsweredSig = getLastAnsweredChoice(sec.id);
  if (
    !batch ||
    isProceduralChoicePrompt(batch, lastMsg.text) ||
    (
      hasUnresolvedSecFail &&
      !String(batch?.signature || '').startsWith('fix:') &&
      lastAnsweredSig === batch.signature
    )
  ) {
    batch = extractFeedbackFixChoices(
      lastMsg.text,
      isTier1Completed ? [] : sec.flags,
      isTier1Completed ? {} : sectionStates[sec.id]?.flagValues,
      sec.id,
      sectionStates[sec.id]?.status || '',
    );
  }
  const isFixFallback = String(batch?.signature || '').startsWith('fix:');
  const prevUserMsg = messages.length >= 2 ? messages[messages.length - 2] : null;
  const justSubmittedSameFix = Boolean(
    isFixFallback &&
    prevUserMsg?.sender === 'user' &&
    lastAnsweredSig === batch?.signature
  );
  if (
    !batch ||
    isProceduralChoicePrompt(batch, lastMsg.text) ||
    justSubmittedSameFix ||
    ((!isFixFallback || !hasUnresolvedSecFail) && lastAnsweredSig === batch.signature)
  ) {
    card.hidden = true;
    card.innerHTML = '';
    return;
  }

  if (activeChoiceState.key !== msgKey) {
    activeChoiceState = { key: msgKey, answers: {}, pendingConfirmText: '', minimized: false };
  }
  const isMinimized = Boolean(activeChoiceState.minimized);
  const renderHeadActions = () => `
    <div class="agent-choice-head-actions">
      <button type="button" class="agent-choice-minimize" aria-label="${isMinimized ? 'Mở rộng khung câu hỏi' : 'Thu nhỏ khung câu hỏi'}" title="${isMinimized ? 'Mở rộng khung câu hỏi' : 'Thu nhỏ khung câu hỏi'}" aria-expanded="${!isMinimized}">${isMinimized ? '+' : '−'}</button>
      <button type="button" class="agent-choice-close" aria-label="Ẩn khung lựa chọn" title="Ẩn khung lựa chọn">✕</button>
    </div>
  `;
  const bindHeadActions = () => {
    card.querySelector('.agent-choice-minimize')?.addEventListener('click', (e) => {
      e.stopPropagation();
      activeChoiceState.minimized = !activeChoiceState.minimized;
      renderAgentChoiceCard();
    });
    if (isMinimized) {
      card.querySelector('.agent-choice-title-wrap')?.addEventListener('click', () => {
        activeChoiceState.minimized = false;
        renderAgentChoiceCard();
      });
    }
    card.querySelector('.agent-choice-close')?.addEventListener('click', dismissCard);
  };

  const dismissCard = () => {
    markChoiceHandled(msgKey, sec.id, batch.signature, { sessionOnly: hasBlockingReview });
    activeChoiceState.pendingConfirmText = '';
    activeChoiceState.minimized = false;
    card.hidden = true;
    card.classList.remove('is-minimized');
    card.innerHTML = '';
  };

  if (activeChoiceState.pendingConfirmText) {
    card.hidden = false;
    card.classList.remove('is-multi');
    card.classList.add('is-single');
    card.classList.toggle('is-minimized', isMinimized);
    card.innerHTML = `
      <div class="agent-choice-head">
        <div class="agent-choice-title-wrap">
          <strong>Bạn muốn ai thực hiện cập nhật này?</strong>
          <small class="agent-choice-confirm-summary">${isMinimized ? 'Đã thu nhỏ — bấm + để mở lại' : escapeHtml(activeChoiceState.pendingConfirmText)}</small>
        </div>
        ${renderHeadActions()}
      </div>
      <div class="agent-choice-list" role="radiogroup">
        <button type="button" class="agent-choice-opt" data-confirm-actor="agent">
          <span class="agent-choice-num">1</span>
          <span class="agent-choice-label">Để Agent tự làm</span>
          <span class="agent-choice-badge">Đề xuất</span>
        </button>
        <button type="button" class="agent-choice-opt" data-confirm-actor="self">
          <span class="agent-choice-num">2</span>
          <span class="agent-choice-label">Để tôi tự làm</span>
        </button>
      </div>
      <div class="agent-choice-foot">
        <button type="button" class="agent-choice-back">← Quay lại</button>
      </div>
    `;
    bindHeadActions();
    card.querySelector('.agent-choice-back')?.addEventListener('click', () => {
      activeChoiceState.pendingConfirmText = '';
      renderAgentChoiceCard();
    });
    card.querySelector('[data-confirm-actor="agent"]')?.addEventListener('click', () => {
      const text = activeChoiceState.pendingConfirmText;
      dismissCard();
      chatInput.value = text;
      void handleSendWithAction(null, { fromChoiceCard: true });
    });
    card.querySelector('[data-confirm-actor="self"]')?.addEventListener('click', dismissCard);
    return;
  }

  const questions = batch.questions;
  const isBatch = questions.length > 1;
  const batchTargetSecIds = new Set();
  if (isBatch) {
    questions.forEach((q) => {
      (q.options || []).forEach((opt) => {
        const t = resolveOptionTargetSection(opt, sec.id);
        if (t) batchTargetSecIds.add(t);
      });
    });
  }
  const allowTargetBadge = !isBatch || batchTargetSecIds.size === 1;
  const isOptionalBatch = Boolean(
    isTier1Completed && !hasBlockingReview && lastValidation?.status !== 'failed',
  );
  const optionalBadge = '<span class="agent-choice-badge agent-choice-badge--optional">Optional</span>';
  const stripOptionalPrefix = (text) =>
    String(text || '').replace(/^\s*(?:\(|\[)\s*optional\s*(?:\)|\])\s*/i, '').trim();
  const answeredCount = questions.filter((_, idx) => isQuestionAnswered(activeChoiceState.answers[idx])).length;
  const canSubmit = answeredCount > 0;
  const singlePrompt = questions[0];
  const singleAns = getChoiceAnswerState(0);
  const allSelected =
    !isBatch &&
    singlePrompt.multi &&
    singlePrompt.options.every((opt) => singleAns.selected.has(opt.value));

  card.hidden = false;
  card.classList.toggle('is-multi', isBatch || Boolean(singlePrompt.multi));
  card.classList.toggle('is-single', !isBatch && !singlePrompt.multi);
  card.classList.toggle('is-minimized', isMinimized);

  const renderQuestionBlock = (q, qIdx) => {
    const ans = getChoiceAnswerState(qIdx);
    const qLabel = escapeHtml(isOptionalBatch ? stripOptionalPrefix(q.question) : q.question);
    return `
      <div class="${isBatch ? 'agent-choice-qblock' : ''}" data-q-idx="${qIdx}">
        ${isBatch ? `<div class="agent-choice-qtitle"><span>${qIdx + 1}. ${isOptionalBatch ? `${optionalBadge} ` : ''}${qLabel}</span><small>${q.multi ? 'Chọn nhiều' : 'Chọn 1'}</small></div>` : ''}
        <div class="agent-choice-list" role="${q.multi ? 'group' : 'radiogroup'}">
          ${q.options
            .map((opt, oIdx) => {
              const isSel = ans.selected.has(opt.value);
              const targetSecId = allowTargetBadge ? resolveOptionTargetSection(opt, sec.id) : '';
              const targetSec = targetSecId ? SECTIONS.find((s) => s.id === targetSecId) : null;
              return `
                <button type="button" class="agent-choice-opt${isSel ? ' is-selected' : ''}" data-q-idx="${qIdx}" data-opt-idx="${oIdx}" aria-pressed="${isSel}">
                  <span class="agent-choice-num">${oIdx + 1}</span>
                  <span class="agent-choice-label">${escapeHtml(opt.label)}</span>
                  ${targetSec ? `<span class="agent-choice-badge">→ ${escapeHtml(targetSec.num)}</span>` : ''}
                  ${opt.recommended ? '<span class="agent-choice-badge">Đề xuất</span>' : ''}
                  <span class="agent-choice-check" aria-hidden="true">${isSel ? '✓' : ''}</span>
                </button>
              `;
            })
            .join('')}
          <div class="agent-choice-other${ans.useCustom ? ' is-selected' : ''}" data-q-idx="${qIdx}">
            <button type="button" class="agent-choice-other-toggle" data-q-idx="${qIdx}">
              <span class="agent-choice-num">${q.options.length + 1}</span>
              <span>Khác</span>
            </button>
            <input type="text" class="agent-choice-other-input" data-q-idx="${qIdx}" value="${escapeHtml(ans.customText)}" placeholder="Nhập lựa chọn hoặc yêu cầu khác của bạn…" />
          </div>
        </div>
      </div>
    `;
  };

  const singleLabel = escapeHtml(isOptionalBatch ? stripOptionalPrefix(singlePrompt.question) : singlePrompt.question);
  const headTitle = isBatch
    ? (isOptionalBatch ? `Có ${questions.length} câu hỏi bổ sung ${optionalBadge}` : `Có ${questions.length} quyết định nghiệp vụ cần chốt`)
    : (isOptionalBatch ? `${optionalBadge} ${singleLabel}` : singleLabel);
  const headSubtitle = isMinimized
    ? `Đã thu nhỏ (${isBatch ? `${questions.length} câu hỏi` : `${singlePrompt.options.length} lựa chọn`}) — bấm + để mở lại`
    : (isOptionalBatch
        ? 'Section đã hoàn thành — bạn có thể bấm Bỏ qua hoặc chọn phương án muốn bổ sung'
        : (isBatch ? 'Chọn phương án cho từng câu rồi gửi 1 lần' : (singlePrompt.multi ? 'Có thể chọn nhiều phương án' : 'Chọn 1 phương án')));

  card.innerHTML = `
    <div class="agent-choice-head">
      <div class="agent-choice-title-wrap">
        <strong>${headTitle}</strong>
        <small>${headSubtitle}</small>
      </div>
      ${renderHeadActions()}
    </div>
    <div class="${isBatch ? 'agent-choice-batch' : ''}">
      ${questions.map((q, idx) => renderQuestionBlock(q, idx)).join('')}
    </div>
    <div class="agent-choice-foot">
      ${!isBatch && singlePrompt.multi ? `<button type="button" class="agent-choice-select-all">${allSelected ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}</button>` : ''}
      <button type="button" class="agent-choice-skip">Bỏ qua</button>
      <button type="button" class="agent-choice-submit"${canSubmit ? '' : ' disabled'}>${isBatch ? `Gửi ${answeredCount}/${questions.length} lựa chọn →` : 'Gửi lựa chọn →'}</button>
    </div>
  `;

  const syncSubmitState = () => {
    const submitBtn = card.querySelector('.agent-choice-submit');
    if (!submitBtn) return;
    const count = questions.filter((_, idx) => isQuestionAnswered(activeChoiceState.answers[idx])).length;
    submitBtn.disabled = count === 0;
    if (isBatch) submitBtn.textContent = `Gửi ${count}/${questions.length} lựa chọn →`;
  };

  const submitChoice = async () => {
    const msg = isBatch
      ? formatBatchSubmission(questions, activeChoiceState.answers)
      : formatChoiceSubmission(
          Array.from(getChoiceAnswerState(0).selected),
          getChoiceAnswerState(0).useCustom ? getChoiceAnswerState(0).customText : '',
        );
    if (!msg) return;
    if (!isBatch && isLocalDismissChoice(msg)) {
      dismissCard();
      return;
    }
    if (!isBatch) {
      const selectedOpt = singlePrompt.options.find((opt) => getChoiceAnswerState(0).selected.has(opt.value));
      if (isNextSectionNavigationChoice(`${selectedOpt?.label || ''} ${msg}`)) {
        const nextIdx = activeSectionIndex + 1;
        const nextSec = nextIdx < SECTIONS.length ? SECTIONS[nextIdx] : null;
        if (nextSec && sectionStates[nextSec.id]?.status !== 'locked') {
          dismissCard();
          await selectSection(nextIdx);
          return;
        }
      }
    }

    let resolvedTargetSecId = '';
    if (!isBatch) {
      const selectedOpt = singlePrompt.options.find((opt) => getChoiceAnswerState(0).selected.has(opt.value));
      resolvedTargetSecId = selectedOpt ? resolveOptionTargetSection(selectedOpt, sec.id) : '';
    } else {
      const chosenTargets = new Set();
      let allAnsweredMatchTarget = true;
      questions.forEach((q, qIdx) => {
        const ans = getChoiceAnswerState(qIdx);
        if (!isQuestionAnswered(ans)) return;
        if (ans.useCustom && ans.customText.trim()) {
          allAnsweredMatchTarget = false;
          return;
        }
        const selectedOpts = (q.options || []).filter((opt) => ans.selected.has(opt.value));
        if (!selectedOpts.length) {
          allAnsweredMatchTarget = false;
          return;
        }
        selectedOpts.forEach((opt) => {
          const t = resolveOptionTargetSection(opt, sec.id);
          if (!t) allAnsweredMatchTarget = false;
          else chosenTargets.add(t);
        });
      });
      if (allAnsweredMatchTarget && chosenTargets.size === 1) {
        resolvedTargetSecId = Array.from(chosenTargets)[0];
      }
    }

    const targetIdx = resolvedTargetSecId ? SECTIONS.findIndex((s) => s.id === resolvedTargetSecId) : -1;
    if (targetIdx >= 0 && targetIdx !== activeSectionIndex) {
      const sourceContext = stripAgentChoicesTag(lastMsg?.text || '').trim().slice(0, 6000);
      const fullCrossMsg = sourceContext
        ? `${msg}\n\n[Ngữ cảnh cần đồng bộ từ ${sec.num} (${sec.title})]:\n${sourceContext}`
        : msg;
      dismissCard();
      pendingCrossSectionChoiceBySec[resolvedTargetSecId] = { summary: msg, text: fullCrossMsg, fromSecId: sec.id };
      clearLastAnsweredChoice(resolvedTargetSecId);
      await selectSection(targetIdx);
      renderAgentChoiceCard();
      return;
    }

    if (batch.isFallbackFix && isUpdateChoice(msg)) {
      activeChoiceState.pendingConfirmText = msg;
      renderAgentChoiceCard();
      return;
    }
    dismissCard();
    chatInput.value = msg;
    void handleSendWithAction(null, { fromChoiceCard: true });
  };

  bindHeadActions();
  card.querySelector('.agent-choice-skip')?.addEventListener('click', dismissCard);
  card.querySelector('.agent-choice-submit')?.addEventListener('click', submitChoice);
  card.querySelector('.agent-choice-select-all')?.addEventListener('click', () => {
    const ans = getChoiceAnswerState(0);
    if (allSelected) ans.selected.clear();
    else ans.selected = new Set(singlePrompt.options.map((opt) => opt.value));
    renderAgentChoiceCard();
  });

  card.querySelectorAll('.agent-choice-opt').forEach((btn) => {
    btn.addEventListener('click', () => {
      const qIdx = Number(btn.dataset.qIdx);
      const oIdx = Number(btn.dataset.optIdx);
      const q = questions[qIdx];
      const opt = q?.options?.[oIdx];
      if (!opt) return;
      const ans = getChoiceAnswerState(qIdx);
      if (q.multi) {
        if (ans.selected.has(opt.value)) ans.selected.delete(opt.value);
        else ans.selected.add(opt.value);
      } else {
        ans.selected = new Set([opt.value]);
        ans.useCustom = false;
      }
      renderAgentChoiceCard();
    });
  });

  card.querySelectorAll('.agent-choice-other-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const qIdx = Number(btn.dataset.qIdx);
      const q = questions[qIdx];
      const ans = getChoiceAnswerState(qIdx);
      if (q?.multi) {
        ans.useCustom = !ans.useCustom;
      } else {
        ans.selected.clear();
        ans.useCustom = true;
      }
      renderAgentChoiceCard();
      card.querySelector(`.agent-choice-other-input[data-q-idx="${qIdx}"]`)?.focus();
    });
  });

  card.querySelectorAll('.agent-choice-other-input').forEach((input) => {
    const qIdx = Number(input.dataset.qIdx);
    const q = questions[qIdx];
    const otherWrap = card.querySelector(`.agent-choice-other[data-q-idx="${qIdx}"]`);
    input.addEventListener('focus', () => {
      const ans = getChoiceAnswerState(qIdx);
      if (!q?.multi && ans.selected.size > 0) {
        ans.selected.clear();
        card.querySelectorAll(`.agent-choice-opt[data-q-idx="${qIdx}"]`).forEach((el) => el.classList.remove('is-selected'));
        card.querySelectorAll(`.agent-choice-opt[data-q-idx="${qIdx}"] .agent-choice-check`).forEach((el) => { el.textContent = ''; });
      }
      ans.useCustom = true;
      otherWrap?.classList.add('is-selected');
      syncSubmitState();
    });
    input.addEventListener('input', (e) => {
      const ans = getChoiceAnswerState(qIdx);
      ans.useCustom = true;
      ans.customText = e.target.value;
      otherWrap?.classList.add('is-selected');
      syncSubmitState();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitChoice();
      }
    });
  });
}

function closeValidationFixModal() {
  const overlay = document.getElementById('validationFixModal');
  if (!overlay) return;
  overlay.hidden = true;
  overlay.innerHTML = '';
}

function runAgentFixForSection(idx, errors, directive = '') {
  closeValidationFixModal();
  const targetSec = SECTIONS[idx];
  if (!targetSec) return;
  selectSection(idx);
  const promptText = buildAgentFixPrompt(targetSec, errors, directive);
  if (!promptText) return;
  setTimeout(() => {
    chatInput.value = promptText;
    void handleSendWithAction();
  }, 80);
}

function openValidationFixModal() {
  const overlay = document.getElementById('validationFixModal');
  if (!overlay) return;
  const grouped = groupValidationFindings(lastValidation, SECTIONS);
  if (!grouped.isFailed || !grouped.failedCount) {
    closeValidationFixModal();
    return;
  }

  const crossCardsHtml = grouped.crossSectionErrors.length ? `
    <section class="val-fix-section-card" data-val-sec="cross-section">
      <div class="val-fix-section-head">
        <div class="val-fix-section-title">
          <span class="val-fix-sec-code">LIÊN KẾT</span>
          <span>Lỗi liên-section — Chọn 1 hướng xử lý</span>
          <span class="section-val-err">${grouped.crossSectionErrors.length} lỗi</span>
        </div>
      </div>
      ${grouped.crossSectionErrors.map(({ error: err, options }, errIdx) => `
        <div class="val-fix-item">
          <strong>${escapeHtml(err.check_id || '')} ${escapeHtml(err.name || 'Lỗi Validation')}</strong>
          <span>${escapeHtml(err.detail || '')}</span>
          <div class="val-fix-actions" style="margin-top: 8px; flex-wrap: wrap;">
            ${options.map((opt, optIdx) => `
              <button type="button" class="val-banner-btn${opt.primary ? ' is-primary' : ''}" data-cross-err-idx="${errIdx}" data-cross-opt-idx="${optIdx}">${escapeHtml(opt.label)}</button>
            `).join('')}
          </div>
        </div>
      `).join('')}
    </section>
  ` : '';

  const cardsHtml = grouped.errorSections.map(({ sec, index, errors }) => {
    const itemsHtml = errors.map((err) => `
      <div class="val-fix-item">
        <strong>${escapeHtml(err.check_id || '')} ${escapeHtml(err.name || 'Lỗi Validation')}</strong>
        <span>${escapeHtml(err.detail || '')}</span>
        ${err.suggestion ? `<small>Gợi ý: ${escapeHtml(err.suggestion)}</small>` : ''}
      </div>
    `).join('');
    return `
      <section class="val-fix-section-card" data-val-sec="${sec.id}">
        <div class="val-fix-section-head">
          <div class="val-fix-section-title">
            <span class="val-fix-sec-code">${escapeHtml(sec.num)}</span>
            <span>${escapeHtml(sec.title)}</span>
            <span class="section-val-err">${errors.length} lỗi</span>
          </div>
          <div class="val-fix-actions">
            <button type="button" class="val-banner-btn" data-fix-manual="${index}">Tự sửa tay</button>
            <button type="button" class="val-banner-btn is-primary" data-fix-agent="${index}">Sửa cùng Agent →</button>
          </div>
        </div>
        ${itemsHtml}
      </section>
    `;
  }).join('');

  const allWarnings = (lastValidation && Array.isArray(lastValidation.warnings)) ? lastValidation.warnings : [];
  const warnHtml = allWarnings.length ? `
    <details class="val-fix-warnings">
      <summary>Cảnh báo không chặn Export (${allWarnings.length})</summary>
      <div class="val-fix-warn-list">
        ${allWarnings.map((w) => `<div class="val-fix-warn-item"><strong>${escapeHtml(w.check_id || '')}</strong> ${escapeHtml(w.detail || w.name || '')}</div>`).join('')}
      </div>
    </details>
  ` : '';

  overlay.hidden = false;
  overlay.innerHTML = `
    <div class="val-fix-modal">
      <div class="val-fix-head">
        <div>
          <h3>Validation chưa đạt — ${grouped.failedCount} lỗi bắt buộc cần sửa</h3>
          <p>Nên sửa lần lượt theo thứ tự phụ thuộc (Business Rules → Workflow → User Stories), sau đó chạy lại Validate.</p>
        </div>
        <button type="button" class="val-fix-close" aria-label="Đóng">✕</button>
      </div>
      <div class="val-fix-body">
        ${crossCardsHtml}
        ${cardsHtml}
        ${warnHtml}
      </div>
      <div class="val-fix-foot">
        <button type="button" class="val-banner-btn val-fix-dismiss">Đóng</button>
        <button type="button" class="val-banner-btn is-primary val-fix-revalidate">Chạy lại Validate</button>
      </div>
    </div>
  `;

  overlay.onclick = (e) => {
    if (e.target === overlay) closeValidationFixModal();
  };
  overlay.querySelector('.val-fix-close')?.addEventListener('click', closeValidationFixModal);
  overlay.querySelector('.val-fix-dismiss')?.addEventListener('click', closeValidationFixModal);
  overlay.querySelector('.val-fix-revalidate')?.addEventListener('click', () => {
    closeValidationFixModal();
    void handleValidate();
  });

  overlay.querySelectorAll('[data-cross-err-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const errIdx = Number(btn.dataset.crossErrIdx);
      const optIdx = Number(btn.dataset.crossOptIdx);
      const entry = grouped.crossSectionErrors[errIdx];
      const opt = entry?.options?.[optIdx];
      if (!entry || !opt) return;
      runAgentFixForSection(opt.sectionIndex, [entry.error], opt.directive);
    });
  });
  overlay.querySelectorAll('[data-fix-manual]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.fixManual);
      closeValidationFixModal();
      selectSection(idx);
    });
  });
  overlay.querySelectorAll('[data-fix-agent]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.fixAgent);
      const sec = SECTIONS[idx];
      const bucket = sec ? grouped.bySection.get(sec.id) : null;
      runAgentFixForSection(idx, bucket ? bucket.errors : []);
    });
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const overlay = document.getElementById('validationFixModal');
    if (overlay && !overlay.hidden) closeValidationFixModal();
  }
});

function renderValidationFixBanner() {
  const banner = document.getElementById('validationFixBanner');
  if (!banner) return;
  const grouped = groupValidationFindings(lastValidation, SECTIONS);
  if (!grouped.isFailed || !grouped.failedCount || isChatFrozen()) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }

  const sec = SECTIONS[activeSectionIndex];
  const bucket = sec ? grouped.bySection.get(sec.id) : null;
  const localErrors = bucket ? bucket.errors : [];

  banner.hidden = false;
  if (localErrors.length > 0) {
    const first = localErrors[0];
    banner.innerHTML = `
      <div class="val-banner-info">
        <span class="val-banner-pill">${localErrors.length} lỗi VA ở ${escapeHtml(sec.num)}</span>
        <span class="val-banner-text" title="${escapeHtml(first.detail || '')}">${escapeHtml(first.detail || first.name || '')}</span>
      </div>
      <div class="val-banner-actions">
        <button type="button" class="val-banner-btn is-primary" data-banner-fix>Sửa cùng Agent</button>
        <button type="button" class="val-banner-btn" data-banner-all>Xem tất cả (${grouped.failedCount})</button>
        <button type="button" class="val-banner-btn" data-banner-reval>Validate lại</button>
      </div>
    `;
    banner.querySelector('[data-banner-fix]')?.addEventListener('click', () => {
      runAgentFixForSection(activeSectionIndex, localErrors);
    });
  } else {
    banner.innerHTML = `
      <div class="val-banner-info">
        <span class="val-banner-pill">Validation chưa đạt</span>
        <span class="val-banner-text">Còn ${grouped.failedCount} lỗi bắt buộc ở section khác cần xử lý.</span>
      </div>
      <div class="val-banner-actions">
        <button type="button" class="val-banner-btn is-primary" data-banner-all>Xem danh sách lỗi (${grouped.failedCount})</button>
        <button type="button" class="val-banner-btn" data-banner-reval>Validate lại</button>
      </div>
    `;
  }
  banner.querySelector('[data-banner-all]')?.addEventListener('click', openValidationFixModal);
  banner.querySelector('[data-banner-reval]')?.addEventListener('click', () => void handleValidate());
}

function renderChatMessages() {
  const sec = SECTIONS[activeSectionIndex];
  const messages = chatHistories[sec.id] || [];
  const prevScrollTop = chatStream ? chatStream.scrollTop : 0;

  chatStream.innerHTML = '';

  messages.forEach(msg => {
    const isAgent = msg.sender === 'agent';
    const isStreaming = msg === streamingMsg;
    const cleanText = isAgent ? stripAgentChoicesTag(msg.text) : msg.text;
    const row = document.createElement('div');
    row.className = `message-row ${msg.sender === 'user' ? 'user' : ''} ${isStreaming ? 'is-streaming' : ''} animate-fadeIn`;
    const body = isAgent
      ? `<div class="bubble-wrap">
          <div class="bubble bubble-md">${formatChatMarkdown(cleanText)}</div>
          ${(!isStreaming && (cleanText.trim() || msg.retryText)) ? `<div class="msg-actions-bar">${cleanText.trim() ? `<button type="button" class="msg-copy-btn" title="Sao chép phản hồi">Sao chép</button>` : ''}${msg.retryText ? `<button type="button" class="msg-copy-btn msg-retry-btn" title="Thử gửi lại tin nhắn này">Thử gửi lại</button>` : ''}</div>` : ''}
        </div>`
      : `<div class="bubble">${escapeHtml(msg.text)}</div>`;
    row.innerHTML = `
      <div class="avatar ${msg.sender === 'user' ? 'user-avatar' : 'agent'}">
        ${msg.sender === 'user' ? 'Bạn' : 'BA'}
      </div>
      ${body}
    `;
    const copyBtn = row.querySelector('.msg-copy-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(cleanText.trim());
          copyBtn.textContent = 'Đã chép ✓';
          copyBtn.classList.add('is-copied');
          setTimeout(() => {
            copyBtn.textContent = 'Sao chép';
            copyBtn.classList.remove('is-copied');
          }, COPY_FEEDBACK_RESET_MS);
        } catch {
          copyBtn.textContent = 'Không chép được';
        }
      });
    }
    const retryBtn = row.querySelector('.msg-retry-btn');
    if (retryBtn && msg.retryText) {
      retryBtn.addEventListener('click', () => {
        if (isSending) return;
        chatInput.value = msg.retryText;
        void handleSendWithAction();
      });
    }
    chatStream.appendChild(row);
  });

  // Waiting for the agent (this tab or another sender): keep the typing dots after any re-render.
  if ((isSending || remotePending) && !streamingMsg) {
    showTypingIndicator('Đang phân tích yêu cầu...', remotePending ? remotePendingStartedAt : 0);
  }
  if (userScrolledUp && chatStream) {
    chatStream.scrollTop = prevScrollTop;
    updateScrollBottomBtn();
  } else {
    scrollChatToBottom(false);
  }
  renderSectionActionBar();
  renderAgentChoiceCard();
  renderValidationFixBanner();
}

// ── Remote turns: a turn sent from another tab / user / script ─
// The server history is the truth: last message from the user = the agent is working.
const REMOTE_PENDING_TIMEOUT_MS = 90_000;
let remotePending = false;
let remotePendingStartedAt = 0;
let remotePendingTimedOutKey = '';
const seenServerCount = {};

async function watchServerTurn() {
  if (isSending || document.hidden || !sessionId) return;
  const sec = SECTIONS[activeSectionIndex];
  let res;
  try {
    res = await getChatHistory(sessionId, sec.id);
  } catch {
    return;
  }
  const server = (res && res.messages) || [];
  const last = server[server.length - 1];
  const turnKey = `${sec.id}:${server.length}`;
  const hasServerRunningFlag = typeof res?.is_running === 'boolean';
  let pending = hasServerRunningFlag
    ? Boolean(res.is_running && last && last.sender === 'user')
    : Boolean(last && last.sender === 'user');
  const parsedServerStart = res?.active_started_at ? Date.parse(res.active_started_at) : Number.NaN;
  const serverStartedAtMs = !Number.isNaN(parsedServerStart) ? parsedServerStart : 0;
  if (pending && last.timestamp) {
    const parsedTs = Date.parse(last.timestamp);
    if (!Number.isNaN(parsedTs) && Date.now() - parsedTs > REMOTE_PENDING_TIMEOUT_MS) {
      pending = false;
      remotePendingTimedOutKey = turnKey;
    }
  }
  if (pending && remotePendingTimedOutKey === turnKey) {
    pending = false;
  }
  if (pending && !hasServerRunningFlag && remotePendingStartedAt && Date.now() - remotePendingStartedAt > REMOTE_PENDING_TIMEOUT_MS) {
    pending = false;
    remotePendingTimedOutKey = turnKey;
  }
  const localHistory = chatHistories[sec.id] || [];
  const localLast = localHistory[localHistory.length - 1];
  const localExpectingReply = Boolean(
    localLast && (localLast.sender === 'user' || (localLast.sender === 'agent' && localLast.retryText))
  );
  if (seenServerCount[sec.id] === undefined) {
    // Only treat current server length as already seen when local UI is not waiting to recover a reply.
    if (!(localExpectingReply && last && last.sender === 'agent')) {
      seenServerCount[sec.id] = server.length;
    } else {
      seenServerCount[sec.id] = Math.max(0, server.length - 1);
    }
  }
  if (server.length !== seenServerCount[sec.id]) {
    seenServerCount[sec.id] = server.length;
    remotePendingTimedOutKey = '';
    remotePendingStartedAt = pending ? (serverStartedAtMs || Date.now()) : 0;
    const mapped = server.map((m) => ({ sender: m.sender, text: m.text }));
    chatHistories[sec.id] = mapped;
    const reply = chatHistories[sec.id][chatHistories[sec.id].length - 1];
    remotePending = pending;
    if (reply && reply.sender === 'agent') {
      reply.full = reply.text;
      reply.text = '';
      streamingMsg = reply;
      renderChatMessages();
      typeTick();
      await waitTyping();
      finishTyping();
    } else {
      renderChatMessages();
    }
    try {
      await refreshFeatureState();
    } catch {
      /* next poll retries */
    }
    return;
  }
  if (pending && remotePendingTimedOutKey !== turnKey) {
    if (serverStartedAtMs > 0) {
      remotePendingStartedAt = serverStartedAtMs;
    } else if (!remotePendingStartedAt) {
      remotePendingStartedAt = Date.now();
    }
  }
  if (!pending) {
    remotePendingStartedAt = 0;
  }
  if (pending !== remotePending) {
    remotePending = pending;
    if (pending) showTypingIndicator('Đang phân tích yêu cầu...', remotePendingStartedAt);
    else removeTypingIndicator();
    renderSectionActionBar();
    renderAgentChoiceCard();
  }
}

// ── Typewriter: reveal streamed text progressively ───────────
let streamingMsg = null;
let typeTimer = null;

function updateStreamingBubble() {
  const bubble = chatStream.querySelector('.message-row.is-streaming .bubble');
  if (!bubble || !streamingMsg) return renderChatMessages();
  bubble.innerHTML = formatChatMarkdown(stripAgentChoicesTag(streamingMsg.text));
  scrollChatToBottom(false);
}

function typeTick() {
  const msg = streamingMsg;
  if (!msg) return;
  const remaining = msg.full.length - msg.text.length;
  if (remaining <= 0) {
    typeTimer = null;
    return;
  }
  msg.text = msg.full.slice(0, msg.text.length + Math.max(4, Math.ceil(remaining / 25)));
  updateStreamingBubble();
  typeTimer = setTimeout(typeTick, 18);
}

function finishTyping() {
  if (typeTimer) clearTimeout(typeTimer);
  typeTimer = null;
  if (streamingMsg) streamingMsg.text = streamingMsg.full;
  streamingMsg = null;
  renderChatMessages();
}

function stripInlineTicks(text) {
  return String(text || '').replace(/^\*{1,2}|\*{1,2}$/g, '').replace(/^`|`$/g, '').trim();
}

function parseMarkdownTable(lines) {
  const splitCells = (row) => row.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const isRule = (row) => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(row.trim());
  const blocks = [];
  let textBuf = [];
  const flushText = () => {
    const joined = textBuf.join('\n').trim();
    if (joined) blocks.push({ type: 'text', text: joined });
    textBuf = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('|') && i + 1 < lines.length && isRule(lines[i + 1])) {
      flushText();
      const headers = splitCells(trimmed).map((h) => stripInlineTicks(h));
      const rows = [];
      for (i += 2; i < lines.length && lines[i].trim().startsWith('|'); i += 1) {
        rows.push(splitCells(lines[i].trim()));
      }
      i -= 1;
      blocks.push({ type: 'table', headers, rows });
    } else {
      textBuf.push(lines[i]);
    }
  }
  flushText();
  return blocks;
}

function renderWorkflowVisual(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let current = null;
  for (const raw of lines) {
    const m = raw.trim().match(/^(#{1,4})\s+(.+)$/);
    if (m) {
      if (current && (current.lines.some((l) => l.trim() && !/^-{3,}$/.test(l.trim())) || current.level > 2)) {
        sections.push(current);
      }
      current = { level: m[1].length, title: stripInlineTicks(m[2]), lines: [] };
    } else if (current) {
      current.lines.push(raw);
    }
  }
  if (current && current.lines.some((l) => l.trim() && !/^-{3,}$/.test(l.trim()))) {
    sections.push(current);
  }
  if (!sections.length) {
    return `<div class="ws-wf-md">${formatChatMarkdown(md)}</div>`;
  }

  const renderedSections = sections.map((sec) => {
    const cleanedLines = sec.lines.filter((l) => !/^-{3,}$/.test(l.trim()));
    const blocks = parseMarkdownTable(cleanedLines);
    let itemCount = 0;
    const bodyHtml = blocks.map((block) => {
      if (block.type === 'text') {
        return `<div class="ws-wf-md">${formatChatMarkdown(block.text)}</div>`;
      }
      const lowerHeaders = block.headers.map((h) => h.toLowerCase());
      const stepIdx = lowerHeaders.findIndex((h) => h.includes('step') || h.includes('bước'));
      const actorIdx = lowerHeaders.findIndex((h) => h.includes('actor') || h.includes('tác nhân'));
      const actionIdx = lowerHeaders.findIndex((h) => h.includes('action') || h.includes('hành động') || h.includes('mô tả'));
      const brIdx = lowerHeaders.findIndex((h) => h === 'br' || h.includes('br'));
      const gwIdx = lowerHeaders.findIndex((h) => h.includes('gateway') || h.includes('rẽ nhánh'));
      const isStepTable = stepIdx !== -1 && (actorIdx !== -1 || actionIdx !== -1);
      itemCount += block.rows.length;

      if (isStepTable) {
        return `<div class="ws-wf-list">${block.rows.map((row) => {
          const stepId = stripInlineTicks(row[stepIdx] || '?');
          const actor = actorIdx !== -1 ? stripInlineTicks(row[actorIdx] || '') : '';
          const action = actionIdx !== -1 ? (row[actionIdx] || '') : '';
          const brRaw = brIdx !== -1 ? stripInlineTicks(row[brIdx] || '') : '';
          const gwRaw = gwIdx !== -1 ? stripInlineTicks(row[gwIdx] || '') : '';
          const gwClean = gwRaw && !/^(?:-|—|none|n\/a|na)$/i.test(gwRaw) ? gwRaw : '';
          const brTags = brRaw && !/^(?:-|—|none|n\/a|na)$/i.test(brRaw)
            ? brRaw.split(/[,;/]+/).map((s) => stripInlineTicks(s)).filter(Boolean)
            : [];
          return `
            <div class="ws-item-card">
              <div class="ws-item-header ws-wf-step-header">
                <span class="ws-item-id">${escapeHtml(stepId)}</span>
                ${actor ? `<span class="tag-chip chip-cyan">${escapeHtml(actor)}</span>` : ''}
                ${gwClean ? `<span class="ws-meta-pill">${escapeHtml(gwClean)}</span>` : ''}
              </div>
              <div class="ws-item-body ws-wf-md">${formatChatMarkdown(action)}</div>
              ${brTags.length ? `<div class="ws-wf-br-row">${brTags.map((b) => `<span class="tag-chip chip-amber">${escapeHtml(b)}</span>`).join('')}</div>` : ''}
            </div>
          `;
        }).join('')}</div>`;
      }

      return `<div class="ws-wf-list">${block.rows.map((row) => {
        const primary = stripInlineTicks(row[0] || '—');
        const rest = block.headers.slice(1).map((header, idx) => {
          const val = (row[idx + 1] || '').trim();
          if (!val || val === '-' || val === '—') return '';
          return `<div class="ws-item-body"><strong>${escapeHtml(header)}:</strong> <span class="ws-wf-inline">${formatChatMarkdown(val)}</span></div>`;
        }).filter(Boolean).join('');
        return `
          <div class="ws-item-card ws-wf-end-card">
            <div class="ws-item-header"><span class="ws-item-id">${escapeHtml(primary)}</span></div>
            ${rest}
          </div>
        `;
      }).join('')}</div>`;
    }).join('');

    return `
      <details class="ws-wf-section" open>
        <summary>
          <span>${escapeHtml(sec.title)}</span>
          ${itemCount ? `<span class="count-pill">${itemCount}</span>` : ''}
        </summary>
        ${bodyHtml}
      </details>
    `;
  }).join('');

  return `<div class="ws-wf-visual">${renderedSections}</div>`;
}

function renderWorkspace() {
  destroyBpmnPreview();
  const centerStage = document.getElementById('bpmnCenterStage');
  const chatStream = document.getElementById('chatStream');
  const chatPanel = document.querySelector('main.chat-panel');
  if (centerStage) centerStage.hidden = true;
  if (chatStream) chatStream.hidden = false;
  if (chatPanel) chatPanel.classList.remove('bpmn-center-mode', 'assumptions-center-mode');
  const sec = SECTIONS[activeSectionIndex];
  const state = sectionStates[sec.id];
  const data = state.data || {};
  const wsEl = document.getElementById('workspaceBody');
  const view = getWorkspaceView(sec);
  renderWorkspaceHeader(sec, view);

  if (view === 'spec') {
    renderSpecOutput(wsEl, specPayloadFor(sec, data), 'Chưa có spec.');
    return;
  }
  if (view === 'xml') {
    renderBpmnXmlWorkspace(wsEl, data, state);
    return;
  }

  if (sec.id === 'feature_definition') {
    const actorsList = data.actors || [];
    const scopeInList = data.scope_in || [];
    const scopeOutList = data.scope_out || [];
    const screenSpecs = Array.isArray(data.screen_specs) ? [...data.screen_specs].sort((a, b) => Number(a.sequence || 0) - Number(b.sequence || 0)) : [];
    const continuity = data.continuity || {};
    const handoffs = Array.isArray(continuity.handoffs) ? continuity.handoffs : [];
    const incomingHandoffs = Array.isArray(continuity.incoming_handoffs) ? continuity.incoming_handoffs : [];
    const continuityStatus = (value, positive, negative) => value === true
      ? positive
      : value === false
        ? negative
        : 'Chưa xác nhận';
    const legacyRows = [
      ['Feature tiếp nối', continuity.successor_feature_title || continuity.successor_feature_id],
      ['Trạng thái bàn giao', continuity.exit_state],
      ['Feature trước', continuity.predecessor_feature_title || continuity.predecessor_feature_id],
      ['Điều kiện đầu vào', continuity.entry_state],
      ['Nguồn đã duyệt', [continuity.predecessor_version, continuity.predecessor_end_state_id].filter(Boolean).join(' · ')],
    ].filter(([, value]) => value);
    const relatedFeatures = Array.isArray(projectMemoryContext.related_features) ? projectMemoryContext.related_features : [];
    const actorMentions = Array.isArray(projectMemoryContext.actor_mentions) ? projectMemoryContext.actor_mentions : [];
    const memorySummary = `<div style="display:grid;gap:7px;">
            ${actorMentions.length ? `<div style="font-size:10px;color:var(--text-dim);">Actor trong các feature liên quan đã duyệt (nguồn tham khảo để Agent đánh giá): ${actorMentions.map(item => `${escapeHtml(item.value)} (${escapeHtml((item.sources || []).map(source => source.title).join(', '))})`).join(' · ')}</div>` : ''}
            ${relatedFeatures.map(item => `<div style="padding:7px 8px;border:1px solid var(--border-color,#34364a);border-radius:7px;font-size:11px;"><strong>${escapeHtml(item.title)}</strong>${item.version ? ` · v${escapeHtml(item.version)}` : ''}${item.goal ? `<div style="margin-top:3px;color:var(--text-dim);">${escapeHtml(item.goal)}</div>` : ''}${item.continuity ? `<div style="margin-top:3px;color:var(--text-dim);">Ngữ cảnh bàn giao: ${escapeHtml(item.continuity.slice(0, 260))}</div>` : ''}</div>`).join('')}
          </div>`;
    const hasMemoryContext = actorMentions.length || relatedFeatures.length;
    const memoryPanel = projectMemoryContext.status !== 'ready' || !hasMemoryContext
      ? ''
      : `<details class="field-group fd-screen-specs">
      <summary><span class="field-label">Nguồn tham khảo từ Project Wiki</span><span class="count-pill">${relatedFeatures.length}</span></summary>
      <div style="margin-top:8px;">${memorySummary}</div>
    </details>`;

    const renderChips = (list, field, chipClass) => {
      if (!list || list.length === 0) {
        return `<div style="font-size: 11.5px; color: var(--text-dim); padding: 4px 0;">Chưa có dữ liệu</div>`;
      }
      return `<div class="tag-chips-container">` +
        list.map((item, idx) => {
          const text = typeof item === 'string' ? item : (item.name || item.item || JSON.stringify(item));
          return `
            <span class="tag-chip ${chipClass}">
              <span>${escapeHtml(text)}</span>
              <button class="tag-chip-remove" data-field="${field}" data-index="${idx}" title="Xóa tag này">✕</button>
            </span>
          `;
        }).join('') +
        `</div>`;
    };

    const renderSpecLines = (values) => Array.isArray(values) ? values.filter(Boolean).map(value => `<li>${escapeHtml(value)}</li>`).join('') : '';
    const screenSpecsPanel = screenSpecs.length ? `
      <details class="field-group fd-screen-specs">
        <summary><span class="field-label">Đặc tả chi tiết ${screenSpecs.length} màn hình</span><span class="count-pill">${screenSpecs.length}</span></summary>
        <div class="fd-screen-spec-list">${screenSpecs.map((screen, index) => `
          <article class="ws-item-card fd-screen-spec">
            <div class="ws-item-header"><strong>${Number(screen.sequence) || index + 1}. ${escapeHtml(screen.name || screen.screen_id || 'Màn hình')}</strong><code>${escapeHtml(screen.screen_id || '')}</code></div>
            ${screen.platform ? `<div class="ws-item-body"><strong>Viewport:</strong> ${escapeHtml(screen.platform)}</div>` : ''}
            ${screen.purpose ? `<div class="ws-item-body"><strong>Mục đích:</strong> ${escapeHtml(screen.purpose)}</div>` : ''}
            ${[['sections','Khối giao diện'],['actions','Hành động & điều hướng'],['states','Trạng thái & lỗi'],['rules','Quy tắc'],['data_contract','Dữ liệu vào/ra'],['notes','Ràng buộc']].map(([key,label]) => {
              const content = renderSpecLines(screen[key]);
              return content ? `<div class="fd-screen-spec-section"><strong>${label}</strong><ul>${content}</ul></div>` : '';
            }).join('')}
          </article>`).join('')}</div>
      </details>` : '';

    const continuitySummaryParts = [];
    if (incomingHandoffs.length || continuity.has_predecessor === true) {
      continuitySummaryParts.push(`${incomingHandoffs.length || 1} đầu vào`);
    }
    if (handoffs.length || continuity.has_successor === true) {
      continuitySummaryParts.push(`${handoffs.length || 1} tiếp nối`);
    }
    const continuitySummaryBadge = continuitySummaryParts.length ? continuitySummaryParts.join(' · ') : 'Độc lập';
    const hasRootDeferred = !handoffs.length && Array.isArray(continuity.deferred_scope) && continuity.deferred_scope.length > 0;
    const continuityPanel = `
      <details class="field-group fd-screen-specs">
        <summary><span class="field-label">Liên kết giữa các feature</span><span class="count-pill">${escapeHtml(continuitySummaryBadge)}</span></summary>
        <div style="display:grid;gap:8px;margin-top:8px;">
          <div class="ws-meta-row"><span class="ws-meta-pill">${escapeHtml(continuityStatus(continuity.has_predecessor, 'Có kế thừa', 'Không kế thừa'))}</span><span class="ws-meta-pill">${escapeHtml(continuityStatus(continuity.has_successor, 'Có feature tiếp nối', 'Không có feature tiếp nối'))}</span></div>
          ${handoffs.length ? handoffs.map((handoff, index) => {
            const branchScope = Array.isArray(handoff.deferred_scope) ? handoff.deferred_scope.filter(Boolean) : [];
            return `<div class="ws-item-card"><div class="ws-item-header"><strong>Nhánh ${index + 1}</strong></div><div class="ws-item-body"><strong>Điều kiện:</strong> ${escapeHtml(handoff.branch_condition || 'Chưa xác nhận')}</div><div class="ws-item-body"><strong>Đích:</strong> ${escapeHtml(handoff.successor_feature_title || handoff.successor_feature_id || 'Chưa xác nhận')}</div><div class="ws-item-body"><strong>End State:</strong> ${escapeHtml(handoff.exit_state || 'Chưa xác nhận')} ${handoff.exit_state_id ? `(${escapeHtml(handoff.exit_state_id)})` : ''}</div>${branchScope.length ? `<div class="ws-item-body"><strong>Scope chuyển tiếp:</strong> ${escapeHtml(branchScope.join(', '))}</div>` : ''}</div>`;
          }).join('') : ''}
          ${incomingHandoffs.length ? incomingHandoffs.map((handoff, index) => `<div class="ws-item-card"><div class="ws-item-header"><strong>Đầu vào ${index + 1}</strong></div><div class="ws-item-body"><strong>Feature nguồn:</strong> ${escapeHtml(handoff.predecessor_feature_title || handoff.predecessor_feature_id || 'Chưa xác nhận')} · v${escapeHtml(handoff.predecessor_version || '?')}</div><div class="ws-item-body"><strong>End State nguồn:</strong> ${escapeHtml(handoff.predecessor_end_state_id || 'Chưa xác nhận')} — ${escapeHtml(handoff.predecessor_end_state || '')}</div><div class="ws-item-body"><strong>Điều kiện đầu vào:</strong> ${escapeHtml(handoff.entry_state || 'Chưa xác nhận')}</div></div>`).join('') : ''}
          ${!handoffs.length && !incomingHandoffs.length && legacyRows.length ? `<div class="ws-item-card">${legacyRows.map(([label, value]) => `<div class="ws-item-body"><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</div>`).join('')}</div>` : ''}
          ${hasRootDeferred ? `<div class="ws-item-body"><strong>Phạm vi chuyển tiếp:</strong> ${escapeHtml(continuity.deferred_scope.join(', '))}</div>` : ''}
        </div>
      </details>
    `;

    wsEl.innerHTML = `
      <div class="field-group">
        <label class="field-label">Mục tiêu (Goal)</label>
        <textarea class="field-textarea" readonly placeholder="Mục tiêu sẽ hiển thị khi được định nghĩa...">${escapeHtml(data.goal || '')}</textarea>
      </div>
      <div class="field-group">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <label class="field-label">Tác nhân chính (Actors)</label>
          <span class="count-pill">${actorsList.length}</span>
        </div>
        ${renderChips(actorsList, 'actors', 'chip-cyan')}
      </div>
      <div class="field-group">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <label class="field-label">Phạm vi bao gồm (Scope In)</label>
          <span class="count-pill">${scopeInList.length}</span>
        </div>
        ${renderChips(scopeInList, 'scope_in', 'chip-emerald')}
      </div>
      <div class="field-group">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <label class="field-label">Phạm vi ngoại trừ (Scope Out)</label>
          <span class="count-pill">${scopeOutList.length}</span>
        </div>
        ${renderChips(scopeOutList, 'scope_out', 'chip-amber')}
      </div>
      ${screenSpecsPanel}
      ${continuityPanel}
      ${memoryPanel}
    `;

    bindWorkspaceRemovals(wsEl, 'actors');
    bindWorkspaceRemovals(wsEl, 'scope_in');
    bindWorkspaceRemovals(wsEl, 'scope_out');

  } else if (sec.id === 'business_rules') {
    const rules = Array.isArray(data.business_rules) ? data.business_rules : [];
    const cards = rules.length === 0
      ? emptyWorkspaceHint('Chưa có business rule. Chat với Agent để thêm (≥2 rule).')
      : rules.map((rule, idx) => `
          <div class="ws-item-card">
            <div class="ws-item-header">
              <span class="ws-item-id">${escapeHtml(rule.id || `BR-?`)}</span>
              <span class="ws-item-meta">${escapeHtml(rule.source || 'no source')}</span>
              <button class="ws-item-remove" data-field="business_rules" data-index="${idx}" title="Xóa rule">✕</button>
            </div>
            <div class="ws-item-body">${escapeHtml(rule.statement || '')}</div>
          </div>
        `).join('');
    wsEl.innerHTML = `
      <div class="field-group">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <label class="field-label">Business Rules</label>
          <span style="font-size: 10px; color: var(--accent-cyan); font-family: monospace;">${rules.length} rules</span>
        </div>
        ${cards}
      </div>
    `;
    bindWorkspaceRemovals(wsEl, 'business_rules');

  } else if (sec.id === 'workflow') {
    const md = data.workflow_md_content || '';
    const hasMain = /^#{1,4}\s*(?:\d+[.)]?\s*)?Main Flow\b/im.test(md);
    const hasAlt = /^#{1,4}\s*(?:\d+[.)]?\s*)?Alternative Flows?\b/im.test(md);
    const hasExc = /^#{1,4}\s*(?:\d+[.)]?\s*)?Exception Flows?\b/im.test(md);
    const hasEnd = /^#{1,4}\s*(?:\d+[.)]?\s*)?(?:Workflow\s+)?End States?\b/im.test(md);
    wsEl.innerHTML = `
      <div class="field-group">
        <label class="field-label">Artifact</label>
        <div class="ws-meta-row">
          <span class="ws-meta-pill">${escapeHtml(data.artifact_id && String(data.artifact_id).length <= 64 && !/[{}\n]/.test(String(data.artifact_id)) ? data.artifact_id : 'WF-…')}</span>
          <span class="ws-meta-pill">v${escapeHtml(data.version && String(data.version).length <= 24 && !/[{}\n]/.test(String(data.version)) ? data.version : '1.0')}</span>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">Sections detected</label>
        <div class="tag-chips-container">
          <span class="tag-chip ${hasMain ? 'chip-emerald' : 'chip-amber'}">${hasMain ? '✓' : '○'} Main Flow</span>
          <span class="tag-chip ${hasAlt ? 'chip-emerald' : 'chip-amber'}">${hasAlt ? '✓' : '○'} Alternative Flows</span>
          <span class="tag-chip ${hasExc ? 'chip-emerald' : 'chip-amber'}">${hasExc ? '✓' : '○'} Exception Flows</span>
          <span class="tag-chip ${hasEnd ? 'chip-emerald' : 'chip-amber'}">${hasEnd ? '✓' : '○'} End States</span>
        </div>
      </div>
      <div class="field-group">
        <label class="field-label">Workflow Steps &amp; States</label>
        ${md
          ? renderWorkflowVisual(md)
          : emptyWorkspaceHint('Chưa có workflow. Mô tả Main Flow (≥3 bước) với Agent.')}
      </div>
    `;

  } else if (sec.id === 'use_cases') {
    const cases = Array.isArray(data.use_cases) ? data.use_cases : [];
    const activeId = activeUserStoryId || (cases[0] && cases[0].id) || null;
    const cards = cases.length === 0
      ? emptyWorkspaceHint('Chưa có user story. Chat với Agent để thêm một hoặc nhiều User Story + AC.')
      : cases.map((uc, idx) => {
          const rules = (uc.rule_ids || []).map(r => `<span class="tag-chip chip-amber">${escapeHtml(r)}</span>`).join('');
          const isActive = activeId && uc.id === activeId;
          const acs = (uc.acceptance_criteria || []).map((ac, ai) => `
            <div class="ws-ac-row">
              <span class="ws-item-id">${escapeHtml(ac.id || `AC-${ai + 1}`)}</span>
              <div class="ws-ac-gwt">
                ${(ac.actor_ids || []).length ? `<div><strong>Actors</strong> ${(ac.actor_ids || []).map(id => `<span class="tag-chip chip-cyan">${escapeHtml(id)}</span>`).join(' ')}</div>` : ''}
                <div><strong>Given</strong> ${escapeHtml(ac.given || '')}</div>
                <div><strong>When</strong> ${escapeHtml(ac.when || '')}</div>
                <div><strong>Then</strong> ${escapeHtml(ac.then || '')}</div>
              </div>
            </div>
          `).join('');
          return `
            <div class="ws-item-card${isActive ? ' ws-item-active' : ''}">
              <div class="ws-item-header">
                <span class="ws-item-id">${escapeHtml(uc.id || `US-?`)}${isActive ? ' · active' : ''}</span>
                <span class="ws-item-meta">${escapeHtml(uc.actor_id || 'no actor')}</span>
                <button class="ws-item-remove" data-field="use_cases" data-index="${idx}" title="Xóa story">✕</button>
              </div>
              <div class="ws-item-body">${escapeHtml(uc.statement || '')}</div>
              ${rules ? `<div class="tag-chips-container" style="margin-top:6px;">${rules}</div>` : ''}
              ${acs ? `<div class="ws-ac-list">${acs}</div>` : emptyWorkspaceHint('Thiếu Acceptance Criteria')}
            </div>
          `;
        }).join('');
    wsEl.innerHTML = `
      <div class="field-group">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <label class="field-label">User Stories</label>
          <span style="font-size: 10px; color: var(--accent-cyan); font-family: monospace;">${cases.length} stories${activeId ? ` · active ${escapeHtml(String(activeId))}` : ''}</span>
        </div>
        ${cards}
      </div>
    `;
    bindWorkspaceRemovals(wsEl, 'use_cases');

  } else if (sec.id === 'open_questions') {
    if (!openQuestions.length) {
      wsEl.innerHTML = emptyWorkspaceHint('Chưa có open question. Agent sẽ ghi nhận khi thông tin còn thiếu.');
    } else {
      wsEl.innerHTML = openQuestions.map((oq) => `
        <div class="ws-item-card">
          <div class="ws-item-header">
            <span class="ws-item-id">${escapeHtml(oq.id || 'OQ')}</span>
            <span class="ws-item-meta">${escapeHtml(oq.severity || '')} · ${escapeHtml(oq.status || 'open')}${oq.sync_status && oq.sync_status !== 'verified' ? ` · ${escapeHtml(oq.sync_status === 'pending' ? 'chờ đồng bộ' : 'cần đồng bộ lại')}` : ''}</span>
          </div>
          <div class="ws-item-body">${escapeHtml(oq.question || '')}</div>
          ${oq.answer ? `<div class="ws-ac-row"><strong>Answer</strong> ${escapeHtml(oq.answer)}</div>` : ''}
        </div>
      `).join('');
    }
  } else if (sec.id === 'assumptions') {
    if (centerStage) centerStage.hidden = false;
    if (chatStream) chatStream.hidden = true;
    if (chatPanel) chatPanel.classList.add('bpmn-center-mode', 'assumptions-center-mode');
    if (centerStage) {
      centerStage.innerHTML = !assumptions.length
        ? `<div class="bpmn-center-heading">Giả định thiết kế (Assumptions)</div>${emptyWorkspaceHint('Chưa có assumption.')}`
        : `
          <div class="bpmn-center-heading">Giả định thiết kế (${assumptions.length})</div>
          <div class="assumptions-center-list">
            ${assumptions.map((asm) => `
              <div class="ws-item-card">
                <div class="ws-item-header">
                  <span class="ws-item-id">${escapeHtml(asm.id || 'ASM')}</span>
                </div>
                <div class="ws-item-body">${escapeHtml(asm.statement || '')}</div>
              </div>
            `).join('')}
          </div>
        `;
    }
    wsEl.innerHTML = emptyWorkspaceHint(
      assumptions.length
        ? `Đã hiển thị ${assumptions.length} giả định thiết kế ở khung chính.`
        : 'Chưa có assumption.',
    );
  } else if (sec.id === 'bpmn_reference') {
    renderBpmnWorkspace(wsEl, data, state);
  } else if (sec.id === 'ui_touchpoints') {
    renderTouchpointsWorkspace(wsEl, data, state);
  } else if (Object.keys(data).length > 0) {
    wsEl.innerHTML = `
      <div class="field-group">
        <label class="field-label">Section Data</label>
        <pre class="ws-json-fallback">${escapeHtml(JSON.stringify(data, null, 2))}</pre>
      </div>
    `;
  } else {
    wsEl.innerHTML = `
      <div style="padding: 20px; text-align: center; color: var(--text-dim); font-size: 12px;">
        ${state.status === 'locked' ? 'Section này chưa được mở khóa.' : 'Gửi tin nhắn cho Agent để bắt đầu...'}
      </div>
    `;
  }
}

function updateGlobalProgress() {
  const completed = TIER1_IDS.filter(id => sectionStates[id].status === 'completed').length;
  const total = TIER1_IDS.length;
  const pct = Math.round((completed / total) * 100);

  document.getElementById('globalProgressFill').style.width = `${pct}%`;
  document.getElementById('progressLabel').textContent = `${completed} / ${total} bắt buộc`;

  const g1Completed = SECTIONS.filter(s => s.group === 1 && sectionStates[s.id].status === 'completed').length;
  document.getElementById('globalProgressStamp').textContent = `Nhóm 1 · ${g1Completed}/4`;
}

// ── Section Navigation ───────────────────────────────────────

async function selectSection(idx) {
  const sec = SECTIONS[idx];
  const canPreviewLockedBpmn = sec.id === 'bpmn_reference' && hasBpmnXml();
  if (sectionStates[sec.id].status === 'locked' && !canPreviewLockedBpmn) return;

  activeSectionIndex = idx;
  userScrolledUp = false;
  try { localStorage.setItem(activeSectionStorageKey(sessionId), sec.id); } catch { /* storage may be unavailable */ }
  await loadSectionHistory(sec.id, { refresh: true });
  renderAll();
  scrollChatToBottom(true);
}

// ── Chat Messaging ───────────────────────────────────────────

async function handleValidate() {
  if (isSending) return;
  if (!canProceedToValidation && !VALIDATE_STATUSES.includes(featureStatus)) return;
  chatInput.value = '[VALIDATE] Validate BA package';
  await handleSendWithAction('validate');
}

async function handleExport() {
  if (isSending) return;
  const exportOk = featureStatus === 'VALIDATED' || (featureStatus === 'EXPORTED' && lastValidationPassed());
  if (!exportOk) return;
  try {
    const envelope = await exportFeature(sessionId);
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, `ba-package-${sessionId}.json`);
    featureStatus = 'EXPORTED';
    packageExported = true;
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({
      sender: 'agent',
      text: '📦 BA Package exported (Designer handoff envelope). Chat stays frozen; Validate and Export can still refresh against wiki.',
    });
    renderChatMessages();
    try {
      await refreshFeatureState();
    } catch (refreshErr) {
      console.warn('Could not refresh after export:', refreshErr);
      syncControlButtons();
    }
  } catch (err) {
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({ sender: 'agent', text: `⚠️ Export: ${err.message}` });
    renderChatMessages();
    syncControlButtons();
  }
}

async function handleExportAndOpenDesigner(options = {}) {
  if (isSending) return;
  const exportOk = featureStatus === 'VALIDATED' || (featureStatus === 'EXPORTED' && lastValidationPassed());
  if (!exportOk) return;
  const btn = document.getElementById('btnExportDesigner');
  let handoffCompleted = false;
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Opening Designer...';
  }
  // Platform journey: when embedded, the shell switches to Designer itself (no new tabs).
  const embedded = isEmbedded;
  // Reserve the tab during the click gesture; browsers may block a popup
  // opened after the async handoff request has started.
  const designerWindow = embedded ? null : window.open('about:blank', 'designer-agent');
  try {
    const result = await exportAndOpenDesigner(sessionId, options);
    handoffCompleted = true;
    featureStatus = 'EXPORTED';
    packageExported = true;
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({
      sender: 'agent',
      text: `🎨 BA package đã gửi sang Designer. Session: ${result.designer_session_id || 'created'}.`,
    });
    renderChatMessages();
    const designerUrl = result.designer_url ||
      (result.designer_session_id
        ? `http://127.0.0.1:3232/?session=${encodeURIComponent(result.designer_session_id)}`
        : '');
    if (embedded) {
      window.parent.postMessage({ type: 'platform:open-designer', session: result.designer_session_id }, window.location.origin);
      return;
    }
    if (designerUrl) {
      if (designerWindow) designerWindow.location.replace(designerUrl);
      else window.open(designerUrl, 'designer-agent');
    }
  } catch (err) {
    if (designerWindow && !designerWindow.closed) designerWindow.close();
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({
      sender: 'agent',
      text: `⚠️ Không mở được Designer: ${err.message}`,
    });
    renderChatMessages();
  } finally {
    if (btn) btn.textContent = handoffCompleted ? 'Đã bàn giao · mở Designer' : 'Bàn giao & mở Designer';
    syncControlButtons();
    if (btn && handoffCompleted) btn.disabled = true;
  }
}

function baWikiPreviewDocuments(preview, feature) {
  return Array.isArray(preview?.files) ? preview.files.map((file) => {
    return {
      ...file,
      displayName: file.path || file.description,
    };
  }) : [];
}

function renderBaWikiPreview(content) {
  return formatChatMarkdown(String(content || '').replace(/<!--[\s\S]*?-->/g, ''));
}

async function openBaWikiApproval() {
  if (isSending || !sessionId) return;
  const trigger = document.getElementById('btnExportDesigner');
  const triggerLabel = trigger?.textContent || '';
  if (trigger) { trigger.disabled = true; trigger.textContent = 'Đang tải nội dung Wiki…'; }
  let feature;
  let wikiPreview;
  try {
    const [featureResult, previewResult] = await Promise.all([
      getFeature(sessionId),
      getFeatureWikiPreview(sessionId),
    ]);
    feature = featureResult;
    wikiPreview = previewResult;
  } catch (err) {
    window.alert(`Không tải được nội dung BA để xem trước: ${err.message}`);
    if (trigger) { trigger.textContent = triggerLabel; syncControlButtons(); }
    return;
  }
  if (trigger) { trigger.textContent = triggerLabel; syncControlButtons(); }
  const files = baWikiPreviewDocuments(wikiPreview, feature);
  let active = 0;
  const overlay = document.createElement('div');
  overlay.className = 'wiki-approval-overlay';
  overlay.innerHTML = `
    <section class="wiki-approval-dialog" role="dialog" aria-modal="true" aria-label="Chốt BA và xác nhận nội dung vào Wiki">
      <header class="wiki-approval-head"><div><h2>Chốt BA · Xác nhận nội dung vào Wiki</h2><p>Chỉ nội dung đã duyệt mới được ghi vào Wiki Project và lập chỉ mục.</p></div><button type="button" class="wiki-approval-close" aria-label="Đóng">×</button></header>
      <div class="wiki-approval-source"><strong>${escapeHtml(feature?.title || featureTitle || 'BA package')}</strong><span>BA package · ${escapeHtml(feature?.feature_status || 'VALIDATED')} · nguồn tham chiếu</span><b>Đã kiểm tra</b></div>
      <div class="wiki-approval-layout"><nav class="wiki-approval-files" aria-label="Các file sẽ lưu">${files.map((file, i) => `<button type="button" class="wiki-approval-file${i === 0 ? ' is-active' : ''}" data-file-index="${i}"><strong>${escapeHtml(file.displayName)}</strong><span>${escapeHtml(file.description)}</span></button>`).join('')}</nav><section class="wiki-approval-preview"><div class="wiki-approval-preview-title" id="baWikiPreviewTitle"></div><label class="wiki-approval-description-label" id="baWikiDescriptionLabel" hidden>Mô tả project <textarea id="baWikiProjectDescription" rows="3"></textarea></label><div class="wiki-approval-markdown" id="baWikiPreviewBody"></div></section></div>
      <footer class="wiki-approval-footer"><span>README.md + trang feature · Basic Memory index sau khi duyệt.</span><div><button type="button" class="wiki-approval-cancel">Để sau</button><button type="button" class="wiki-approval-confirm">Duyệt &amp; lưu README + feature, rồi bàn giao Designer</button></div></footer>
      <p class="wiki-approval-error" role="alert" hidden></p>
    </section>`;
  document.body.appendChild(overlay);
  const titleEl = overlay.querySelector('#baWikiPreviewTitle');
  const bodyEl = overlay.querySelector('#baWikiPreviewBody');
  const descriptionLabel = overlay.querySelector('#baWikiDescriptionLabel');
  const descriptionInput = overlay.querySelector('#baWikiProjectDescription');
  descriptionInput.value = wikiPreview.project_description || '';
  const originalProjectDescription = descriptionInput.value;
  descriptionInput.addEventListener('input', () => {
    if (files[active]?.path === 'README.md') {
      bodyEl.innerHTML = renderBaWikiPreview(files[active].content.replace(originalProjectDescription, descriptionInput.value));
    }
  });
  const showFile = (index) => {
    active = index;
    titleEl.textContent = files[index].displayName;
    bodyEl.innerHTML = renderBaWikiPreview(files[index].content);
    descriptionLabel.hidden = files[index].path !== 'README.md';
    overlay.querySelectorAll('.wiki-approval-file').forEach((button, i) => button.classList.toggle('is-active', i === index));
  };
  showFile(active);
  overlay.querySelectorAll('[data-file-index]').forEach((button) => button.addEventListener('click', () => showFile(Number(button.dataset.fileIndex))));
  const close = () => overlay.remove();
  overlay.querySelector('.wiki-approval-close').addEventListener('click', close);
  overlay.querySelector('.wiki-approval-cancel').addEventListener('click', close);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  overlay.querySelector('.wiki-approval-confirm').addEventListener('click', async (event) => {
    const options = { project_description: descriptionInput.value };
    close();
    await handleExportAndOpenDesigner(options);
  });
}

async function handleExportBpmn() {
  try {
    const { blob, filename } = await downloadBpmn(sessionId, false);
    triggerBlobDownload(blob, filename);
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({
      sender: 'agent',
      text: `📊 BPMN downloaded (${filename}). Preview unchanged — use Regenerate diagram to rebuild layout.`,
    });
    renderChatMessages();
    try {
      await refreshFeatureState();
    } catch (refreshErr) {
      console.warn('Could not refresh after BPMN download:', refreshErr);
    }
  } catch (err) {
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({ sender: 'agent', text: `⚠️ BPMN: ${err.message}` });
    renderChatMessages();
  } finally {
    syncControlButtons();
  }
}

async function handleRegenerateBpmn() {
  if (isReadonlyFeature()) {
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({
      sender: 'agent',
      text: '⚠️ BPMN regenerate is locked while feature_status is EXPORTED.',
    });
    renderChatMessages();
    return;
  }
  try {
    await downloadBpmn(sessionId, true);
    await refreshFeatureState();
    const engine = sectionStates.bpmn_reference?.data?.layout_engine
      || (String(sectionStates.bpmn_reference?.data?.bpmn_xml_content || '').includes('exporterVersion')
        ? 'elk'
        : 'diy');
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({
      sender: 'agent',
      text: `🔄 Đã dựng lại sơ đồ BPMN (layout=${engine}) và cập nhật bản xem trước.`,
    });
    renderChatMessages();
  } catch (err) {
    const sec = SECTIONS[activeSectionIndex];
    chatHistories[sec.id] = chatHistories[sec.id] || [];
    chatHistories[sec.id].push({ sender: 'agent', text: `⚠️ BPMN regenerate: ${err.message}` });
    renderChatMessages();
  } finally {
    syncControlButtons();
  }
}

function injectValidationReport(sectionId, agentMsg) {
  const report = lastValidation && (lastValidation.agent_response || '');
  if (!report) return;
  if (agentMsg && (!agentMsg.text || agentMsg.text.trim() === '')) {
    agentMsg.text = report;
    return;
  }
  const history = chatHistories[sectionId] || [];
  const last = history[history.length - 1];
  if (last && last.sender === 'agent' && last.text && (last.text.includes('Kiểm tra Validate:') || last.text.includes('Validation'))) return;
  if (last && last.sender === 'agent' && last.text === report) return;
  history.push({ sender: 'agent', text: report });
  chatHistories[sectionId] = history;
}

async function refreshFeatureState() {
  const feature = await getFeature(sessionId);
  if (feature?.project_context && typeof feature.project_context === 'object') projectMemoryContext = feature.project_context;
  if (feature?.feature_status) {
    featureStatus = feature.feature_status;
  }
  if (feature?.package_exported != null) packageExported = Boolean(feature.package_exported);
  if (feature?.chat_frozen) packageExported = true;
  if (feature?.project_id) projectId = feature.project_id;
  if (Array.isArray(feature?.open_questions)) openQuestions = feature.open_questions;
  if (Array.isArray(feature?.assumptions)) assumptions = feature.assumptions;
  if (feature?.last_validation) lastValidation = feature.last_validation;
  if (feature?.can_generate_bpmn != null) canGenerateBpmn = Boolean(feature.can_generate_bpmn);
  if (feature?.can_proceed_to_validation != null) {
    canProceedToValidation = Boolean(feature.can_proceed_to_validation);
  }
  await loadWikiDocuments();
  if (feature?.sections) {
    for (const [secId, secData] of Object.entries(feature.sections)) {
      if (!sectionStates[secId]) continue;
      sectionStates[secId].data = unwrapSectionData(secData.data || {}, secId);
      sectionStates[secId].flagValues = normalizeFlagMap(secData.flags || {});
      applyCompletable(secId, Boolean(secData.is_completable));
    }
  }
  unlockGroup2IfReady();
  syncControlButtons(feature || {});
  renderChatHeader();
  renderChecklist();
  renderWikiDocuments();
  renderWorkspace();
  renderSectionList();
  updateGlobalProgress();
}

async function handleSendWithAction(action = null, { internalStart = false, internalStartMode = 'proposal', fromChoiceCard = false, returnToSecId = '' } = {}) {
  const text = internalStart ? '__INTERNAL_BA_START__' : chatInput.value.trim();
  if (!text || isSending) return;
  if (isChatFrozen() && action !== 'validate') return;

  const sec = SECTIONS[activeSectionIndex];
  const activeReturnToSecId = returnToSecId || pendingReturnToSecBySec[sec.id] || '';
  if (returnToSecId) {
    pendingReturnToSecBySec[sec.id] = returnToSecId;
  }
  if (!internalStart) {
    userScrolledUp = false;
  }
  if (!internalStart && !fromChoiceCard && sec) {
    clearLastAnsweredChoice(sec.id);
  }
  let fullPayloadText = text;
  if (!internalStart && pendingEdits.length > 0) {
    const preambleLines = pendingEdits.map(edit => {
      const verb = edit.type === 'REMOVE' ? 'Xóa' : 'Thêm';
      const prep = edit.type === 'REMOVE' ? 'ra khỏi' : 'vào';
      return `- ${verb} "${edit.value}" ${prep} "${edit.field}" - bạn không cần làm gì thêm`;
    });
    fullPayloadText = `Tôi đã có điều chỉnh thủ công:\n${preambleLines.join('\n')}\n\n${text}`;
    pendingEdits = [];
    renderPendingEditsBanner();
  }

  if (!internalStart) {
    chatHistories[sec.id].push({ sender: 'user', text: fullPayloadText });
    chatInput.value = '';
  }
  renderChatMessages();

  if (sectionStates[sec.id].status === 'active') {
    sectionStates[sec.id].status = 'in_progress';
    renderSectionList();
    renderChatHeader();
  }

  const allowCancel = true;
  isSending = true;
  activeChatAbortController = allowCancel ? new AbortController() : null;
  setSendBusy(true, { allowCancel });
  syncControlButtons();
  showTypingIndicator();
  receivedStateUpdate = false;

  let currentAgentMsg = null;
  let shouldAutoReturnSync = false;
  try {
    await sendChatMessage(sessionId, fullPayloadText, sec.id, { action, assets: referenceAssets, internalStart, internalStartMode, signal: activeChatAbortController?.signal }, {
      onProgress: (p) => {
        if (p && p.label) updateTypingIndicator(p.label);
      },
      onMessage: (data) => {
        removeTypingIndicator();
        if (!currentAgentMsg) {
          currentAgentMsg = { sender: 'agent', text: '', full: '' };
          chatHistories[sec.id].push(currentAgentMsg);
          streamingMsg = currentAgentMsg;
          renderChatMessages();
        }
        currentAgentMsg.full += data.text || '';
        if (!typeTimer) typeTick();
      },
      onStateUpdate: (stateData) => {
        applyStateUpdate(stateData, sec.id);
        if (action === 'validate' && stateData.last_validation) {
          lastValidation = stateData.last_validation;
        }
      },
      onDone: async () => {
        removeTypingIndicator();
        seenServerCount[sec.id] = undefined;
        await waitTyping();
        finishTyping();
        const wasCompleted = sectionStates[sec.id].status === 'completed';
        try {
          // Always reload: the agent may have completed this section and opened the next one.
          await refreshFeatureState();
        } catch (err) {
          console.warn('getFeature after chat failed:', err);
        }
        const lastAgentText = String(currentAgentMsg?.full || currentAgentMsg?.text || '');
        const pendingFollowUpChoices = extractAgentChoices(lastAgentText, {
          activeSection: sec.id,
          sectionCompleted: sectionStates[sec.id]?.status === 'completed',
          hasFailedValidation: lastValidation?.status === 'failed',
        });
        const hasPendingOqSyncError = /(?:Cảnh báo OQ-SYNC|chưa đồng bộ xong artifact liên quan|Không áp dụng được cập nhật)/i.test(lastAgentText);
        const sectionNotReady = sectionStates[sec.id]?.status === 'in_progress';
        if (
          !internalStart &&
          !action &&
          activeReturnToSecId &&
          activeReturnToSecId !== sec.id &&
          !pendingFollowUpChoices &&
          !hasPendingOqSyncError &&
          !sectionNotReady
        ) {
          const pairKey = `${sec.id}->${activeReturnToSecId}`;
          const nextCount = (crossReturnCountByPair[pairKey] || 0) + 1;
          crossReturnCountByPair[pairKey] = nextCount;
          delete pendingReturnToSecBySec[sec.id];
          if (nextCount <= 2) {
            shouldAutoReturnSync = true;
          } else {
            chatHistories[sec.id].push({
              sender: 'agent',
              text: '⚠️ Phát hiện chuyển qua lại giữa 2 section quá 2 lần — đã tạm dừng tự động quay về để tránh vòng lặp. Bạn có thể kiểm tra lại nội dung và tự chuyển tab khi sẵn sàng.',
            });
            renderChatMessages();
          }
        } else if (!activeReturnToSecId) {
          followAgentToNextSection(sec.id, wasCompleted);
        }
        if (action === 'validate') {
          try {
            if (!lastValidation || !lastValidation.agent_response) {
              await refreshFeatureState();
            }
          } catch (err) {
            console.warn('Could not refresh validation report:', err);
          }
          injectValidationReport(sec.id, currentAgentMsg);
          renderChatMessages();
          if (lastValidation && lastValidation.status === 'failed') {
            openValidationFixModal();
          }
        }
      },
      onCancelled: () => {
        if (internalStart) {
          internalStartTriggeredSections.delete(`${sessionId}:${sec.id}`);
          dismissedStarterSections.delete(`${sessionId || ''}:${sec.id}`);
        }
        removeTypingIndicator();
        finishTyping();
        chatHistories[sec.id].push({
          sender: 'agent',
          text: '⏹ Đã dừng lượt chat theo yêu cầu của bạn.',
        });
        renderChatMessages();
      },
      onError: async (err) => {
        removeTypingIndicator();
        finishTyping();
        // Snapshot before any refresh so a failed getFeature/wiki call cannot blank the thread.
        const preserved = (chatHistories[sec.id] || []).map((m) => ({ ...m }));
        // If connection dropped right after server finished generating, recover reply from history.
        try {
          const hist = await getChatHistory(sessionId, sec.id);
          const serverMsgs = (hist && hist.messages) || [];
          const serverLast = serverMsgs[serverMsgs.length - 1];
          if (serverLast && serverLast.sender === 'agent' && serverMsgs.length >= preserved.length) {
            await loadSectionHistory(sec.id, { refresh: true });
            await refreshFeatureState();
            renderChatMessages();
            return;
          }
        } catch {
          /* server unreachable — fall through to visible error with retry action */
        }
        if (internalStart) {
          internalStartTriggeredSections.delete(`${sessionId}:${sec.id}`);
          dismissedStarterSections.delete(`${sessionId || ''}:${sec.id}`);
        }
        const errMsg = {
          sender: 'agent',
          text: `⚠️ Lỗi kết nối: ${truncateChatError(err && err.message)}`,
          retryText: internalStart ? '' : fullPayloadText,
        };
        chatHistories[sec.id] = [...preserved, errMsg];
        renderChatMessages();
        try {
          await refreshFeatureState();
        } catch (refreshErr) {
          console.warn('Failed to refresh feature after chat error:', refreshErr);
        }
        // Re-assert transcript if anything in refresh cleared or replaced this section.
        if (!chatHistories[sec.id] || chatHistories[sec.id].length < preserved.length + 1) {
          chatHistories[sec.id] = [...preserved, errMsg];
        }
        renderChatMessages();
      },
    });
  } finally {
    activeChatAbortController = null;
    referenceAssets = [];
    setAttachLabel('Ảnh tham chiếu');
    isSending = false;
    // Renders during the turn (e.g. the error message) re-add the dots while isSending is true.
    if (!remotePending) removeTypingIndicator();
    setSendBusy(false);
    syncControlButtons();
    renderSectionActionBar();
    renderAgentChoiceCard();
    if (shouldAutoReturnSync && activeReturnToSecId) {
      const originIdx = SECTIONS.findIndex((s) => s.id === activeReturnToSecId);
      if (originIdx >= 0) {
        const originSec = SECTIONS[originIdx];
        const latestAgentMsg = [...messages].reverse().find((m) => m.sender === 'agent');
        const syncContext = stripAgentChoicesTag(latestAgentMsg?.text || '').trim().slice(0, 6000);
        const syncSummary = `Đã cập nhật xong ${sec.num} (${sec.title}) theo thống nhất. Hãy đồng bộ lại ${originSec.num} (${originSec.title}) cho khớp hoàn toàn với ${sec.num} mới.`;
        const fullSyncMsg = syncContext
          ? `${syncSummary}\n\n[Ngữ cảnh cần đồng bộ từ ${sec.num} (${sec.title})]:\n${syncContext}`
          : syncSummary;
        setTimeout(async () => {
          await selectSection(originIdx);
          chatInput.value = fullSyncMsg;
          void handleSendWithAction(null, { fromChoiceCard: true });
        }, 0);
      }
    }
  }
}

async function handleSend() {
  await handleSendWithAction(null);
}

/** Let the typewriter finish the streamed answer (bounded wait). */
function waitTyping() {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => (!typeTimer || Date.now() - started > 4000 ? resolve() : setTimeout(check, 60));
    check();
  });
}

/** When a Group 1 section just became complete, open the next one like the agent says. */
function followAgentToNextSection(sectionId, wasCompleted) {
  if (wasCompleted || sectionStates[sectionId]?.status !== 'completed') return;
  const next = TIER1_IDS[TIER1_IDS.indexOf(sectionId) + 1];
  const idx = SECTIONS.findIndex((s) => s.id === next);
  if (idx >= 0 && sectionStates[next]?.status !== 'locked' && idx !== activeSectionIndex) {
    void selectSection(idx);
  }
}

// ── Typing Indicator ─────────────────────────────────────────

let typingElapsedTimer = null;
let typingStartedAt = 0;

function formatElapsedSeconds(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}

function showTypingIndicator(label = 'Đang phân tích yêu cầu...', startedAtMs = 0) {
  const existing = chatStream.querySelector('.typing-row');
  if (existing) {
    updateTypingIndicator(label);
    return;
  }

  typingStartedAt = startedAtMs > 0 ? startedAtMs : Date.now();
  const row = document.createElement('div');
  row.className = 'message-row typing-row animate-fadeIn';
  row.innerHTML = `
    <div class="avatar agent">BA</div>
    <div class="bubble typing-indicator">
      <div class="typing-dots">
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
      </div>
      <span class="typing-status-text"></span>
      <span class="typing-elapsed">0s</span>
    </div>
  `;
  row.querySelector('.typing-status-text').textContent = label;
  const initialElapsedEl = row.querySelector('.typing-elapsed');
  if (initialElapsedEl) {
    initialElapsedEl.textContent = formatElapsedSeconds(Date.now() - typingStartedAt);
  }
  chatStream.appendChild(row);
  scrollChatToBottom(false);

  if (typingElapsedTimer) clearInterval(typingElapsedTimer);
  typingElapsedTimer = setInterval(() => {
    const elapsedEl = chatStream.querySelector('.typing-row .typing-elapsed');
    if (!elapsedEl) {
      clearInterval(typingElapsedTimer);
      typingElapsedTimer = null;
      return;
    }
    elapsedEl.textContent = formatElapsedSeconds(Date.now() - typingStartedAt);
  }, 1000);
}

function updateTypingIndicator(label) {
  const row = chatStream.querySelector('.typing-row');
  if (!row) {
    showTypingIndicator(label);
    return;
  }
  const statusEl = row.querySelector('.typing-status-text');
  if (statusEl && label) statusEl.textContent = label;
  scrollChatToBottom(false);
}

function removeTypingIndicator() {
  if (typingElapsedTimer) {
    clearInterval(typingElapsedTimer);
    typingElapsedTimer = null;
  }
  const el = chatStream.querySelector('.typing-row');
  if (el) el.remove();
}

// ── Boot ─────────────────────────────────────────────────────
// The platform journey asks the embedded page to show a section (its step strip).
window.addEventListener('message', (event) => {
  if (event.origin !== window.location.origin) return;
  if (event.data?.type !== 'platform:select-section') return;
  const idx = SECTIONS.findIndex((sec) => sec.id === event.data.key);
  if (idx >= 0 && idx !== activeSectionIndex && sectionStates[SECTIONS[idx].id]?.status !== 'locked') {
    void selectSection(idx);
  }
});

init();
setInterval(() => void watchServerTurn(), 3000);
