import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractAgentChoices,
  extractFeedbackFixChoices,
  isLocalDismissChoice,
  isProceduralChoicePrompt,
  resolveOptionTargetSection,
} from './agent-choices.js';

test('isLocalDismissChoice handles Chưa lưu vội and tự mô tả replies', () => {
  assert.equal(isLocalDismissChoice('Chưa lưu vội, tôi muốn chỉnh sửa thêm nội dung trước khi áp dụng.'), true);
  assert.equal(isLocalDismissChoice('Tôi sẽ tự mô tả lại Source Step và điểm đích.'), true);
  assert.equal(isLocalDismissChoice('Không, để tôi tự chỉnh sửa thêm trước khi áp dụng.'), true);
  assert.equal(isLocalDismissChoice('Đồng ý áp dụng bản đề xuất này.'), false);
});

test('extractFeedbackFixChoices avoids false positives on normal summaries and marks isFallbackFix on real errors', () => {
  const normalSummary = [
    'Tôi đã ghi nhận mục tiêu và đề xuất các ý tiếp theo:',
    '- **Actors**: Khách hàng, Nhân viên',
    '- **Scope In**: Đặt bàn, Chọn khu vực',
  ].join('\n');

  const noCardOnNormalSummary = extractFeedbackFixChoices(
    normalSummary,
    [
      { id: 'FD-F1', label: 'Goal', severity: 'blocker' },
      { id: 'FD-F3', label: 'Scope In', severity: 'blocker' },
    ],
    {
      'FD-F1': { status: 'PASS' },
      'FD-F3': { status: 'MISSING_VALUE' },
    },
    'feature_definition',
    'in_progress',
  );
  assert.equal(noCardOnNormalSummary, null);

  const reviewMsg = [
    '**Deterministic package review:**',
    'Required checks remain:',
    '- **V-02 Thiếu tham chiếu BR** Bổ sung BR-01 vào Step 2',
  ].join('\n');
  const fixBatch = extractFeedbackFixChoices(
    reviewMsg,
    [],
    { 'WF-F5': { status: 'FAIL', detail: 'Thiếu BR' } },
    'workflow',
    'in_progress',
  );
  assert.ok(fixBatch);
  assert.equal(fixBatch.isFallbackFix, true);
  assert.equal(fixBatch.options[0].label, 'V-02 Thiếu tham chiếu BR');
});

test('extractAgentChoices blocks OQ, câu hỏi mở, and sang User Stories topics', () => {
  const oqCard = '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"business_rules","question":"Chốt OQ còn tồn đọng?","multi":false,"options":[{"label":"Phương án 1: Giữ nguyên","value":"Giữ nguyên"},{"label":"Phương án 2: Sửa","value":"Sửa"}]} -->';
  assert.equal(extractAgentChoices(oqCard, { activeSection: 'business_rules' }), null);

  const openQCard = '<!-- AGENT_CHOICES_JSON:{"kind":"clarify_field","section":"business_rules","question":"Giải đáp câu hỏi mở này nhé?","multi":false,"options":[{"label":"Phương án 1: A","value":"Chọn A"},{"label":"Phương án 2: B","value":"Chọn B"}]} -->';
  assert.equal(extractAgentChoices(openQCard, { activeSection: 'business_rules' }), null);

  const jumpStoriesCard = '<!-- AGENT_CHOICES_JSON:{"kind":"confirm_update","section":"workflow","question":"Sang User Stories ngay chứ?","multi":false,"options":[{"label":"Sang User Stories","value":"Sang User Stories"},{"label":"Ở lại","value":"Ở lại"}]} -->';
  assert.equal(extractAgentChoices(jumpStoriesCard, { activeSection: 'workflow' }), null);
});

test('resolveOptionTargetSection ignores comparison phrases and preserves cross-section edits', () => {
  assert.equal(
    resolveOptionTargetSection(
      { label: 'Sửa bước 2 cho khớp với Actor ở Feature Definition', value: 'Sửa bước 2 cho khớp với Actor ở Feature Definition' },
      'workflow',
    ),
    '',
  );
  assert.equal(
    resolveOptionTargetSection(
      { label: 'Đồng bộ Actor ở Feature Definition', value: 'Cập nhật Actor ở Feature Definition' },
      'workflow',
    ),
    'feature_definition',
  );
});

test('isProceduralChoicePrompt stays domain-agnostic and detects Validate/BPMN prompts', () => {
  const proceduralBatch = {
    questions: [
      {
        question: 'Bạn muốn chạy Validate gói tài liệu ngay không?',
        options: [
          { label: 'Chạy Validate ngay', value: 'Chạy Validate' },
          { label: 'Để sau', value: 'Để sau' },
        ],
      },
    ],
  };
  assert.equal(isProceduralChoicePrompt(proceduralBatch), true);

  const businessBatch = {
    questions: [
      {
        question: 'Điều kiện hủy trước bao nhiêu giờ sẽ áp dụng?',
        options: [
          { label: 'Phương án 1: Trước 2 giờ', value: 'Áp dụng điều kiện hủy trước 2 giờ' },
          { label: 'Phương án 2: Trước 24 giờ', value: 'Áp dụng điều kiện hủy trước 24 giờ' },
        ],
      },
    ],
  };
  assert.equal(isProceduralChoicePrompt(businessBatch), false);
});
