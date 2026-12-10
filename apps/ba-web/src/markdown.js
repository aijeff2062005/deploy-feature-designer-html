/**
 * Lightweight markdown → HTML for agent chat bubbles.
 * Supports: headings, **bold**, *italic*, ~~strike~~, `code`, ``` fences, links,
 * nested lists, tables, > quotes, --- rules, paragraphs. Input is escaped first.
 */

export function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text == null ? '' : String(text);
  return div.innerHTML;
}

const inline = (line) =>
  line
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>')
    .replace(/~~(.+?)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\(([^\s)]+)\)/g, (match, label, href) => {
      const scheme = href.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
      if (!scheme) return `<span class="md-link-ref">${label}</span>`;
      if (scheme === 'http' || scheme === 'https') {
        return `<a href="${href}" target="_blank" rel="noopener">${label}</a>`;
      }
      return match;
    });

const cells = (row) => row.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isTableRule = (row) => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(row.trim());

export function formatChatMarkdown(text) {
  if (!text) return '';
  const lines = escapeHtml(String(text)).replace(/\r\n/g, '\n').split('\n');
  const html = [];
  const listStack = [];

  const closeAllLists = () => {
    while (listStack.length) html.push(`</li></${listStack.pop().tag}>`);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      let nextLine = '';
      for (let j = i + 1; j < lines.length; j += 1) {
        if (lines[j].trim()) {
          nextLine = lines[j];
          break;
        }
      }
      const nextTrimmed = nextLine.trim();
      const nextIndent = (nextLine.match(/^ */) || [''])[0].length;
      const nextIsList = /^[-*•◦▪▸]\s+/.test(nextTrimmed) || /^\d+[.)]\s+/.test(nextTrimmed);
      if (listStack.length && nextIsList && nextIndent >= listStack[0].indent) {
        continue;
      }
      closeAllLists();
      continue;
    }

    if (trimmed.startsWith('```')) {
      closeAllLists();
      const body = [];
      for (i += 1; i < lines.length && !lines[i].trim().startsWith('```'); i += 1) body.push(lines[i]);
      html.push(`<pre class="md-pre"><code>${body.join('\n')}</code></pre>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      closeAllLists();
      html.push('<hr class="md-hr">');
      continue;
    }

    if (trimmed.startsWith('|') && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      closeAllLists();
      const head = cells(trimmed).map((c) => `<th>${inline(c)}</th>`).join('');
      const rows = [];
      for (i += 2; i < lines.length && lines[i].trim().startsWith('|'); i += 1) {
        rows.push(`<tr>${cells(lines[i].trim()).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`);
      }
      i -= 1;
      html.push(`<div class="md-table"><table><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
      continue;
    }

    const quote = trimmed.match(/^&gt;\s?(.*)$/);
    if (quote) {
      closeAllLists();
      html.push(`<blockquote class="md-quote">${inline(quote[1])}</blockquote>`);
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      closeAllLists();
      const level = Math.min(heading[1].length + 2, 6);
      html.push(`<h${level} class="md-h">${inline(heading[2])}</h${level}>`);
      continue;
    }

    const indent = (line.match(/^ */) || [''])[0].length;
    const ulMatch = trimmed.match(/^[-*•◦▪▸]\s+(.+)$/);
    const olMatch = trimmed.match(/^(\d+)[.)]\s+(.+)$/);
    if (ulMatch || olMatch) {
      const tag = ulMatch ? 'ul' : 'ol';
      const olStart = olMatch ? Number.parseInt(olMatch[1], 10) : 1;
      const content = inline(ulMatch ? ulMatch[1] : olMatch[2]);
      const openListTag = (t, startNum) => (t === 'ol' && Number.isFinite(startNum) && startNum > 1 ? `<ol start="${startNum}">` : `<${t}>`);
      while (listStack.length && listStack[listStack.length - 1].indent > indent) {
        html.push(`</li></${listStack.pop().tag}>`);
      }
      const top = listStack[listStack.length - 1];
      if (top && top.indent === indent && top.tag === tag) {
        html.push(`</li><li>${content}`);
      } else if (top && top.indent === indent) {
        listStack.pop();
        html.push(`</li></${top.tag}>${openListTag(tag, olStart)}<li>${content}`);
        listStack.push({ indent, tag });
      } else if (top && indent > top.indent) {
        html.push(`${openListTag(tag, olStart)}<li>${content}`);
        listStack.push({ indent, tag });
      } else {
        closeAllLists();
        html.push(`${openListTag(tag, olStart)}<li>${content}`);
        listStack.push({ indent, tag });
      }
      continue;
    }

    if (listStack.length) {
      html.push(`<br>${inline(trimmed)}`);
      continue;
    }
    html.push(`<p>${inline(trimmed)}</p>`);
  }

  closeAllLists();
  return html.join('');
}
