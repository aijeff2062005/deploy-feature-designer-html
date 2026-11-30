/**
 * Group BA validation findings (failed_checks & warnings) by section
 * in dependency order and build targeted fix prompts for the selected section.
 */

export function buildCrossSectionFixOptions(err, sections) {
  const indexById = new Map();
  sections.forEach((sec, idx) => indexById.set(sec.id, { sec, index: idx }));

  const targets = Array.isArray(err?.affected_sections)
    ? err.affected_sections.filter((id) => indexById.has(id))
    : [];

  if (targets.includes('business_rules') && targets.includes('workflow')) {
    const wfEntry = indexById.get('workflow');
    const brEntry = indexById.get('business_rules');
    return [
      {
        sectionId: 'workflow',
        sectionIndex: wfEntry.index,
        label: 'Gắn BR vào Workflow (SEC-03) — Đề xuất',
        primary: true,
        directive: 'Thêm bước hoặc gắn mã BR còn thiếu vào Workflow hiện tại (giữ nguyên các BR ở SEC-02).',
      },
      {
        sectionId: 'business_rules',
        sectionIndex: brEntry.index,
        label: 'Xóa BR thừa ở Business Rules (SEC-02)',
        primary: false,
        directive: 'Xóa các Business Rule không còn sử dụng nêu trong lỗi khỏi artifact bằng remove_ids.',
      },
    ];
  }

  return targets.map((secId, i) => {
    const entry = indexById.get(secId);
    const isLast = i === targets.length - 1;
    return {
      sectionId: secId,
      sectionIndex: entry.index,
      label: `Sửa ở ${entry.sec.num} (${entry.sec.title})${isLast ? ' — Đề xuất' : ''}`,
      primary: isLast,
      directive: '',
    };
  });
}

export function groupValidationFindings(lastValidation, sections) {
  const empty = {
    isFailed: false,
    failedCount: 0,
    warningCount: 0,
    bySection: new Map(),
    errorSections: [],
    crossSectionErrors: [],
    warningSections: [],
  };
  if (!lastValidation || typeof lastValidation !== 'object') return empty;

  const isFailed = String(lastValidation.status || '').toLowerCase() === 'failed';
  const failedChecks = Array.isArray(lastValidation.failed_checks) ? lastValidation.failed_checks : [];
  const warnings = Array.isArray(lastValidation.warnings) ? lastValidation.warnings : [];

  const bySection = new Map();
  sections.forEach((sec, idx) => {
    bySection.set(sec.id, { sec, index: idx, errors: [], warnings: [] });
  });

  const fallbackSecId = bySection.has('workflow') ? 'workflow' : (sections[0] && sections[0].id) || '';
  const crossSectionErrors = [];

  const resolveTargets = (item) => {
    const raw = Array.isArray(item.affected_sections) ? item.affected_sections.filter((id) => bySection.has(id)) : [];
    const deduped = Array.from(new Set(raw));
    if (!deduped.length && fallbackSecId) deduped.push(fallbackSecId);
    return deduped;
  };

  failedChecks.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const targets = resolveTargets(item);
    if (targets.length > 1) {
      crossSectionErrors.push({
        error: item,
        targets,
        options: buildCrossSectionFixOptions(item, sections),
      });
      return;
    }
    const bucket = bySection.get(targets[0]);
    if (bucket) bucket.errors.push(item);
  });

  warnings.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    resolveTargets(item).forEach((secId) => {
      const bucket = bySection.get(secId);
      if (bucket) bucket.warnings.push(item);
    });
  });

  const errorSections = Array.from(bySection.values()).filter((entry) => entry.errors.length > 0);
  const warningSections = Array.from(bySection.values()).filter((entry) => entry.warnings.length > 0);

  return {
    isFailed,
    failedCount: failedChecks.length,
    warningCount: warnings.length,
    bySection,
    errorSections,
    crossSectionErrors,
    warningSections,
  };
}

export function buildAgentFixPrompt(sec, errors, directive = '') {
  const lines = (errors || []).map((err, i) => {
    const id = err.check_id ? `[${err.check_id}] ` : '';
    const detail = String(err.detail || err.name || '').trim();
    const suggestion = directive ? '' : String(err.suggestion || '').trim();
    return `${i + 1}. ${id}${detail}${suggestion ? `\n   Gợi ý sửa: ${suggestion}` : ''}`;
  });
  const directiveBlock = directive ? `\nHướng xử lý đã chọn: ${directive}` : '';
  return (
    `Hãy sửa dứt điểm các lỗi Validation sau ở section ${sec.num} (${sec.title}) ` +
    `và cập nhật trực tiếp vào artifact:\n${lines.join('\n')}${directiveBlock}`
  );
}
