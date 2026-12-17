/**
 * Pure Agent-driven choice-card parser (Antigravity-style).
 * Only renders a choice card when the agent explicitly emits <!-- AGENT_CHOICES_JSON:... -->.
 */

const CHOICE_TAG_RE = /<!--\s*AGENT[\s_-]+CHOICES[\s_-]+JSON\s*:([\s\S]*?)-->/gi;
const FENCED_CHOICE_TAG_RE = /```(?:html|json)?\s*<!--\s*AGENT[\s_-]+CHOICES[\s_-]+JSON\s*:[\s\S]*?-->\s*```/gi;
const PARTIAL_CHOICE_TAG_RE = /(?:```(?:html|json)?\s*)?<!--\s*AGENT[\s_-]+CHOICES[\s_-]+JSON\s*:[\s\S]*$/i;

export function stripAgentChoicesTag(text) {
  return String(text || '')
    .replace(FENCED_CHOICE_TAG_RE, '')
    .replace(CHOICE_TAG_RE, '')
    .replace(PARTIAL_CHOICE_TAG_RE, '')
    .trim();
}

function cleanText(raw) {
  return String(raw || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}

function isSlug(raw) {
  const s = String(raw || '').trim();
  return Boolean(s) && !/\s/.test(s) && /^[a-z0-9_:-]+$/i.test(s);
}

function normalizeQuestionItem(item) {
  if (!item || !Array.isArray(item.options) || item.options.length < 2) return null;
  const options = item.options
    .map((opt) => {
      if (typeof opt === 'string') {
        const label = cleanText(opt);
        return { label, value: label, recommended: false };
      }
      const label = cleanText(opt.label || opt.value || '');
      const rawValue = String(opt.value || '').trim();
      const value =
        !rawValue || isSlug(rawValue) || (label.length > rawValue.length && rawValue.split(/\s+/).length < 2)
          ? label
          : rawValue;
      return {
        label,
        value,
        recommended: Boolean(opt.recommended),
        targetSection: String(opt.target_section || opt.targetSection || '').trim().toLowerCase(),
      };
    })
    .filter((opt) => opt.label && opt.value)
    .slice(0, 6);

  if (options.length < 2) return null;
  return {
    question: cleanText(item.question || 'Chọn phương án bạn muốn thực hiện'),
    multi: Boolean(item.multi ?? item.is_multi_select),
    kind: String(item.kind || '').trim().toLowerCase(),
    section: String(item.section || '').trim().toLowerCase(),
    options,
  };
}

const ALLOWED_CHOICE_KINDS = new Set(['clarify_field', 'confirm_update']);
const CROSS_SECTION_REFS = [
  ['feature_definition', /(?:cập nhật|đồng bộ|sửa|bổ sung|chỉnh)\b[^.?!]{0,80}\b(?:feature\s*definition|sec[-\s]?0?1|định nghĩa tính năng)\b/i],
  ['business_rules', /(?:cập nhật|đồng bộ|sửa|bổ sung|chỉnh)\b[^.?!]{0,80}\b(?:business\s*rules?|sec[-\s]?0?2|quy tắc nghiệp vụ)\b/i],
  ['workflow', /(?:cập nhật|đồng bộ|sửa|bổ sung|chỉnh)\b[^.?!]{0,80}\b(?:workflow|sec[-\s]?0?3|quy trình luồng)\b/i],
  ['use_cases', /(?:cập nhật|đồng bộ|sửa|bổ sung|chỉnh)\b[^.?!]{0,80}\b(?:user\s*stor(?:y|ies)|use\s*cases?|sec[-\s]?0?4)\b/i],
];

const COMPARISON_CUE_RE = /\b(?:khớp(?:\s+với)?|theo|từ|so\s+với|như)\b/i;

export function resolveOptionTargetSection(opt, activeSection) {
  const current = String(activeSection || '').trim().toLowerCase();
  const explicit = String(opt?.targetSection || opt?.target_section || '').trim().toLowerCase();
  if (explicit && explicit !== current) return explicit;
  const text = `${opt?.label || ''} ${opt?.value || ''}`;
  for (const [secId, re] of CROSS_SECTION_REFS) {
    if (secId === current) continue;
    const match = text.match(re);
    if (match && !COMPARISON_CUE_RE.test(match[0])) return secId;
  }
  return '';
}

const NEXT_SECTION_NAV_RE = /(?:chuyển(?:\s+(?:sang|qua|tiếp))?\s+(?:phần|bước|mục|sec(?:tion)?)\s+(?:tiếp\s+theo|kế\s+tiếp)|(?:sang|tới|đến)\s+(?:phần|bước|mục)\s+(?:tiếp\s+theo|kế\s+tiếp))/i;

export function isNextSectionNavigationChoice(text) {
  return NEXT_SECTION_NAV_RE.test(String(text || '').trim());
}

const FORBIDDEN_CHOICE_TOPIC_RE = /(\boq(?:-\d+)?\b|open\s*questions?|câu hỏi tồn đọng|câu\s+hỏi\s+mở|\bvalidate\b|export|xuất tài liệu|preview\s*bpmn|sơ đồ bpmn|chuyển sang section|sang sec-|sang\s+user\s*stor(?:y|ies)|sinh\s+danh\s+sách\s+user\s*stor(?:y|ies)|chuyển(?:\s+(?:sang|qua))?\s+(?:phần|bước|mục)\s+(?:tiếp\s+theo|kế\s+tiếp))/i;

function isForbiddenChoiceItem(item, context = {}) {
  if (!item) return true;
  const { activeSection = '', sectionCompleted = false, hasFailedValidation = false } = context;
  if (item.kind && !ALLOWED_CHOICE_KINDS.has(item.kind)) return true;
  if (item.section && activeSection && item.section !== String(activeSection).trim().toLowerCase()) {
    return true;
  }
  const opts = Array.isArray(item.options) ? item.options : [];
  const isArtifactUpdateProposal =
    !item.kind && opts.length > 0 && opts.some((o) => isUpdateChoice(o?.label) || isUpdateChoice(o?.value));
  if (sectionCompleted && !hasFailedValidation && item.kind !== 'confirm_update' && !isArtifactUpdateProposal) {
    return true;
  }
  if (FORBIDDEN_CHOICE_TOPIC_RE.test(String(item.question || ''))) return true;
  if (
    opts.length > 0 &&
    opts.every((o) => FORBIDDEN_CHOICE_TOPIC_RE.test(`${o?.label || ''} ${o?.value || ''}`))
  ) {
    return true;
  }
  return false;
}

export function extractAgentChoices(text, context = {}) {
  const raw = String(text || '');
  if (!raw.trim()) return null;

  for (const match of raw.matchAll(CHOICE_TAG_RE)) {
    try {
      const parsed = JSON.parse(match[1]);
      const rootKind = String(parsed?.kind || '').trim().toLowerCase();
      const rootSection = String(parsed?.section || '').trim().toLowerCase();
      const rawItems = Array.isArray(parsed?.questions) ? parsed.questions : [parsed];
      const questions = rawItems
        .map((rawItem) => {
          const norm = normalizeQuestionItem(rawItem);
          if (!norm) return null;
          if (!norm.kind && rootKind) norm.kind = rootKind;
          if (!norm.section && rootSection) norm.section = rootSection;
          return norm;
        })
        .filter((item) => item && !isForbiddenChoiceItem(item, context))
        .slice(0, 4);
      if (questions.length > 0) {
        return {
          questions,
          signature: questions.map((q) => q.question).join(' | '),
          question: questions[0].question,
          multi: questions[0].multi,
          options: questions[0].options,
        };
      }
    } catch {
      /* ignore malformed JSON tag */
    }
  }

  return null;
}

const PROCEDURAL_QUESTION_RE = /(chạy\s+validate|xác nhận\s+.*validate|preview\s*bpmn|xem\s+.*bpmn|chuyển\s+sang\s+sec|xuất\s+tài\s+liệu|bàn\s+giao\s+designer)/i;
const OPEN_QUESTION_CHOICE_RE = /(open\s*question|\boq[-\s]?\d+\b|câu\s+hỏi\s+tồn\s+đọng|chốt\s+oq)/i;
const BUSINESS_SIGNAL_RE = /(quy tắc|actor|tác nhân|luồng|điều kiện|xử lý|trạng thái|nghiệp vụ|phạm vi|mục tiêu|tiêu chí|hạn mức|thời gian|lỗi|khóa|hết hạn)/i;

export function isProceduralChoicePrompt(batch, fullMsgText = '') {
  const questions = Array.isArray(batch?.questions) ? batch.questions : [];
  if (!questions.length) return false;
  const msgBody = stripAgentChoicesTag(fullMsgText);
  const oqMatch = msgBody.match(/(?:Open\s+Questions\s*\(OQ\)|(?:^|\n)\s*\d+\.\s*OQ-\d+)/i);
  const oqSectionText = oqMatch && typeof oqMatch.index === 'number' ? msgBody.slice(oqMatch.index) : '';
  return questions.every((q) => {
    const text = String(q?.question || '');
    const optText = (q?.options || []).map((o) => `${o.label} ${o.value}`).join(' ');
    const looksProcedural = PROCEDURAL_QUESTION_RE.test(text) || PROCEDURAL_QUESTION_RE.test(optText);
    const looksOpenQuestion = OPEN_QUESTION_CHOICE_RE.test(text);
    const hasBusinessDecision = BUSINESS_SIGNAL_RE.test(text);
    const matchesOqSection = Boolean(
      oqSectionText &&
      text.length >= 12 &&
      oqSectionText.toLowerCase().includes(text.slice(0, 28).toLowerCase())
    );
    return (looksProcedural && !hasBusinessDecision) || looksOpenQuestion || matchesOqSection;
  });
}

export function formatChoiceSubmission(selectedValues, customText) {
  const parts = selectedValues.map((v) => String(v || '').trim()).filter(Boolean);
  const custom = String(customText || '').trim();
  if (custom) parts.push(custom);
  if (parts.length <= 1) return parts[0] || '';
  return `Tôi chọn các phương án sau:\n${parts.map((p) => `- ${p}`).join('\n')}`;
}

export function formatBatchSubmission(questions, answersByIdx) {
  if (!Array.isArray(questions) || questions.length <= 1) {
    const ans = answersByIdx?.[0] || {};
    return formatChoiceSubmission(
      Array.from(ans.selected || []),
      ans.useCustom ? ans.customText : '',
    );
  }
  const lines = [];
  questions.forEach((q, idx) => {
    const ans = answersByIdx?.[idx];
    if (!ans) return;
    const parts = Array.from(ans.selected || []).map((v) => String(v || '').trim()).filter(Boolean);
    const custom = ans.useCustom ? String(ans.customText || '').trim() : '';
    if (custom) parts.push(custom);
    if (parts.length > 0) {
      lines.push(`${idx + 1}. ${q.question}: ${parts.join('; ')}`);
    }
  });
  if (!lines.length) return '';
  if (lines.length === 1) return lines[0].replace(/^\d+\.\s*/, '');
  return `Tôi chốt các phương án sau:\n${lines.join('\n')}`;
}

const SKIP_ACTOR_RE = /(bỏ qua|giữ nguyên|tự làm|tự chỉnh sửa|để agent)/i;
const UPDATE_ACTION_RE = /(cập nhật|bổ sung|thêm\b|chỉnh sửa|sửa\b|thay đổi|tạo mới|viết lại|điều chỉnh|chuẩn hóa|chuyển đổi|ánh xạ|khắc phục|update|edit|add\b)/i;

export function isUpdateChoice(text) {
  const value = String(text || '').trim();
  if (!value || SKIP_ACTOR_RE.test(value)) return false;
  return UPDATE_ACTION_RE.test(value);
}

const FIX_LIST_CUE_RE = /(?:lỗi\s+(?:cần\s+sửa|hiện\s+tại)|cần\s+(?:sửa|khắc\s+phục|xử\s+lý|điều\s+chỉnh|hoàn\s+thiện)|vấn\s+đề\s+sau)/i;
const SUGGESTION_CUE_RE = /(gợi ý|còn thiếu|cần xem xét|cần bổ sung|nên bổ sung|đề xuất|khuyến nghị|thiếu sót)/i;
const COMPLETED_ACTION_CUE_RE = /(tôi đã\s+(?:rà soát|thực hiện|cập nhật|bổ sung|sửa|hoàn tất|chỉnh sửa|thêm)|đã thực hiện các cập nhật|dưới đây là nội dung\s+.*đã được cập nhật|các cập nhật đã thực hiện)/i;
const DETERMINISTIC_SPLIT_RE = /\n?\*\*Deterministic\b[\s\S]*?\bpackage review:\*\*/i;

/**
 * Fallback: when the agent lists fix/suggestion items or the section still has failed flags
 * without emitting AGENT_CHOICES_JSON, build a multi-select Choice Card so the user can
 * pick items and choose "Để Agent tự làm" vs "Để tôi tự làm".
 */
export function extractFeedbackFixChoices(lastMsgText, secFlags = [], rawFlagValues = {}, activeSectionId = '', sectionStatus = '') {
  const fullText = stripAgentChoicesTag(lastMsgText);
  const options = [];
  const seenLabels = new Set();
  let usedFix = false;
  let usedSuggest = false;

  const pushOption = (rawTitle, rawDetail, mode) => {
    const title = cleanText(rawTitle).replace(/`+/g, '').replace(/[:.—–-]+$/, '').slice(0, 72);
    const detail = cleanText(rawDetail).replace(/`+/g, '').slice(0, 220);
    if (!title) return;
    const key = title.toLowerCase();
    if (seenLabels.has(key)) return;
    seenLabels.add(key);
    const prefix = mode === 'suggest' ? 'Bổ sung' : 'Sửa';
    if (mode === 'suggest') usedSuggest = true;
    else usedFix = true;
    options.push({
      label: title,
      value: detail && detail !== title ? `${prefix} ${title}: ${detail}` : `${prefix} ${title}`,
      recommended: true,
    });
  };

  let text = fullText;
  const detMatch = fullText.match(DETERMINISTIC_SPLIT_RE);
  if (detMatch && typeof detMatch.index === 'number') {
    const prosePart = fullText.slice(0, detMatch.index).trim();
    const detPart = fullText.slice(detMatch.index);
    if (/Required checks remain/i.test(detPart)) {
      const detLines = detPart.split('\n');
      let inRequired = false;
      for (const line of detLines) {
        const trimmed = line.trim();
        if (/^Required checks remain/i.test(trimmed)) {
          inRequired = true;
          continue;
        }
        if (/^Warnings:/i.test(trimmed)) {
          inRequired = false;
          continue;
        }
        if (!inRequired) continue;
        const m = trimmed.match(/^-\s+\*\*([^*]+)\*\*\s*(.*)$/);
        if (!m) continue;
        const rawHead = cleanText(m[1]).replace(/[:.]+$/, '');
        const rawDetail = cleanText(m[2]);
        // Skip downstream IMPACT-REVIEW items (they belong to downstream sections, not the active section).
        if (/^IMPACT-REVIEW\b/i.test(rawHead) && activeSectionId && !rawDetail.toLowerCase().includes(activeSectionId.toLowerCase())) {
          continue;
        }
        pushOption(rawHead, rawDetail, 'fix');
        if (options.length >= 6) break;
      }
      text = '';
    } else if (/No blocking package findings were detected/i.test(detPart) && COMPLETED_ACTION_CUE_RE.test(prosePart)) {
      text = '';
    } else {
      text = prosePart;
    }
  }

  const hasAnyFailFlag = Boolean(
    rawFlagValues &&
    typeof rawFlagValues === 'object' &&
    Object.values(rawFlagValues).some((raw) => {
      const st = String(typeof raw === 'object' && raw ? raw.status : raw || '').toUpperCase();
      return st === 'FAIL' || st === 'NOT_YET_REASONABLE';
    })
  );
  const TRIVIAL_EMPTY_PASS_IDS = new Set(['FD-F5', 'BR-F4', 'UC-F5']);
  const hasSubstantivePass = Boolean(
    rawFlagValues &&
    typeof rawFlagValues === 'object' &&
    Object.entries(rawFlagValues).some(
      ([fid, raw]) =>
        !TRIVIAL_EMPTY_PASS_IDS.has(String(fid).replace(/_/g, '-').toUpperCase()) &&
        String(typeof raw === 'object' && raw ? raw.status : raw || '').toUpperCase() === 'PASS',
    )
  );

  const hasExplicitReviewCue = Boolean(
    hasAnyFailFlag ||
    /Required checks remain/i.test(fullText) ||
    FIX_LIST_CUE_RE.test(text) ||
    sectionStatus === 'needs_review',
  );

  if (options.length === 0 && text && hasExplicitReviewCue) {
    const lines = text.split('\n');
    let captureMode = null;
    for (const line of lines) {
      const trimmed = line.trim();
      const isHeading = /^#{1,4}\s+/.test(trimmed) || /^\*\*\d+[.)]\s+/.test(trimmed);
      const isBullet = /^\s*[-*•]\s+/.test(line);
      if (COMPLETED_ACTION_CUE_RE.test(trimmed)) {
        // The prose before this line was explaining what the agent already fixed in this turn.
        if (captureMode === 'fix') {
          options.length = 0;
          seenLabels.clear();
          usedFix = false;
        }
        captureMode = null;
        continue;
      }
      if (!isBullet && FIX_LIST_CUE_RE.test(trimmed)) {
        captureMode = 'fix';
        continue;
      }
      if (!isBullet && SUGGESTION_CUE_RE.test(trimmed)) {
        captureMode = 'suggest';
        continue;
      }
      if (isHeading) {
        captureMode = null;
        continue;
      }
      if (!captureMode) continue;

      const bulletMatch = line.match(/^\s*[-*•]\s+\*\*([^*]+)\*\*\s*:?\s*(.*)$/);
      if (bulletMatch) {
        pushOption(bulletMatch[1], bulletMatch[2], captureMode);
        if (options.length >= 6) break;
        continue;
      }

      const numMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (numMatch) {
        const body = numMatch[1].trim();
        const boldMatch = body.match(/^\*\*([^*]+)\*\*\s*:?\s*(.*)$/);
        if (boldMatch || captureMode === 'fix') {
          const rawTitle = boldMatch ? boldMatch[1] : body.split(/[:.—–-]/)[0];
          const rawDetail = boldMatch ? boldMatch[2] : body;
          pushOption(rawTitle, rawDetail, captureMode);
          if (options.length >= 6) break;
        }
      }
    }
  }

  if (options.length === 0 && hasAnyFailFlag && text && FIX_LIST_CUE_RE.test(text) && !COMPLETED_ACTION_CUE_RE.test(text)) {
    const lines = text.split('\n');
    for (const line of lines) {
      const m = line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (!m) continue;
      const body = m[1].trim();
      const boldMatch = body.match(/^\*\*([^*]+)\*\*\s*:?\s*(.*)$/);
      const rawTitle = boldMatch ? boldMatch[1] : body.split(/[:.—–-]/)[0];
      const rawDetail = boldMatch ? boldMatch[2] : body;
      pushOption(rawTitle, rawDetail, 'fix');
      if (options.length >= 6) break;
    }
  }

  if (options.length === 0 && hasExplicitReviewCue && Array.isArray(secFlags) && rawFlagValues && typeof rawFlagValues === 'object') {
    for (const flag of secFlags) {
      const raw = rawFlagValues[flag.id];
      const status = String(typeof raw === 'object' && raw ? raw.status : raw || '').toUpperCase();
      const isFail = status === 'FAIL' || status === 'NOT_YET_REASONABLE';
      const isMissingBlockerAfterInput = hasSubstantivePass && status === 'MISSING_VALUE' && flag.severity === 'blocker';
      if (!isFail && !isMissingBlockerAfterInput) continue;
      const detail = cleanText(typeof raw === 'object' && raw ? raw.detail : '').replace(/`+/g, '').slice(0, 220);
      const label = cleanText(flag.label || flag.id);
      const key = label.toLowerCase();
      if (!label || seenLabels.has(key)) continue;
      seenLabels.add(key);
      if (isMissingBlockerAfterInput && !isFail) usedSuggest = true;
      else usedFix = true;
      const prefix = isMissingBlockerAfterInput && !isFail ? 'Bổ sung' : 'Sửa lỗi';
      options.push({
        label,
        value: detail ? `${prefix} ${label}: ${detail}` : `${prefix} ${label}`,
        recommended: true,
      });
      if (options.length >= 6) break;
    }
  }

  if (options.length === 0) return null;
  const isSuggestOnly = usedSuggest && !usedFix;
  const q = {
    question: isSuggestOnly ? 'Chọn các mục bạn muốn bổ sung / cập nhật' : 'Chọn các mục bạn muốn sửa',
    multi: true,
    options,
  };
  return {
    isFallbackFix: true,
    questions: [q],
    signature: `${isSuggestOnly ? 'suggest' : 'fix'}:${options.map((o) => o.label).join('|')}`,
    question: q.question,
    multi: true,
    options: q.options,
  };
}

const LOCAL_DISMISS_RE = /(?:để tôi tự|tôi sẽ tự|tôi tự\s+(?:làm|sửa|chỉnh|kiểm tra|xem|cập nhật|bổ sung)|tôi\s+(?:muốn|sẽ)\s+tự\s+mô\s+tả|chưa\s+lưu\s+vội|không,\s*tôi\s+(?:sẽ\s+)?tự|không,\s*để\s+tôi\s+tự|^(?:không|không cần|thôi)\b|không cần\s+(?:sửa|làm|cập nhật|bổ sung|thêm|chỉnh|agent)\b)/i;

export function isLocalDismissChoice(text) {
  return LOCAL_DISMISS_RE.test(String(text || '').trim());
}
