import { chartVersion, playableMatch, sameChartVersion, versionLabel } from './chart-identity.js';
import { betterPlay, deletePlay, deletePlays, exportPlays, listPlays, listPlaySummaries, onHistoryChange, restorePendingPlays } from './play-history.js';
import { phiNotice, showPhiDialog } from './dialog.js';

const OPENED_HISTORY = 'simphi-opened-play-history';
const date = value => new Date(value).toLocaleString('zh-CN', { hour12: false });
const score = value => String(value).padStart(7, '0');
const percent = value => `${(value * 100).toFixed(2)}%`;
const grade = play => `${score(play.score)} · ${percent(play.accuracy)} · ${play.rating}`;

function button(text, action) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'select-btn';
  element.textContent = text;
  element.addEventListener('click', action);
  return element;
}

function line(text, className) {
  const element = document.createElement('p');
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function showPlay(play) {
  const { chart, judgments: j, modifiers: m } = play;
  const mirror = ['关闭', '水平', '垂直', '水平和垂直'][m.mirror] ?? m.mirror;
  return phiNotice(`${chart.name}${chart.level ? ` · ${chart.level}` : ''}`, [
    `${grade(play)} · ${play.completed ? '已完成' : '生命值耗尽'}${play.fullCombo ? ' · 全连' : ''}`,
    `开始：${date(play.startedAt)}\n结束：${date(play.endedAt)} · ${(play.durationMs / 1000).toFixed(1)} 秒（不含暂停）`,
    `最大连击：${play.maxCombo} / ${play.noteCount}`,
    `Perfect ${j.perfect} · Good ${j.good} · Bad ${j.bad} · Miss ${j.miss}`,
    `原始判定（0–7）：${j.noteRank.join(' / ')}`,
    `平均偏移：${j.averageOffsetMs == null ? '—' : `${j.averageOffsetMs.toFixed(2)} ms`}（${j.numDisp} 次采样，累计 ${(j.cumDisp * 1000).toFixed(2)} ms）`,
    `模式：${describeMode(play)} · ${m.speed.toFixed(2)}x · 镜像：${mirror} · 校准偏移：${m.offsetMs} ms`,
    ...(m.dynamicScore ? [`计分音符数：${play.scoreNoteCount ?? '—'}`] : []),
    `来源：${chart.sources.map(source => `${source.provider}${source.id == null ? '' : ` #${source.id}`}`).join(' / ') || '本地 / 未标注'}\n版本：${versionLabel(chart)}\n谱面：${chart.path}`,
  ].join('\n'));
}

function describeMode({ modifiers: m, countsTowardsBest }) {
  return [m.autoPlay ? '自动' : '手动', m.dynamicScore && '动态分数', m.gauge && '收集条', m.reversed && '反转',
    !countsTowardsBest && '不计入最佳'].filter(Boolean).join(' · ');
}

async function confirmDelete(title, message, action) {
  if (await showPhiDialog({ title, message, choices: [['delete', '删除记录']] }) !== 'delete') return;
  try {
    await action();
  } catch (error) {
    await phiNotice('删除游玩记录失败', error.message || String(error));
  }
}

function csvCell(value) {
  let text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (typeof value === 'string' && /^(\s*[=+@-]|[\t\r\n])/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

async function downloadHistory(format) {
  try {
    const entries = (await exportPlays()).map(({ chartKey, ...play }) => play);
    if (!entries.length) return await phiNotice('导出游玩记录', '暂无可导出的游玩记录。');
    const headings = ['schemaVersion', 'id', 'startedAt', 'endedAt', 'durationMs', 'name', 'level', 'path', 'libraryKey', 'sources',
      'version', 'fingerprint', 'signature', 'packageDigest', 'score', 'accuracy', 'rating', 'maxCombo', 'noteCount', 'scoreNoteCount',
      'completed', 'fullCombo', 'countsTowardsBest', 'perfect', 'good', 'bad', 'miss', 'noteRank', 'cumDisp', 'numDisp', 'averageOffsetMs', 'modifiers'];
    const rows = format === 'csv' ? [headings.join(','), ...entries.map(play => {
      const fields = { ...play, ...play.chart, ...play.judgments, version: chartVersion(play.chart),
        startedAt: new Date(play.startedAt).toISOString(), endedAt: new Date(play.endedAt).toISOString() };
      return headings.map(key => csvCell(fields[key])).join(',');
    })] : null;
    const blob = new Blob([rows ? '\ufeff' + rows.join('\r\n') : JSON.stringify({ schemaVersion: 1, records: entries }, null, 2)],
      { type: rows ? 'text/csv;charset=utf-8' : 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `phi-play-history-${new Date().toISOString().slice(0, 10)}.${format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    await phiNotice('导出游玩记录失败', error.message || String(error));
  }
}

export function createPlayHistoryView(render) {
  const status = document.getElementById('local-history-status');
  const clear = document.getElementById('clear-play-history');
  const panel = document.createElement('section');
  panel.className = 'play-history-panel';
  panel.id = 'chart-play-history';
  panel.setAttribute('aria-label', '谱面游玩记录');
  let summaries = [];
  let opened;
  try {
    const id = sessionStorage.getItem(OPENED_HISTORY);
    if (id) opened = { id };
  } catch { /* The panel still works without restoring its state on reload. */ }
  let toggle;
  let pageRequest = 0;
  let refreshRequest = 0;

  async function refresh() {
    const request = ++refreshRequest;
    try {
      const records = await listPlaySummaries();
      if (request !== refreshRequest) return;
      summaries = records;
      clear.disabled = !summaries.length;
      render();
    } catch (error) {
      if (request === refreshRequest) status.textContent = `无法读取游玩记录：${error.message || error}`;
    }
  }

  async function showPage(chart, keys, before, append = false) {
    const request = ++pageRequest;
    if (!append) panel.replaceChildren(line('正在读取游玩记录…'));
    try {
      const { records, next } = await listPlays(keys, before);
      if (request !== pageRequest) return;
      if (append) panel.querySelector('.play-history-more')?.remove();
      else {
        const heading = document.createElement('h4');
        heading.textContent = `${chart.name}${chart.level ? ` · ${chart.level}` : ''} · 游玩记录`;
        panel.replaceChildren(heading, button('删除此谱面记录', () => confirmDelete('删除此谱面记录',
          `删除“${chart.name}”的所有游玩记录（含不同版本）？`, () => deletePlays(keys))));
      }
      for (const [index, play] of records.entries()) {
        const previous = records[index + 1];
        const comparable = previous && play.countsTowardsBest && previous.countsTowardsBest && sameChartVersion(play.chart, previous.chart);
        const delta = comparable ? ` · 较上局 ${play.score - previous.score > 0 ? '+' : ''}${play.score - previous.score}` : '';
        const row = document.createElement('div');
        row.className = 'play-history-entry';
        row.append(line(`${date(play.endedAt)} · ${grade(play)}${delta}`),
          line(`${versionLabel(play.chart)} · ${describeMode(play)}${play.fullCombo ? ' · 全连' : ''}${play.completed ? '' : ' · 生命值耗尽'}`, 'chart-item-meta'),
          button('单局详情', () => showPlay(play)),
          button('删除本局', () => confirmDelete('删除本局记录', `删除 ${date(play.endedAt)} 的游玩记录？`, () => deletePlay(play.id))));
        panel.append(row);
      }
      if (next) {
        const more = button('加载更早记录', () => {
          more.disabled = true;
          void showPage(chart, keys, next, true);
        });
        more.classList.add('play-history-more');
        panel.append(more);
      }
    } catch (error) {
      if (request !== pageRequest) return;
      const more = panel.querySelector('.play-history-more');
      if (more) more.disabled = false;
      panel.append(line(`无法读取游玩记录：${error.message || error}`));
    }
  }

  function close() {
    ++pageRequest;
    opened = undefined;
    toggle?.setAttribute('aria-expanded', 'false');
    toggle = undefined;
    panel.remove();
    try { sessionStorage.removeItem(OPENED_HISTORY); } catch { /* The panel is already closed. */ }
  }

  function decorate(header, chart, matches, id, orphan = false) {
    const row = header.parentElement;
    const summary = document.createElement('span');
    summary.className = 'play-history-summary chart-item-meta';
    header.firstElementChild.after(summary);
    if (!matches.length) {
      summary.textContent = '暂无游玩记录';
      return;
    }
    const count = matches.reduce((total, item) => total + item.count, 0);
    const latest = matches.reduce((time, item) => Math.max(time, item.latest), 0);
    const activity = `${count} 次游玩 · 最近 ${date(latest)}`;
    summary.textContent = activity;
    if (!orphan) {
      let best;
      for (const item of matches) {
        if (sameChartVersion(chart, item.chart) && betterPlay(item.best, best)) best = item.best;
      }
      const bestLabel = best ? `最佳 ${grade(best)}（${versionLabel(chart)}）` : '此版本暂无个人最佳';
      summary.textContent = `${bestLabel} · ${activity}`;
    }
    const revision = JSON.stringify(matches.map(({ key, count, latest }) => [key, count, latest]));
    const keys = matches.map(match => match.key);
    const control = button('游玩记录', () => {
      if (opened?.id === id) return close();
      close();
      opened = { id, revision };
      try { sessionStorage.setItem(OPENED_HISTORY, id); } catch { /* The panel still opens. */ }
      toggle = control;
      control.setAttribute('aria-expanded', 'true');
      row.append(panel);
      void showPage(chart, keys);
    });
    control.setAttribute('aria-controls', panel.id);
    control.setAttribute('aria-expanded', String(opened?.id === id));
    header.append(control);
    if (opened?.id === id) {
      toggle = control;
      row.append(panel);
      if (opened.revision !== revision) {
        opened.revision = revision;
        void showPage(chart, keys);
      }
    }
  }

  for (const format of ['json', 'csv']) {
    document.getElementById(`export-play-${format}`).addEventListener('click', () => downloadHistory(format));
  }
  clear.addEventListener('click', () => confirmDelete('清空游玩记录', '删除此浏览器中的所有游玩记录，包括已删除谱面的记录？', () => deletePlays()));
  function showSaveError(detail) {
    status.textContent = `无法保存游玩记录：${detail}`;
  }
  window.addEventListener('simphi-history-error', ({ detail }) => showSaveError(detail));
  onHistoryChange(refresh);
  window.addEventListener('focus', refresh);
  void restorePendingPlays().catch(error => showSaveError(error.message || error));
  void refresh();

  return {
    decorate,
    matches(chart, siblings) {
      return summaries.filter(item => {
        const match = playableMatch(chart, item.chart);
        return match && !siblings.some(other => other !== chart && playableMatch(other, item.chart) >= match);
      });
    },
    orphanGroups(associated) {
      const groups = [];
      for (const item of summaries.filter(item => !associated.has(item.key)).sort((a, b) => b.latest - a.latest)) {
        const group = groups.find(group => group.every(other => playableMatch(other.chart, item.chart)));
        if (group) group.push(item);
        else groups.push([item]);
      }
      return groups;
    },
    afterRender() {
      if (toggle && !panel.isConnected) close();
    },
  };
}
