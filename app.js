// 移動運用ログ（field-log）。山や公園の移動運用で、スマホの Chrome で交信を記録する。
// 記録はこの端末のブラウザーの中（localStorage）だけに保存し、ADIF で書き出す。外部へは何も送らない。
// IC-705 には Web Bluetooth（BLE。つなぎ方は ic705-bt/ と同じ）か USB（2026-12-18。ic705-usb/ と同じ）でつなぎ、周波数とモードを読むだけ。
'use strict';

const APP_VER = '2026-12-28-1'; // 変えたら sw.js の CACHE も同じ名前に変える
const STORE = 'fieldlog.v1';    // 記録を入れておく localStorage のキー

const $ = (id) => document.getElementById(id);
const p2 = (n) => String(n).padStart(2, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ===================== 記録（運用ごと） =====================
// db = { cur: 今の運用の id, acts: [運用…], form: { freq, mode } }
// 運用 = { id, created, info: { call, grid, sota, jcc, parks: [3つ] }, qsos: [交信…], changedAt, exportedAt }
// 交信 = { id, call, date: 'YYYYMMDD'(UTC), time: 'HHMMSS'(UTC), freq: 'MHz'（空のこともある）, band, mode, rstS, rstR, sota, pota, grid, comment }
let db = { cur: null, acts: [], form: { freq: '', mode: 'CW' } };

// 同じページをいくつかのタブ（インストール版とブラウザーなど）で開いても、ほかのタブの記録を消さないように、
// 記録を変える前に必ず syncDb() で保存の中身が変わっていないか見て、変わっていたら読み直す（2026-12-22 v-29）。
// syncDb() は db を入れ替えることがあるので、運用・交信は syncDb() のあとで探すこと。
let lastRaw = null;          // このタブが最後に読んだ・書いた保存の中身
let needRender = false;      // ほかのタブの変更を読み込んだが、まだ画面に出していない
let storeBlocked = false;    // 壊れた保存データを取っておけなかった（上書きしないように保存を止める）
function parseDb(raw) {
  try { const d = JSON.parse(raw); return d && Array.isArray(d.acts) ? d : null; } catch (e) { return null; }
}
function readStore() {
  try { return localStorage.getItem(STORE); } catch (e) { return null; }
}
// 読めない保存データは、上書きする前に別の名前（fieldlog.v1.broken-日時）で取っておく
function keepBroken(raw) {
  try {
    const had = Object.keys(localStorage).some((k) => k.startsWith(STORE + '.broken-') && localStorage.getItem(k) === raw);
    if (!had) localStorage.setItem(`${STORE}.broken-${Date.now()}`, raw);
    storeBlocked = false;
  } catch (e) { storeBlocked = true; }
  $('storeMsg').textContent = '保存してある記録を読めませんでした。' + (storeBlocked
    ? '元のデータを消さないように、保存を止めています。新しい交信は、このページを閉じる前に書き出してください。'
    : '元のデータは消さずに、このブラウザーの中に別に取ってあります。');
  $('storeMsg').hidden = false;
}
function loadDb() {
  const raw = readStore();
  if (!raw) return;
  lastRaw = raw;
  const d = parseDb(raw);
  if (d) db = Object.assign({ form: { freq: '', mode: 'CW' } }, d); else keepBroken(raw);
}
// ほかのタブが保存していたら読み直す。開いている運用と、入力中の周波数・モードはこのタブのものを残す
function syncDb() {
  const raw = readStore();
  if (!raw || raw === lastRaw) return;
  lastRaw = raw;
  const d = parseDb(raw);
  if (!d) { keepBroken(raw); return; }
  db = Object.assign(d, { cur: db.cur, form: db.form });
  if (db.cur && !curAct()) db.cur = null;
  needRender = true;
}
function saveDb() {
  try {
    if (storeBlocked) throw new Error('blocked');
    const raw = JSON.stringify(db);
    localStorage.setItem(STORE, raw);
    lastRaw = raw;
    return true;
  } catch (e) {
    showMsg('保存できませんでした。すぐに「この運用の交信」の「ADIF を書き出す」で書き出してください。', true);
    return false;
  }
}
const curAct = () => db.acts.find((a) => a.id === db.cur) || null;
function newAct(info) {
  syncDb();
  const a = {
    id: uid(), created: Date.now(),
    info: info || { call: '', grid: '', sota: '', jcc: '', parks: ['', '', ''] },
    qsos: [], changedAt: 0, exportedAt: 0,
  };
  db.acts.unshift(a);
  db.cur = a.id;
  saveDb();
  return a;
}
// ブラウザーが空き容量の都合で勝手に記録を消さないように頼む（Android の Chrome。断られても動く）
function askPersist() {
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* 無視 */ }
}

// ===================== 時刻・周波数・バンド =====================
function utcNow(d = new Date()) {
  return {
    date: `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}`,
    time: `${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}`,
  };
}
const fmtTime = (t) => (t ? `${t.slice(0, 2)}:${t.slice(2, 4)}` : '--:--');
const fmtDate = (d) => (d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : '');

// ADIF のバンド（MHz の範囲）
const BANDS = [
  ['2190m', 0.1357, 0.1378], ['630m', 0.472, 0.479], ['160m', 1.8, 2.0], ['80m', 3.5, 4.0], ['60m', 5.06, 5.45],
  ['40m', 7.0, 7.3], ['30m', 10.1, 10.15], ['20m', 14.0, 14.35], ['17m', 18.068, 18.168], ['15m', 21.0, 21.45],
  ['12m', 24.89, 24.99], ['10m', 28.0, 29.7], ['6m', 50, 54], ['2m', 144, 148], ['1.25m', 222, 225],
  ['70cm', 420, 450], ['23cm', 1240, 1300],
  ['13cm', 2300, 2450], ['9cm', 3300, 3500], ['6cm', 5650, 5925], ['3cm', 10000, 10500], ['1.25cm', 24000, 24250],
];
function bandOf(mhz) {
  const f = parseFloat(mhz);
  if (!(f > 0)) return '';
  const b = BANDS.find(([, lo, hi]) => f >= lo && f <= hi);
  return b ? b[0] : '';
}
// 入れた周波数を MHz の文字にそろえる（7003.5 のように kHz で入れても MHz にする）。小数は 3 桁以上、最後の 0 は消す
function mhzStr(mhz) {
  let s = mhz.toFixed(6);
  while (s.endsWith('0') && s.split('.')[1].length > 3) s = s.slice(0, -1);
  return s;
}
function freqNorm(text) {
  const t = String(text || '').trim().replace(',', '.');
  let f = parseFloat(t);
  if (!(f > 0)) return '';
  // 1000 以上はふつう kHz（7003.5 → 7.0035）。ただし kHz と見るとバンドに入らず、MHz と見れば入るもの（1295 → 23cm など）は MHz のまま
  if (f >= 1000 && (bandOf(f / 1000) || !bandOf(f))) f /= 1000;
  return mhzStr(f);
}

// モードごとの RST の初めの値（FT8・FT4 は空にしておく）
const RST_DEF = { CW: '599', RTTY: '599', SSB: '59', FM: '59', AM: '59', DSTAR: '59', FT8: '', FT4: '' };
// 全角の英数字・記号を半角に（2026-11-25 ユーザーの希望。メモ以外の欄。全角のまま ADIF に入ると、ほかのソフトで読めないおそれがある）。
// 日本語入力で出やすい「ー」「。」「、」も、それぞれ - . , にする（JP－0001・7。0035 など）
function toHalf(s) {
  return String(s || '')
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/　/g, ' ').replace(/[ー‐－−―]/g, '-').replace(/。/g, '.').replace(/、/g, ',');
}
const normCall = (s) => toHalf(s).trim().toUpperCase().replace(/\s+/g, '');
// コールサインらしい形か（英字と数字を両方含む 3 文字以上）。おかしくても記録はするが、一覧で赤く出す
const callOk = (c) => /^[A-Z0-9/]{3,}$/.test(c) && /[0-9]/.test(c) && /[A-Z]/.test(c);
const normRef = (s) => toHalf(s).trim().toUpperCase().replace(/\s+/g, '');
// 公園をいくつも入れる欄（自分の公園・相手の POTA。2026-12-05 ユーザーの希望）: カンマ（, 、）・空白で区切る。
// 「JP-0001,JP-0002」の形にそろえて返す（並びはそのまま。2 回入っていてもここでは消さない＝注意で知らせる）
const splitRefs = (s) => toHalf(s).toUpperCase().split(/[\s,;]+/).filter(Boolean);
const normRefs = (s) => splitRefs(s).join(',');
// POTA の公園番号の形（JP-0001・US-12345 など）。後ろに @地域コード（JP-0023@JP-OS など。@XX-YY の形）を付けてもよい（2026-12-10 v-25）。
// 地域コードが本当にあるかまでは調べない（形だけ。付けるかはユーザーの責任。読まれなければ POTA に登録する前に直せる）
const PARK_RE = /^[A-Z0-9]{1,4}-\d{4,6}(@[A-Z0-9]{1,4}-[A-Z0-9]{1,3})?$/;
// 読み取った公園と注意（形がおかしい・同じ公園が 2 回）を返す
function refCheck(list) {
  const bad = list.filter((p) => !PARK_RE.test(p));
  const dup = list.filter((p, k) => list.indexOf(p) !== k);
  const warns = [];
  if (bad.length) warns.push(`形を確かめてください: ${bad.join('・')}（区切りはカンマ）`);
  if (dup.length) warns.push(`同じ公園が 2 回: ${[...new Set(dup)].join('・')}`);
  return { list, n: list.length, warns };
}
// 公園の数の呼び名: 1 つは「1 公園」、2 つ以上は 2fer・3fer…
const nfer = (n) => (n >= 2 ? `${n}fer` : '1 公園');
// 欄の下に読み取り結果を出す（例「2fer: JP-0001・JP-0002」。おかしいときは赤で注意も）
function showRefNote(inputId, noteId) {
  const el = $(noteId), r = refCheck(splitRefs($(inputId).value));
  el.hidden = r.n === 0;
  el.classList.toggle('bad', r.warns.length > 0);
  el.textContent = r.n ? `${nfer(r.n)}: ${r.list.join('・')}` + (r.warns.length ? '　注意: ' + r.warns.join('。') : '') : '';
}

// ===================== 入力欄 =====================
let rstTouched = false;   // RST を手で直したら、モードを変えても上書きしない
function showMsg(text, err = false) {
  const el = $('msg');
  el.textContent = text;
  el.classList.toggle('err', err);
}
function setDefaultRst(force = false) {
  if (rstTouched && !force) return;
  const r = RST_DEF[$('mode').value] ?? '59';
  $('rstS').value = r;
  $('rstR').value = r;
  rstTouched = false;
}
function onFreqChanged() {
  $('band').textContent = bandOf(freqNorm($('freq').value)) || '--';
  updateDupe();
}
function rememberForm() {
  syncDb();
  db.form = { freq: $('freq').value.trim(), mode: $('mode').value };
  saveDb();
}
function clearEntry() {
  for (const id of ['call', 'sotaRef', 'potaRef', 'grid', 'comment']) $(id).value = '';
  setDefaultRst(true);
  showRefNote('potaRef', 'potaNote');
  updateDupe();
}

// 同じ局とこの運用ですでに交信していたら知らせる（同じバンド・モードなら赤）
function updateDupe() {
  const el = $('dupe'), a = curAct(), call = normCall($('call').value);
  if (!a || call.length < 3) { el.hidden = true; return; }
  const hits = a.qsos.filter((q) => q.call === call);
  if (!hits.length) { el.hidden = true; return; }
  const band = bandOf(freqNorm($('freq').value)), mode = $('mode').value;
  const same = hits.some((q) => q.band === band && q.mode === mode);
  el.className = 'dupe' + (same ? ' bad' : '');
  el.textContent = (same ? '重複: 同じバンド・モードで交信済み　' : 'この運用で交信済み　')
    + hits.map((q) => `${fmtTime(q.time)} ${q.band || '?'} ${q.mode}`).join('、');
  el.hidden = false;
}

function logQso() {
  syncDb();
  const a = curAct() || newAct(null);
  const call = normCall($('call').value);
  if (!call) {
    showMsg('相手のコールサインを入れてください。', true);
    $('call').focus();
    return;
  }
  // 周波数は空でも記録する（あとで一覧から直せる）。入れた周波数は消さずに次の交信にも使う
  const freq = freqNorm($('freq').value);
  const { date, time } = utcNow();
  const q = {
    id: uid(), call, date, time, freq, band: bandOf(freq), mode: $('mode').value,
    rstS: $('rstS').value.trim(), rstR: $('rstR').value.trim(),
    sota: normRef($('sotaRef').value), pota: normRefs($('potaRef').value),
    grid: $('grid').value.trim(), comment: $('comment').value.trim(),
  };
  a.qsos.push(q);
  a.changedAt = Date.now();
  if (a.qsos.length === 1) askPersist();
  if (saveDb()) {
    const warn = [callOk(call) ? '' : 'コールサインの形を確かめてください', freq ? '' : '周波数が空です'].filter(Boolean).join('・');
    showMsg(`${call} を記録しました（${fmtTime(time)} UTC）。` + (warn ? `${warn}（一覧から直せます）。` : ''), !!warn);
  }
  if (freq) $('freq').value = freq;
  rememberForm();
  clearEntry();
  render();
  $('call').focus();
}

// ===================== 一覧 =====================
function actTitle(a) {
  const i = a.info, parks = i.parks.filter(Boolean);
  const parts = [];
  if (parks.length) parts.push(parks.join(' '));
  if (i.sota) parts.push(i.sota);
  return parts.join(' / ');
}
// 運用の名前（一覧・削除の確認。2026-11-25 ユーザーの希望）: POTA・SOTA の番号に種類を付ける（2026-12-04 から POTA が先）。
// 番号が無ければ JCC/JCG → グリッド → 「POTA・SOTA なし」の順。[{ badge, text }] か { none: 文字 } を返す
function actLabel(a) {
  const i = a.info, parks = i.parks.filter(Boolean), out = [];
  if (parks.length) out.push({ badge: 'POTA', text: parks.join(' ') });
  if (i.sota) out.push({ badge: 'SOTA', text: i.sota });
  if (out.length) return out;
  return { none: i.jcc || i.grid || 'POTA・SOTA なし' };
}
const actName = (a) => { const l = actLabel(a); return l.none || l.map((p) => `${p.badge} ${p.text}`).join(' ・ '); };
function render() {
  const a = curAct();
  const qsos = a ? a.qsos : [];
  const title = a ? actTitle(a) : '';
  $('actSummary').textContent = a ? [a.info.call, title, a.info.jcc, a.info.grid].filter(Boolean).join('  ') || '（運用の情報なし）' : '';
  $('countTop').textContent = `${qsos.length} 交信`;
  $('countList').textContent = qsos.length ? `（${qsos.length}）` : '';
  $('empty').hidden = qsos.length > 0;
  const list = $('list');
  list.textContent = '';
  for (let i = qsos.length - 1; i >= 0; i--) {
    const q = qsos[i];
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    const line = (cls) => { const d = document.createElement('span'); d.className = cls; b.appendChild(d); return d; };
    const put = (parent, cls, text) => { if (!text) return; const s = document.createElement('span'); s.className = cls; s.textContent = text; parent.appendChild(s); };
    // 1 行目（17px・項目ごとのセル。セルの中で折り返す）: 日時（UTC。月/日 時:分）・コールサイン・RST（送った/もらった）・モード・バンド・周波数。
    // 番号は付けない（2026-11-24 ユーザーの希望）。空の項目もセルは作る（列をそろえるため）。
    // コールサインと RST は「/」の後ろだけで折り返す（<wbr> を入れる。途中で切れて読み違えないように）
    const l1 = line('ln1');
    const cell = (cls, text) => {
      const s = document.createElement('span');
      s.className = 'c ' + cls;
      String(text || '').split('/').forEach((part, k, all) => {
        s.appendChild(document.createTextNode(part + (k < all.length - 1 ? '/' : '')));
        if (k < all.length - 1) s.appendChild(document.createElement('wbr'));
      });
      l1.appendChild(s);
    };
    const tmCell = document.createElement('span');
    tmCell.className = 'c tm';
    // 日付と時刻は別々の段（それぞれ途中で折り返さない。2026-11-24 スマホで 11/2 と 4 に分かれたため）
    if (q.date) { const d = document.createElement('span'); d.className = 'd'; d.textContent = `${q.date.slice(4, 6)}/${q.date.slice(6, 8)}`; tmCell.appendChild(d); }
    const t = document.createElement('span'); t.className = 't'; t.textContent = fmtTime(q.time); tmCell.appendChild(t);
    l1.appendChild(tmCell);
    cell(callOk(q.call) ? 'cs' : 'cs badcall', q.call);
    cell('rst', (q.rstS || q.rstR) ? `${q.rstS || '-'}/${q.rstR || '-'}` : '');
    cell('md', q.mode);
    cell('bd', q.band);
    cell('fq', q.freq);
    // 2 行目（あるときだけ）: P2P・S2S を先に、グリッド・メモ（少し小さく）
    const rest = [];
    if (q.pota) rest.push(['ref', 'P2P ' + q.pota.split(',').join(' ')]);
    if (q.sota) rest.push(['ref', 'S2S ' + q.sota]);
    if (q.grid) rest.push(['', q.grid]);
    if (q.comment) rest.push(['', q.comment]);
    if (rest.length) { const l2 = line('ln2'); for (const [c, t] of rest) put(l2, c, t); }
    b.addEventListener('click', () => openQso(q.id));
    li.appendChild(b);
    list.appendChild(li);
  }
  renderExportInfo();
  updateDupe();
}

// ===================== 確認の画面 =====================
function ask(text, yes = 'OK', cls = 'danger') {
  return new Promise((resolve) => {
    const dlg = $('askDlg');
    $('askText').textContent = text;
    $('askYes').textContent = yes;
    $('askYes').className = cls;   // 削除は赤（danger）、書き出しは青（primary）
    const done = (v) => { cleanup(); if (dlg.open) dlg.close(); resolve(v); };
    const onYes = () => done(true), onNo = () => done(false), onClose = () => done(false);
    function cleanup() {
      $('askYes').removeEventListener('click', onYes);
      $('askNo').removeEventListener('click', onNo);
      dlg.removeEventListener('close', onClose);
    }
    $('askYes').addEventListener('click', onYes);
    $('askNo').addEventListener('click', onNo);
    dlg.addEventListener('close', onClose);
    dlg.showModal();
  });
}

// ===================== 交信を直す =====================
let editId = null;
const E = { call: 'eCall', mode: 'eMode', date: 'eDate', time: 'eTime', freq: 'eFreq', rstS: 'eRstS', rstR: 'eRstR',
  sota: 'eSota', pota: 'ePota', grid: 'eGrid', comment: 'eComment' };
function openQso(id) {
  const a = curAct(), q = a && a.qsos.find((x) => x.id === id);
  if (!q) return;
  editId = id;
  for (const [k, el] of Object.entries(E)) $(el).value = q[k] || '';
  $('eBand').textContent = q.band || '--';
  showRefNote('ePota', 'ePotaNote');
  $('eMsg').textContent = '';
  $('qsoDlg').showModal();
}
$('eFreq').addEventListener('input', () => { $('eBand').textContent = bandOf(freqNorm($('eFreq').value)) || '--'; });
$('eCancel').addEventListener('click', () => $('qsoDlg').close());
// 本当にある日付か（20261399・20260230 などは false）
function dateOk(s) {
  if (!/^\d{8}$/.test(s)) return false;
  const d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
  return utcNow(d).date === s;
}
$('eSave').addEventListener('click', () => {
  syncDb();
  const a = curAct(), q = a && a.qsos.find((x) => x.id === editId);
  if (!q) { $('qsoDlg').close(); return; }
  const call = normCall($('eCall').value);
  let time = $('eTime').value.trim().replace(/:/g, '');
  const date = $('eDate').value.trim().replace(/-/g, '');
  const freq = freqNorm($('eFreq').value);
  if (time.length === 4) time += '00';
  const err = !call ? 'コールサインを入れてください。'
    : !dateOk(date) ? '日付は 20261108 のように、ある日付を 8 けたで入れてください。'
    : !/^([01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(time) ? '時刻は 0205 か 020544 のように入れてください（UTC）。' : '';
  if (err) { $('eMsg').textContent = err; return; }
  Object.assign(q, {
    call, date, time, freq, band: bandOf(freq), mode: $('eMode').value,
    rstS: $('eRstS').value.trim(), rstR: $('eRstR').value.trim(),
    sota: normRef($('eSota').value), pota: normRefs($('ePota').value),
    grid: $('eGrid').value.trim(), comment: $('eComment').value.trim(),
  });
  a.qsos.sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
  a.changedAt = Date.now();
  saveDb();
  $('qsoDlg').close();
  render();
});
$('eDel').addEventListener('click', async () => {
  const a = curAct(), q = a && a.qsos.find((x) => x.id === editId);
  if (!q) return;
  $('qsoDlg').close();
  if (await ask(`${q.call}（${fmtTime(q.time)} UTC）の交信を削除します。元に戻せません。`, '削除する')) {
    syncDb();
    const now = db.acts.find((x) => x.id === a.id);   // 確認の間にほかのタブが変えていたら、読み直したほうから消す
    if (now) {
      now.qsos = now.qsos.filter((x) => x.id !== editId);
      now.changedAt = Date.now();
      saveDb();
    }
    render();
    showMsg(`${q.call} の交信を削除しました。`);
  } else {
    $('qsoDlg').showModal();
  }
});

// ===================== 画面の切り替え =====================
// 画面は 3 つ: list（運用の一覧。メイン画面）、info（今の運用の情報を入れる・直す）、log（交信の記録）。
// スマホの「戻る」でも一覧へ戻れるように、一覧以外の画面はブラウザーの履歴を 1 つだけ積む。
let view = 'list';
let editing = null;   // 'new'（新しい運用。保存するまで作らない）か、直している運用の id
function showView(v) {
  view = v;
  $('listView').hidden = v !== 'list';
  $('infoView').hidden = v !== 'info';
  $('logView').hidden = v !== 'log';
  $('ttl').textContent = v === 'list' ? '移動運用ログ' : v === 'info' ? (editing === 'new' ? '新しい運用' : '運用の情報') : '交信の記録';
  window.scrollTo(0, 0);
}
// 一覧へ戻るときは積んだ履歴を戻す。戻り終わる（popstate が届く）前に次の画面へ進んだときは、履歴を積むのを戻り終わるまで待つ
let backPending = false, deferredState = null;
function finishBack() {
  backPending = false;
  if (deferredState) { history.pushState(deferredState, ''); deferredState = null; }
}
function go(v) {
  if (v === 'list') {
    const st = history.state;
    showView('list');
    renderActList();
    if (!backPending && st && st.fieldlog && st.view !== 'list') {
      backPending = true;
      history.back();
      setTimeout(() => { if (backPending) finishBack(); }, 1500);   // 知らせが届かなかったとき
    }
    return;
  }
  const st = { fieldlog: true, view: v };
  if (backPending) deferredState = st;
  else if (view === 'list') history.pushState(st, '');
  else history.replaceState(st, '');
  showView(v);
}
// スマホの「戻る」: 運用の情報の画面なら、直した内容を保存してから戻る（新しい運用は作らない）
window.addEventListener('popstate', (e) => {
  if (backPending) { finishBack(); return; }   // go('list') が戻したときの知らせ
  const v = (e.state && e.state.fieldlog && e.state.view) || 'list';
  if (v === view) return;
  if (view === 'info') commitInfo(false);
  if (v === 'list' || !curAct()) { showView('list'); renderActList(); } else { render(); showView('log'); }
});

// ===================== 運用の一覧（メイン画面） =====================
function renderActList() {
  const ul = $('actList');
  ul.textContent = '';
  $('actEmpty').hidden = db.acts.length > 0;
  for (const a of db.acts) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    if (a.id === db.cur) b.className = 'cur';
    const first = a.qsos[0];
    const day = first ? fmtDate(first.date) + ' UTC' : new Date(a.created).toLocaleDateString();
    const lab = actLabel(a);
    if (lab.none) {
      const s = document.createElement('span');
      s.className = lab.none === 'POTA・SOTA なし' ? 'anone' : 'aval';
      s.textContent = lab.none;
      b.appendChild(s);
    } else {
      // 札と番号はひとまとまり。番号は途中（JP- のあと）で折り返さない
      for (const p of lab) {
        const w = document.createElement('span'); w.className = 'apair';
        const g = document.createElement('span'); g.className = 'badge'; g.textContent = p.badge;
        w.appendChild(g);
        p.text.split(' ').forEach((t, k) => {
          if (k) w.appendChild(document.createTextNode(' '));
          const v = document.createElement('span'); v.className = 'aval'; v.textContent = t;
          w.appendChild(v);
        });
        b.appendChild(w);
      }
    }
    const sub = document.createElement('span');
    sub.className = 'sub2';
    const saved = a.qsos.length && a.exportedAt >= a.changedAt ? '書き出し済み' : (a.qsos.length ? '書き出していない変更あり' : '');
    sub.textContent = [day, `${a.qsos.length} 交信`, a.info.call, saved].filter(Boolean).join('　');
    b.appendChild(sub);
    b.addEventListener('click', () => openAct(a.id));
    li.appendChild(b);
    ul.appendChild(li);
  }
}
// 一覧の運用を押す → その運用の記録の画面へ
function openAct(id) {
  syncDb();
  if (!db.acts.some((a) => a.id === id)) { renderActList(); return; }   // ほかのタブで削除した運用
  db.cur = id;
  saveDb();
  showMsg('');
  clearEntry();
  render();
  go('log');
}

// ===================== 今の運用（運用の情報） =====================
function fillInfo(info) {
  $('aCall').value = info.call || '';
  $('aGrid').value = info.grid || '';
  $('aSota').value = info.sota || '';
  $('aJcc').value = info.jcc || '';
  $('aParks').value = info.parks.filter(Boolean).join(',');
  showRefNote('aParks', 'aParksNote');
}
function readInfo() {
  const info = {
    call: normCall($('aCall').value), grid: $('aGrid').value.trim(), sota: normRef($('aSota').value),
    jcc: normRef($('aJcc').value),
    parks: splitRefs($('aParks').value),   // 2026-12-05 から 1 つの欄にカンマで（前は公園 1〜3 の 3 つの欄）
  };
  while (info.parks.length < 3) info.parks.push('');   // 前の記録と同じ形（3 つ以上。空きは ''）にして、直したかどうかを比べられるように
  return info;
}
// ボタンの文字を入れる。「|」のところでだけ折り返す（<wbr>。CSS の word-break: keep-all と組。言葉の途中で切れないように）
function setLabel(el, text) {
  el.textContent = '';
  text.split('|').forEach((t, k) => { if (k) el.appendChild(document.createElement('wbr')); el.appendChild(document.createTextNode(t)); });
}
// 一覧の「新しい運用を始める」→ 今の運用の画面。自分のコールサインとグリッドは、いちばん新しい運用から引き継ぐ
function openNewAct() {
  editing = 'new';
  const last = db.acts[0];
  fillInfo({ call: last ? last.info.call : '', grid: last ? last.info.grid : '', sota: '', jcc: '', parks: ['', '', ''] });
  $('infoTitle').textContent = '新しい運用';
  setLabel($('aSave'), '保存して|記録を始める');
  $('aBack').hidden = false;
  $('aCancel').hidden = true;
  $('delActZone').hidden = true;
  go('info');
  ($('aCall').value ? $('aParks') : $('aCall')).focus();
}
// 記録の画面の上の帯を押す → 今の運用の情報を直す
function openEditAct() {
  const a = curAct();
  if (!a) return;
  editing = a.id;
  fillInfo(a.info);
  $('infoTitle').textContent = '運用の情報';
  setLabel($('aSave'), '保存して|記録へ戻る');
  $('aBack').hidden = true;
  $('aCancel').hidden = false;
  $('delActZone').hidden = false;
  go('info');
}
// 欄の内容を保存する。新しい運用は「保存」を押したとき（make = true）だけ作る。保存した運用を返す
function commitInfo(make) {
  if (editing === null) return null;
  syncDb();
  const info = readInfo();
  let a = null;
  if (editing === 'new') {
    if (make) a = newAct(info);
  } else {
    a = db.acts.find((x) => x.id === editing) || null;
    if (a && JSON.stringify(info) !== JSON.stringify(a.info)) {
      a.info = info;
      a.changedAt = Date.now();
      saveDb();
    }
  }
  editing = null;
  return a;
}
$('newActBtn').addEventListener('click', openNewAct);
$('actBtn').addEventListener('click', openEditAct);
$('actForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const a = commitInfo(true);
  if (!a) { go('list'); return; }
  db.cur = a.id;
  saveDb();
  showMsg('');
  render();
  go('log');
});
$('aBack').addEventListener('click', () => { commitInfo(false); go('list'); });
// 「保存せずに戻る」（2026-11-25 ユーザーの希望。「変更」から開いたときだけ）。直した欄があれば、捨ててよいか 1 回たずねる
$('aCancel').addEventListener('click', async () => {
  const a = db.acts.find((x) => x.id === editing);
  if (a && JSON.stringify(readInfo()) !== JSON.stringify(a.info)
      && !(await ask('直した内容を保存せずに、記録の画面へ戻りますか？', '保存せずに戻る'))) return;
  editing = null;
  render();
  go('log');
});
// 上の「戻る」ボタンは 2026-11-24 になくした（ユーザーの希望）。一覧へは画面の一番下の「運用の一覧へ戻る」・「やめる（一覧へ）」・スマホの「戻る」で戻る
$('toListBtn').addEventListener('click', () => go('list'));
$('delActBtn').addEventListener('click', async () => {
  const a = db.acts.find((x) => x.id === editing);
  if (!a) return;
  const name = actName(a);
  const warn = a.qsos.length && a.exportedAt < a.changedAt ? 'まだ書き出していない変更があります。' : '';
  if (await ask(`運用「${name}」（${a.qsos.length} 交信）を削除します。${warn}元に戻せません。`, '削除する')) {
    editing = null;
    syncDb();
    db.acts = db.acts.filter((x) => x.id !== a.id);
    if (db.cur === a.id) db.cur = null;
    saveDb();
    go('list');
  }
});
function renderExportInfo() {
  const a = curAct();
  const n = a ? a.qsos.length : 0;
  $('exportBtn').disabled = n === 0;
  $('shareBtn').disabled = n === 0;
  const more = n ? exportFiles(a).length - 1 : 0;
  $('exportInfo').textContent = n === 0 ? ''
    : `ファイル名: ${fileName(a)}` + (more ? `（ほかに ${more} つ）` : '') + '　'
      + (a.exportedAt >= a.changedAt ? '書き出し済み（その後の変更なし）' : 'まだ書き出していない交信・変更があります');
}

// ===================== ADIF の書き出し =====================
const enc = new TextEncoder();
const fld = (name, value) => (value ? `<${name}:${enc.encode(value).length}>${value} ` : '');
// ログのモード → ADIF の MODE と SUBMODE
const ADIF_MODE = { DSTAR: ['DIGITALVOICE', 'DSTAR'], FT4: ['MFSK', 'FT4'] };
// ADIF の中身を作る。公園は、ふつうは新しい項目（自分 MY_POTA_REF・相手 POTA_REF。2fer 以上はカンマでつないで 1 行）に書く（2026-12-10 から。
// POTA は 2026-11-12 から MY_POTA_REF・POTA_REF を読む。pota.app の変更履歴）。
// opt.legacy: 従来の項目（MY_SIG=POTA・MY_SIG_INFO、相手は SIG=POTA・SIG_INFO）で書く。opt.myPark: 自分の公園をこれ 1 つにする（従来の方法の公園ごとのファイル）。
// opt.splitP2P: 相手の公園が 2 つ以上なら公園ごとに行を分ける（従来の方法の決まり。相手の 2fer・3fer の公園それぞれに記録が付くように）。opt.qsos: 入れる交信（なければ全部）
// @都道府県（例 JP-1234@JP-OS）は入れたまま書く
function adifText(a, opt = {}) {
  const i = a.info, parks = opt.myPark ? [opt.myPark] : i.parks.filter(Boolean);
  const now = new Date().toISOString();
  let s = `Field Log ${APP_VER} ${now}\n${fld('ADIF_VER', '3.1.4')}\n${fld('PROGRAMID', 'FieldLog')}\n${fld('PROGRAMVERSION', APP_VER)}\n<EOH>\n\n`;
  const qsos = (opt.qsos || a.qsos).slice().sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
  for (const q of qsos) {
    const [mode, sub] = ADIF_MODE[q.mode] || [q.mode, ''];
    const theirs = opt.splitP2P && q.pota ? q.pota.split(',') : [q.pota];
    for (const tp of theirs) {
      // 項目の順は ADIF編集ツール（adif-bulk-editor）の初めの並び順にそろえる（2026-12-10 v-26。ユーザーの希望）。
      // そこに無い SUBMODE は MODE の後ろ、MY_POTA_REF・POTA_REF は MY_SIG・SIG の位置、COMMENT は最後（QSLMSG の位置）
      s += (fld('CALL', q.call) + fld('STATION_CALLSIGN', i.call) + fld('BAND', q.band) + fld('MODE', mode) + fld('SUBMODE', sub)
        + fld('FREQ', q.freq) + fld('QSO_DATE', q.date) + fld('TIME_ON', q.time) + fld('RST_SENT', q.rstS) + fld('RST_RCVD', q.rstR)
        + (opt.legacy ? fld('MY_SIG', parks.length ? 'POTA' : '') + fld('MY_SIG_INFO', parks.join(',')) + fld('SIG', tp ? 'POTA' : '') + fld('SIG_INFO', tp)
          : fld('MY_POTA_REF', parks.join(',')) + fld('POTA_REF', tp))
        + fld('MY_SOTA_REF', i.sota) + fld('SOTA_REF', q.sota) + fld('MY_GRIDSQUARE', i.grid) + fld('GRIDSQUARE', q.grid)
        + fld('COMMENT', q.comment)).trimEnd() + ' <EOR>\n';
    }
  }
  return s;
}
const safeName = (parts) => parts.join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-') + '.adi';
const firstDate = (a) => { const f = a.qsos.slice().sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time))[0]; return f ? f.date : utcNow().date; };
// ファイル名: 日付-公園1-公園2-公園3-山頂-jcg-番号.adi（すべて小文字、/ は -。2026-12-04 から POTA が先、2026-12-05 から 2fer・3fer は公園を全部並べる）。
// 昔は ADIF一括編集ツールがファイル名から JCC/JCG を読んでいたが、今の ADIF編集ツールは読まない（仕様 11）。見て分かるように残している
// day: 日付を替えるとき（UTC の日付ごとのファイル）
function fileName(a, day, tail) {
  const i = a.info;
  const parts = [day || firstDate(a)];
  for (const p of i.parks) if (p) parts.push(p);
  if (i.sota) parts.push(i.sota);
  const m = i.jcc.match(/^(JC[CG])[-_ ]?([0-9][0-9A-Z]*)$/);
  if (m) parts.push(m[1] + '-' + m[2]);
  if (tail) parts.push(tail);
  return safeName(parts);
}
// 書き出すファイル（2026-12-05 ユーザーの希望でチェックボックスにした。2026-12-10 に作り直した）。
// まとめた 1 ファイル（新しい項目 MY_POTA_REF・POTA_REF）はいつも作る。POTA にも SOTA にもそのまま上げられる。チェックを入れると次も作る（db.exLegacy・db.exUtc に覚える）:
//   従来の方法（MY_SIG・MY_SIG_INFO。公園ごと。自分の公園を 1 つにし、相手の 2fer は行を分ける。名前は 日付-公園-pota.adi）。何日分入っていてもよいので日付では分けない
//   UTC の日付ごと（新しい項目。名前は まとめた 1 ファイルと同じ並びでその日の日付、最後に -utc）。日付をまたがない運用では作らない（まとめた 1 ファイルと同じになるため）
// UTC の日付で分ける理由: SOTAdata は 1 つのファイルに 2 日分あると、時刻だけで並べて翌日の分が上に来る・「Show my chasers」に 1 日目しか出ない。
//   日付ごとに保管したい人もいる。SOTA の決まり（運用の点数は 1 回の山行ごと）どおり分けない人もいるので選べるようにした
const utcDays = (a) => [...new Set(a.qsos.map((q) => q.date))].sort();
function exportFiles(a) {
  const files = [{ name: fileName(a), text: () => adifText(a) }];
  const i = a.info, d0 = firstDate(a);
  if (db.exLegacy) for (const p of [...new Set(i.parks.filter(Boolean))]) {
    files.push({ name: safeName([d0, p, 'pota']), text: () => adifText(a, { legacy: true, myPark: p, splitP2P: true }) });
  }
  const days = utcDays(a);
  if (db.exUtc && days.length > 1) for (const d of days) {
    files.push({ name: fileName(a, d, 'utc'), text: () => adifText(a, { qsos: a.qsos.filter((q) => q.date === d) }) });
  }
  return files;
}
// 書き出す前の確認（2026-12-05 ユーザーの希望）: 2fer・3fer のとき・注意があるとき・ファイルが 2 つ以上のときに出す。やめたら false
async function confirmExport(a, files, verb, yes) {
  const lines = [];
  const mine = refCheck(a.info.parks.filter(Boolean));
  if (mine.n >= 2) lines.push(`${nfer(mine.n)} です: ${mine.list.join('・')}`);
  const warns = mine.warns.map((w) => '自分の公園: ' + w);
  for (const q of a.qsos) {
    if (!q.pota) continue;
    for (const w of refCheck(q.pota.split(',')).warns) warns.push(`${q.call}（${fmtTime(q.time)}）の相手の POTA: ${w}`);
  }
  if (warns.length) lines.push('注意:\n' + warns.map((w) => '・' + w).join('\n'));
  if (files.length > 1) lines.push(`作るファイル（${files.length} つ）:\n` + files.map((f) => '・' + f.name).join('\n'));
  if (!lines.length) return true;
  return ask(lines.join('\n\n') + `\n\n${verb}か？`, yes, 'primary');
}
// at: 書き出す中身を決めた時刻。そのあとにほかのタブで足した交信は「書き出していない」のまま残す
// iPad・iPhone か（iPad は Mac と名乗ることがあるので、画面にさわれるかも見る）。
// iPad の Bluefy では「ADIF を書き出す」を押しても保存先が分からなかった（2026-12-28 実機で確認。「ほかのアプリへ送る」は使えた）。
const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
function markExported(id, at) {
  syncDb();
  const a = db.acts.find((x) => x.id === id);
  if (a) { a.exportedAt = at; saveDb(); }
  renderExportInfo();
  renderActList();
}
function download(name, text) {
  const blob = new Blob([text], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
$('exportBtn').addEventListener('click', async () => {
  syncDb();
  const a = curAct(), at = Date.now();
  if (!a || !a.qsos.length) return;
  const files = exportFiles(a);
  if (!(await confirmExport(a, files, '書き出します', '書き出す'))) return;
  // いくつも続けてダウンロードすると、スマホの Chrome は 1 回目に「複数のファイルのダウンロード」を許可するか聞く
  for (let k = 0; k < files.length; k++) { if (k) await sleep(400); download(files[k].name, files[k].text()); }
  // iPad・iPhone では保存できたか分からないので、「書き出し済み」にしない（送るボタンが使えるときだけ。送れたら書き出し済みになる）
  if (IS_IOS && !$('shareBtn').hidden) {
    $('exportInfo').textContent = 'iPad・iPhone では、保存できたか確かめられないため「書き出し済み」にしていません。ファイルが見つからないときは「ほかのアプリへ送る」を使ってください。';
    return;
  }
  markExported(a.id, at);
});
// ほかのアプリへ送る（Android の共有。Google ドライブ・Gmail など、選んだアプリにだけ渡す）。
// Android の Chrome は、決まった種類（.txt など）のファイルしか共有させてくれず、.adi は「送れません」になる（2026-11-24 ユーザーが気づいた）。
// そのため名前の後ろに .txt を付けて送る（例: 20261108-ja-wk-079.adi.txt）。ADIF編集ツールは .txt も開ける。「全部」のときはまとめて送る
const shareFiles = (files) => files.map((f) => new File([f.text()], f.name + '.txt', { type: 'text/plain' }));
const shareFile = (a) => shareFiles(exportFiles(a).slice(0, 1))[0];
try {
  if (navigator.canShare && navigator.canShare({ files: [new File(['x'], 'test.adi.txt', { type: 'text/plain' })] })) $('shareBtn').hidden = false;
  $('iosNote').hidden = !IS_IOS || $('shareBtn').hidden;
} catch (e) { /* 共有できない端末 */ }
$('shareBtn').addEventListener('click', async () => {
  syncDb();
  const a = curAct(), at = Date.now();
  if (!a || !a.qsos.length) return;
  const list = exportFiles(a);
  if (!(await confirmExport(a, list, '送ります', '送る'))) return;
  const files = shareFiles(list);
  try {
    if (navigator.canShare && !navigator.canShare({ files })) throw new Error('この端末では、ファイルを共有できません。「ADIF を書き出す」を使ってください。');
    await navigator.share({ files, title: files[0].name });
    markExported(a.id, at);
  } catch (e) {
    if (e.name !== 'AbortError') $('exportInfo').textContent = '送れませんでした: ' + e.message;
  }
});
// 書き出すファイルの選び方を覚える
const showExOpts = () => { $('exLegacy').checked = !!db.exLegacy; $('exUtc').checked = !!db.exUtc; };
for (const id of ['exLegacy', 'exUtc']) {
  $(id).addEventListener('change', () => { syncDb(); db[id] = $(id).checked; saveDb(); showExOpts(); renderExportInfo(); });
}

// ===================== IC-705（Web Bluetooth・USB） =====================
const SERVICE_UUID = '14cf8001-1ec2-d408-1b04-2eb270f14203';
const CHAR_UUID = '14cf8002-1ec2-d408-1b04-2eb270f14203';
const RADIO_ADDR = 0xA4, CTRL_ADDR = 0xE0;
const POLL_MS = 1000;   // 周波数とモードを読む間隔（ログには 1 秒で十分。電池のため）
// IC-705 コントローラー（ic705-bt）と同じ名前と番号を使う。本体は名前と番号の組で機器を見分けるので、
// 同じアドレス（nqf18003.github.io）で開けば、同じ Bluetooth の枠を使い、ペアリングし直さなくてよい（見込み）。
const APP_NAME = 'IC705 BT Reader';
function clientId() {
  let id = null;
  try { id = localStorage.getItem('ic705bt.clientId'); } catch (e) { /* 無視 */ }
  if (!id || id.length !== 36) {
    id = (crypto.randomUUID ? crypto.randomUUID() : '56a56730-e8bc-4900-81b6-ef33e973842b').toUpperCase();
    try { localStorage.setItem('ic705bt.clientId', id); } catch (e) { /* 無視 */ }
  }
  return id;
}
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0) & 0x7f);
function bcdToHz(bytes) {
  let hz = 0, scale = 1;
  for (const b of bytes) { hz += (b & 0x0f) * scale; scale *= 10; hz += (b >> 4) * scale; scale *= 10; }
  return hz;
}
function hzToBcd(hz) {
  const out = [];
  for (let i = 0; i < 5; i++) { const lo = hz % 10; hz = Math.floor(hz / 10); const hi = hz % 10; hz = Math.floor(hz / 10); out.push((hi << 4) | lo); }
  return out;
}
// IC-705 のモード番号 → ログのモード
const RIG_MODE = { 0x00: 'SSB', 0x01: 'SSB', 0x02: 'AM', 0x03: 'CW', 0x04: 'RTTY', 0x05: 'FM', 0x06: 'FM', 0x07: 'CW', 0x08: 'RTTY', 0x17: 'DSTAR' };

class FrameParser {
  constructor(onFrame) { this.buf = []; this.onFrame = onFrame; }
  push(bytes) {
    for (const b of bytes) {
      this.buf.push(b);
      if (b === 0xFD) { const i = this.buf.indexOf(0xFE); if (i >= 0) this.onFrame(this.buf.slice(i)); this.buf = []; }
      if (this.buf.length > 256) this.buf = [];
    }
  }
}

class BleLink {
  async open(onBytes, onClose) {
    if (!navigator.bluetooth) throw new Error('このブラウザーは Bluetooth を使えません（Android・パソコンは Chrome、iPad は Bluefy で開いてください）。');
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [SERVICE_UUID] }, { name: 'ICOM BT(IC-705)' }],
      optionalServices: [SERVICE_UUID],
    });
    this.device.addEventListener('gattserverdisconnected', onClose);
    const server = await this.device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE_UUID);
    this.ch = await service.getCharacteristic(CHAR_UUID);
    this.ch.addEventListener('characteristicvaluechanged', (ev) => {
      const v = ev.target.value;
      onBytes(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    });
    await this.ch.startNotifications();
    // 送り方の候補（ic705-bt と同じ）。通った方法を使い続ける
    const p = this.ch.properties;
    this.modes = [];
    if (p.writeWithoutResponse) this.modes.push({ resp: false, chunk: 0 }, { resp: false, chunk: 20 });
    if (p.write || !this.modes.length) this.modes.push({ resp: true, chunk: 0 }, { resp: true, chunk: 20 });
    this.mode = 0;
  }
  async write(bytes) {
    const data = new Uint8Array(bytes);
    // 前に通った方法から順に 1 回ずつ試す。全部だめでも次の回はまた試す（一時的な失敗が重なっても、読み出しが止まったままにならないように）
    for (let k = 0; k < this.modes.length; k++) {
      const idx = (this.mode + k) % this.modes.length, m = this.modes[idx];
      try {
        const parts = [];
        if (m.chunk) for (let i = 0; i < data.length; i += m.chunk) parts.push(data.slice(i, i + m.chunk));
        else parts.push(data);
        for (const part of parts) {
          if (m.resp) await this.ch.writeValueWithResponse(part);
          else await this.ch.writeValueWithoutResponse(part);
          if (parts.length > 1) await sleep(20);
        }
        this.mode = idx;
        return;
      } catch (e) {
        if (!this.device.gatt.connected) throw e;
        await sleep(50);
      }
    }
    throw new Error('無線機に送れませんでした。');
  }
  close() { try { if (this.device) this.device.gatt.disconnect(); } catch (e) { /* 無視 */ } }
}

// ---- USB（2026-12-18。ic705-usb/ と同じつなぎ方） ----
// パソコンの Chrome・Edge は Web Serial、Android の Chrome は WebUSB（Android の Web Serial では IC-705 が見つからない）。
// 本体の CI-V USB ボーレートは初期設定オートなので 115200 に決めた。DTR・RTS はオフ（USB SEND などで送信にならないように）
const ICOM_VID = 0x0C26;   // Icom の USB だけを一覧に出す（Bluetooth の COM などを選ばないように）
const USB_BAUD = 115200;
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const useWebUsb = () => IS_ANDROID ? !!navigator.usb : !navigator.serial && !!navigator.usb;

class SerialLink {
  async open(onBytes, onClose) {
    this.port = await navigator.serial.requestPort({ filters: [{ usbVendorId: ICOM_VID }] });
    await this.port.open({ baudRate: USB_BAUD, bufferSize: 4096 });
    this.onClose = onClose; this.closed = false;
    try { await this.port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch (e) { /* 無視 */ }
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();
    this.onDisc = (e) => { if (e.target === this.port) this.close(); };
    navigator.serial.addEventListener('disconnect', this.onDisc);
    (async () => {
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && value.length) onBytes(value); else await sleep(20);
        }
      } catch (e) { /* 切れた */ }
      this.close();
    })();
  }
  async write(bytes) {
    if (!this.writer || this.closed) throw new Error('無線機に送れませんでした。');
    await this.writer.write(new Uint8Array(bytes));
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    try { navigator.serial.removeEventListener('disconnect', this.onDisc); } catch (e) { /* 無視 */ }
    try { await this.reader.cancel(); } catch (e) { /* 無視 */ }
    try { this.reader.releaseLock(); } catch (e) { /* 無視 */ }
    try { this.writer.releaseLock(); } catch (e) { /* 無視 */ }
    try { await this.port.close(); } catch (e) { /* 無視 */ }
    if (this.onClose) this.onClose();
  }
}

// IC-705 の USB は CDC-ACM 型で、口 0（制御）・1（データ）が CI-V（口 2・3 は USB(B)。CI-V の返事なし）
class UsbLink {
  async open(onBytes, onClose) {
    let dev = (await navigator.usb.getDevices()).find((d) => d.vendorId === ICOM_VID);
    if (!dev) dev = await navigator.usb.requestDevice({ filters: [{ vendorId: ICOM_VID }] });
    if (!dev.opened) await dev.open();
    if (!dev.configuration) await dev.selectConfiguration(dev.configurations[0].configurationValue);
    this.dev = dev; this.onClose = onClose; this.closed = false;
    const ifc = dev.configuration.interfaces.find((i) => i.interfaceNumber === 1);
    const eps = ifc ? ifc.alternates[0].endpoints : [];
    const epIn = eps.find((e) => e.type === 'bulk' && e.direction === 'in');
    const epOut = eps.find((e) => e.type === 'bulk' && e.direction === 'out');
    if (!epIn || !epOut) { await this.close(true); throw new Error('IC-705 の CI-V の口が見つかりません。'); }
    this.epIn = epIn.endpointNumber; this.epOut = epOut.endpointNumber;
    try {
      await dev.claimInterface(0);
      await dev.claimInterface(1);
    } catch (e) { await this.close(true); const err = new Error(e.message); err.name = 'InvalidStateError'; throw err; }
    // 速さ・8N1（SET_LINE_CODING）と、DTR・RTS をオフ
    const lc = new ArrayBuffer(7), v = new DataView(lc);
    v.setUint32(0, USB_BAUD, true); v.setUint8(4, 0); v.setUint8(5, 0); v.setUint8(6, 8);
    const ctl = (request, value, data) => dev.controlTransferOut({ requestType: 'class', recipient: 'interface', request, value, index: 0 }, data);
    try { await ctl(0x20, 0, lc); await ctl(0x22, 0x0000); } catch (e) { /* 無視 */ }
    this.onDisc = (e) => { if (e.device === this.dev) this.close(); };
    navigator.usb.addEventListener('disconnect', this.onDisc);
    (async () => {
      while (!this.closed) {
        try {
          const r = await dev.transferIn(this.epIn, 64);
          if (r.status === 'stall') { await dev.clearHalt('in', this.epIn); continue; }
          if (r.data && r.data.byteLength) onBytes(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength));
        } catch (e) { break; }
      }
      this.close();
    })();
  }
  async write(bytes) {
    if (!this.dev || this.closed) throw new Error('無線機に送れませんでした。');
    const r = await this.dev.transferOut(this.epOut, new Uint8Array(bytes));
    if (r.status !== 'ok') throw new Error('無線機に送れませんでした。');
  }
  // quiet = true: つなぐ途中の失敗（「切れた」は知らせない）
  async close(quiet) {
    if (this.closed) return;
    this.closed = true;
    try { navigator.usb.removeEventListener('disconnect', this.onDisc); } catch (e) { /* 無視 */ }
    for (const n of [1, 0]) { try { await this.dev.releaseInterface(n); } catch (e) { /* 無視 */ } }
    try { await this.dev.close(); } catch (e) { /* 無視 */ }
    if (!quiet && this.onClose) this.onClose();
  }
}

// デモ用の偽の IC-705（本物が無くても試せる）。ときどきダイヤルを回したことにする
class DemoLink {
  async open(onBytes, onClose) {
    this.onBytes = onBytes; this.onClose = onClose; this.hz = 7_015_000; this.mode = 0x03;
    this.timer = setInterval(() => {
      this.hz += (Math.random() < 0.5 ? -1 : 1) * 500;
      this.reply([0xFE, 0xFE, 0x00, RADIO_ADDR, 0x00, ...hzToBcd(this.hz), 0xFD]);
    }, 4000);
  }
  reply(arr) { setTimeout(() => this.onBytes(new Uint8Array(arr)), 40); }
  async write(b) {
    if (b[0] === 0xFE && b[1] === 0xF1) {
      if (b[3] === 0x63) { this.reply([0xFE, 0xF1, 0x00, 0x63, 0x00, 0xFD]); this.reply([0xFE, 0xF1, 0x00, 0x64, 0xFD]); }
    } else if (b[4] === 0x03) {
      this.reply([0xFE, 0xFE, CTRL_ADDR, RADIO_ADDR, 0x03, ...hzToBcd(this.hz), 0xFD]);
    } else if (b[4] === 0x04) {
      this.reply([0xFE, 0xFE, CTRL_ADDR, RADIO_ADDR, 0x04, this.mode, 0x01, 0xFD]);
    }
  }
  close() { clearInterval(this.timer); setTimeout(() => this.onClose(), 0); }
}

let link = null, granted = false, pollTimer = null, rigHz = 0, rigMode = '', isDemo = false;
let pending = null, pendingAt = 0;   // つなぐ途中の相手（まだ link ではない）と、始めた時刻
let missed = 0;                      // 続けて周波数の返事が来なかった回数
const MISS_MAX = 5;                  // これだけ続いたら「応答なし」と出す
let gotMode = false;                 // モードを読む命令（04）の返事が来た
let linkKind = 'bt', heard = false, gotFreq = false;   // USB のポートの確かめ用（何か届いた・周波数の返事が来た）
// つなぎ方（Bluetooth／USB）。この端末で最後に選んだものを覚える（db.conn）
const connKind = () => (db.conn === 'usb' ? 'usb' : 'bt');
const rigName = () => (isDemo ? 'デモ' : linkKind === 'usb' ? 'IC-705（USB）' : 'IC-705');
let sendChain = Promise.resolve();
function send(bytes) {
  const job = sendChain.then(async () => { if (link) await link.write(bytes); });
  sendChain = job.catch(() => {});
  return job;
}
const civ = (...body) => [0xFE, 0xFE, RADIO_ADDR, CTRL_ADDR, ...body, 0xFD];

function showRig() {
  const el = $('rigState');
  $('connKind').disabled = !!(link || pending);
  if (pending) { el.classList.remove('on'); $('connBtn').textContent = '接続をやめる'; return; }
  if (!link) { el.classList.remove('on'); $('connBtn').textContent = 'IC-705 に接続'; return; }   // ボタンは 接続／切断（2026-11-25）
  $('connBtn').textContent = `${isDemo ? 'デモ' : 'IC-705'} を切断`;   // USB でも「IC-705 を切断」
  el.classList.toggle('on', missed < MISS_MAX);
  if (missed >= MISS_MAX) { el.textContent = `${rigName()}: 応答なし（周波数は入力欄で確かめてください）`; return; }
  el.textContent = `${rigName()}: 接続 ${rigHz ? mhzStr(rigHz / 1e6) + ' MHz' : '読み取り中…'} ${rigMode}`;   // 状態は 未接続・接続中…・接続・切断（2026-11-25）
}
// 無線機の値を入力欄へ（その欄を触っている最中は上書きしない）
function applyRig() {
  if (rigHz && document.activeElement !== $('freq')) {
    const f = mhzStr(rigHz / 1e6);
    if ($('freq').value !== f) { $('freq').value = f; onFreqChanged(); rememberForm(); }
  }
  if (rigMode && document.activeElement !== $('mode')) {
    const cur = $('mode').value;
    // SSB の無線機で FT8・FT4 を選んでいるときは、そのままにする（データモードは読んでいない）
    const keep = rigMode === 'SSB' && (cur === 'FT8' || cur === 'FT4');
    if (!keep && cur !== rigMode) { $('mode').value = rigMode; setDefaultRst(); updateDupe(); rememberForm(); }
  }
}
const parser = new FrameParser((f) => {
  if (f[1] === 0xF1) { if (f[3] === 0x64) granted = true; return; }
  if (f[1] !== 0xFE || f[3] !== RADIO_ADDR) return;
  const cmd = f[4];
  if ((cmd === 0x03 || cmd === 0x00) && f.length >= 11) {
    rigHz = bcdToHz(f.slice(5, 10));
    missed = 0;
    if (cmd === 0x03) gotFreq = true;
  } else if ((cmd === 0x04 || cmd === 0x01) && f.length >= 7) {
    rigMode = RIG_MODE[f[5]] || rigMode;
    if (cmd === 0x04) gotMode = true;
  } else return;
  showRig();
  applyRig();
});

async function connect(demo) {
  if (link) { disconnect(); return; }
  if (pending) {   // つなぐ途中でもう一度押した → やめる（2 本つながないように）。続けて 2 度押しただけのときは何もしない
    if (Date.now() - pendingAt < 1000) return;
    const p = pending;
    pending = null;
    p.close();
    showRig();
    $('rigState').textContent = 'IC-705: 未接続';
    return;
  }
  isDemo = demo;
  linkKind = demo ? 'demo' : connKind();
  granted = false; heard = false; gotFreq = false; missed = 0; rigHz = 0; rigMode = ''; parser.buf = [];
  const usb = linkKind === 'usb';
  if (usb && !navigator.serial && !navigator.usb) {
    $('rigState').textContent = 'IC-705: 未接続（このブラウザーは USB を使えません。Android・パソコンは Chrome で開いてください。iPad は Bluefy で開き、つなぎ方を Bluetooth にしてください）';
    return;
  }
  const l = demo ? new DemoLink() : usb ? (useWebUsb() ? new UsbLink() : new SerialLink()) : new BleLink();
  pending = l; pendingAt = Date.now();
  showRig();
  $('rigState').textContent = demo ? 'デモ: 接続中…' : `${rigName()}: 接続中…（IC-705 を選んでください）`;
  try {
    await l.open((bytes) => { heard = true; parser.push(bytes); }, () => onClosed(l));   // heard: CI-V の形でなくても何か届いた（Port B の GPS の文など）
    if (pending !== l) { l.close(); return; }   // 途中でやめた
    pending = null;
    link = l;
    showRig();
    // コントローラーが「待って」と言っている間（バンドの記憶を読む・CW の文章を送る）は、あいさつを送るのも待つ（2026-11-18 ユーザーの希望。
    // つないだ直後のあいさつと読み出しが、CW の文章のじゃまにならないように）。最長 15 秒で、合図が途切れれば進む
    if (usb) {
      // USB は Bluetooth のあいさつが要らない。まず周波数を読んで、CI-V の口か確かめる（0.8 秒 × 3 回まで。ic705-usb と同じ）
      $('rigState').textContent = `${rigName()}: 接続中…（確かめています）`;
      for (let n = 0; n < 3 && !gotFreq && link === l; n++) {
        await send(civ(0x03));
        for (let i = 0; i < 8 && !gotFreq && link === l; i++) await sleep(100);
      }
      if (link !== l) return;
      if (!gotFreq) {
        const why = l instanceof UsbLink ? '返事がありません。本体の「CI-V USB ポート」などの設定を確かめてください'
          : heard ? '返事がありません。IC-705 の COM ポートは 2 つあります。もう片方（Serial Port A）を選んでください'
            : '返事がありません。本体の電源と「CI-V USB ポート」などの設定を確かめてください';
        disconnect();
        $('rigState').textContent = `IC-705: 未接続（${why}）`;
        return;
      }
      await send(civ(0x04));
      if (link !== l) return;
      startPoll();
      return;
    }
    if (Date.now() < holdUntil) $('rigState').textContent = 'IC-705: 接続中…（ほかのページが使用中なので待っています）';
    while (Date.now() < holdUntil && link === l) await sleep(200);
    if (link !== l) return;
    // あいさつ（ic705-bt と同じ）。はじめての端末は、本体を「相手の機器からペアリング」にしておく
    await send([0xFE, 0xF1, 0x00, 0x61, ...ascii(clientId()), 0xFD]);
    await sleep(50);
    await send([0xFE, 0xF1, 0x00, 0x62, ...ascii(APP_NAME.padEnd(16, ' ').slice(0, 16)), 0xFD]);
    await sleep(50);
    await send([0xFE, 0xF1, 0x00, 0x63, 0xEE, 0x39, 0x09, 0x10, 0xFD]);
    for (let i = 0; i < 30 && !granted && link === l; i++) await sleep(100);
    if (link !== l) return;
    await readRig();
    if (link !== l) return;
    startPoll();
  } catch (e) {
    const mine = pending === l || link === l;
    if (pending === l) pending = null;
    if (link === l) link = null;
    l.close();
    if (!mine) return;   // 途中でやめた・切ったあとの失敗は知らせない
    showRig();
    $('rigState').textContent = e.name === 'NotFoundError' ? 'IC-705: 未接続'
      : usb && (e.name === 'InvalidStateError' || e.name === 'NetworkError' || e.name === 'SecurityError')
        ? 'IC-705: 未接続（ほかのページかアプリが IC-705 の USB を使っています。閉じてから、もう一度つないでください）'
        : 'IC-705: 未接続（つなげませんでした: ' + e.message + '）';
  }
}
// 周波数とモードを 1 回読む。Bluetooth では、本体の返事が次の命令を送るまで本体の中にとどまり、1 つ遅れで届くことがある
// （2026-12-22 に ic705-bt で実機で確認）。そのままだとモードの返事が次の回（1 秒後）まで来ず、バンドを変えた直後に
// 前のモードで記録してしまうので、返事が来なければ害のない読み出し（19 00 = 無線機の ID。返事は使わない）を送って押し出す
async function readRig() {
  const l = link, bt = linkKind === 'bt';
  await send(civ(0x03));
  if (bt) await sleep(45);   // 続けて送ると本体が命令を落とすことがある
  if (link !== l) return;
  gotMode = false;
  await send(civ(0x04));
  if (!bt) return;
  await sleep(60);
  if (!gotMode && link === l && Date.now() >= holdUntil) await send(civ(0x19, 0x00));
}
let pollBusy = false;
function startPoll() { clearInterval(pollTimer); pollTimer = setInterval(poll, POLL_MS); }
// IC-705 コントローラー（ic705-bt）からの「少し待って」（2026-11-18 ユーザーの希望）。
// 同じ IC-705 を 2 つのページで分け合うと、コントローラーの時間のかかる命令（バンドの記憶を読む・CW の文章）の返事が来なくなったので、
// その間だけ読み出しを止める。同じパソコン・同じブラウザー・同じアドレスのページからだけ届く（BroadcastChannel。インターネットへは出ない）。
// 合図が止まっても、最後の「待って」から 8 秒（最長 15 秒）で自分で再開する（コントローラーが途中で閉じられても止まったままにならないように）。
let holdUntil = 0;
if (typeof BroadcastChannel === 'function') {
  new BroadcastChannel('ic705-civ').addEventListener('message', (e) => {
    const m = e.data || {};
    if (m.type === 'hold') holdUntil = Date.now() + Math.min(15000, Math.max(0, Number(m.ms) || 0));
    else if (m.type === 'release') holdUntil = 0;
  });
}
async function poll() {
  if (!link || Date.now() < holdUntil) return;
  if (++missed === MISS_MAX) showRig();   // 返事が来れば parser が 0 に戻す
  if (pollBusy) return;
  pollBusy = true;
  try { await readRig(); } catch (e) { /* 次の回にまた読む */ }
  finally { pollBusy = false; }
}
function disconnect() {
  const l = link;
  link = null;
  clearInterval(pollTimer);
  if (l) l.close();
  showRig();
  $('rigState').textContent = 'IC-705: 未接続';
}
function onClosed(l) {
  if (link !== l) return;
  link = null;
  clearInterval(pollTimer);
  showRig();
  $('rigState').textContent = 'IC-705: 切断（もう一度「IC-705 に接続」を押してください）';
}
$('connBtn').addEventListener('click', () => connect(false));
// つなぎ方を変えたら覚える。つないでいる間は変えられない
$('connKind').addEventListener('change', () => { syncDb(); db.conn = $('connKind').value; saveDb(); });
// メモ以外の入力欄: 打ったそばから全角を半角に直す（日本語入力の変換中は待ち、確定したときに直す）。
// キーボードを半角に固定することはウェブページからはできないので、なるべく英数字のキーボードが出るヒント（inputmode="url"）と、
// 自動の言葉の直し・候補を止める指定だけ付ける（効くかはキーボードしだい）
document.querySelectorAll('input:not(#comment):not(#eComment)').forEach((el) => {
  if (el.type && el.type !== 'text') return;
  if (!el.hasAttribute('inputmode')) el.setAttribute('inputmode', 'url');
  el.setAttribute('spellcheck', 'false');
  el.setAttribute('autocorrect', 'off');
  const fix = () => {
    const v = toHalf(el.value);
    if (v === el.value) return;
    const pos = el.selectionStart;
    el.value = v;
    try { if (pos !== null) el.setSelectionRange(pos, pos); } catch (e) { /* 位置を戻せない欄 */ }
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  el.addEventListener('input', (e) => { if (!e.isComposing) fix(); });
  el.addEventListener('compositionend', () => setTimeout(fix, 0));
});
// 記録の画面・運用の情報の画面・交信を直す画面の入力欄: ほかの所から押して入ったときは中の文字を全部選ぶ（打てばそのまま置き換わる）。
// もう一度同じ欄を押したら、ふつうどおり押した所にカーソルを置く（2026-12-04 ユーザーの希望）。
// パソコン（マウス）: 本当に全部選ぶ。押した瞬間（mousedown）に入り、離したとき（mouseup）に選択が消えるので、入った直後の mouseup だけ止める。
// スマホ（指）: 本当に選ぶと Android の「切り取り・コピー・貼り付け」が出て、2 回目に押しても選んだままになる（2026-12-04 ユーザーが見つけた）。
//   そこで見た目だけ選んだ色（.allsel）にしておき、打ち始めた瞬間（beforeinput）に全部選んで置き換える。
//   2 回目に押したら色を消すだけ（カーソルは Android がふつうに押した所に置く）。
let lastPointer = '';
document.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType; }, true);
const touchLike = () => (lastPointer ? lastPointer !== 'mouse' : matchMedia('(pointer: coarse)').matches);
// 文字の幅を、入力欄と同じ字で測り、文字のところだけ青く塗る位置と大きさを決める（2026-12-05 ユーザーの希望。前は欄全体が青かった）
const measureCtx = document.createElement('canvas').getContext('2d');
function paintSel(el) {
  const cs = getComputedStyle(el);
  measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const text = cs.textTransform === 'uppercase' ? el.value.toUpperCase() : el.value;
  const fs = parseFloat(cs.fontSize) || 17;
  const ls = parseFloat(cs.letterSpacing) || 0; // 'normal' は 0
  const pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
  const room = Math.max(0, el.clientWidth - pl - pr);
  const w = Math.min(measureCtx.measureText(text).width + ls * text.length, room + el.scrollLeft) - el.scrollLeft;
  el.style.setProperty('--selx', pl + 'px');
  el.style.setProperty('--selw', Math.max(0, Math.ceil(w) + 1) + 'px');
  el.style.setProperty('--selh', Math.round(fs * 1.3) + 'px');
}
document.querySelectorAll('#logView input:not([type=checkbox]), #infoView input, #qsoDlg input').forEach((el) => {
  let fresh = false, armed = false;
  const disarm = () => { armed = false; el.classList.remove('allsel'); };
  el.addEventListener('focus', () => {
    fresh = true;
    if (touchLike()) { armed = el.value !== ''; el.classList.toggle('allsel', armed); if (armed) { el.scrollLeft = 0; paintSel(el); } return; }
    el.select(); setTimeout(() => { if (fresh) el.select(); }, 0);
  });
  el.addEventListener('mouseup', (e) => { if (fresh && !armed) e.preventDefault(); });
  el.addEventListener('click', () => {
    if (fresh) { fresh = false; if (!armed) el.select(); return; } // 入ったのと同じひと押し
    disarm();                                                       // 2 回目: カーソルを置く（スマホは色を消すだけ）
  });
  el.addEventListener('beforeinput', (e) => {
    if (!armed) return;
    disarm();
    const t = e.inputType || '';
    if (e.cancelable && (t.startsWith('insert') || t.startsWith('delete'))) { // 中身を自分で置き換える（確実）
      e.preventDefault();
      let v = t.startsWith('delete') ? '' : (e.data ?? (e.dataTransfer ? e.dataTransfer.getData('text/plain') : '') ?? '');
      const max = el.maxLength > 0 ? el.maxLength : Infinity;
      v = v.slice(0, max);
      el.value = v; el.setSelectionRange(v.length, v.length);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: t, data: e.data }));
      return;
    }
    el.setSelectionRange(0, el.value.length); // 日本語入力の変換中など止められないとき: 全部選んでから入れてもらう
  });
  el.addEventListener('blur', () => { fresh = false; disarm(); });
  el.addEventListener('keydown', () => { if (!armed) fresh = false; }); // プログラムで入ったあと打ち始めたら、次に押したときはカーソルを置く
});
// 「デモ」ボタンは 2026-11-25 になくした（ユーザーの希望。ログに入るのは周波数とモードだけで、試す価値が小さい）。
// にせものの無線機（DemoLink・connect(true)）は、自動テストで接続の流れを確かめるために残してある

// ===================== はじめ =====================
$('qsoForm').addEventListener('submit', (e) => { e.preventDefault(); logQso(); });
// 入力を消す: つまみを右の端（4 分の 3 より先）まですべらせて離したときだけ消す。押しただけ・少し動かしただけでは消えない（2026-11-24 ユーザーの希望）
(() => {
  const box = $('clearSlide'), thumb = box.querySelector('.sthumb');
  const MIN = 3;
  let drag = null;
  const maxPos = () => box.clientWidth - thumb.offsetWidth - 3;
  // タブレットでは html に zoom がかかる（style.css）。指の動き（画面の px）を CSS の px に直す
  const uiZoom = () => parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  box.addEventListener('pointerdown', (e) => {
    try { box.setPointerCapture(e.pointerId); } catch (err) { /* 無視 */ }
    drag = { x: e.clientX, z: uiZoom(), pos: MIN, max: maxPos() };
    box.classList.add('dragging');
  });
  box.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.pos = Math.max(MIN, Math.min(drag.max, MIN + (e.clientX - drag.x) / drag.z));
    thumb.style.left = drag.pos + 'px';
    const armed = drag.pos >= MIN + (drag.max - MIN) * 0.75;
    box.classList.toggle('armed', armed);
    box.setAttribute('aria-valuenow', String(Math.round((drag.pos - MIN) / Math.max(1, drag.max - MIN) * 100)));
  });
  const end = () => {
    if (!drag) return;
    const d = drag; drag = null;
    box.classList.remove('dragging', 'armed');
    thumb.style.left = '';
    box.setAttribute('aria-valuenow', '0');
    if (d.pos >= MIN + (d.max - MIN) * 0.75) { clearEntry(); showMsg('入力を消しました'); }
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
})();
$('call').addEventListener('input', updateDupe);
$('freq').addEventListener('input', () => { onFreqChanged(); rememberForm(); });
$('freq').addEventListener('change', () => { const f = freqNorm($('freq').value); if (f) $('freq').value = f; onFreqChanged(); rememberForm(); });
$('mode').addEventListener('change', () => { setDefaultRst(); updateDupe(); rememberForm(); });
for (const id of ['rstS', 'rstR']) $(id).addEventListener('input', () => { rstTouched = true; });

function tick() {
  const d = new Date();
  $('utcNow').textContent = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} UTC`;
  // 日本時間（UTC+9）。スマホの時刻設定（海外など）に関係なく 9 時間足して出す
  const j = new Date(d.getTime() + 9 * 3600e3);
  $('jstNow').textContent = `（日本 ${p2(j.getUTCHours())}:${p2(j.getUTCMinutes())}）`;
}
tick();
setInterval(tick, 1000);

loadDb();
if (db.cur && !curAct()) db.cur = null;
// 前の版の設定を引き継ぐ（2026-12-10）。「POTA 用（公園ごと）」→ 従来の方法でも書き出す。
// UTC の日付ごとは「SOTA 用」と「日付ごとに分ける」が両方チェックありのときだけ（ほかは なし。急にファイルが増えないように）
if (db.exportMode !== undefined) { db.exPota = db.exSota = db.exportMode === 'all'; delete db.exportMode; }
if (db.sotaSplit !== undefined) { db.exSotaDay = db.sotaSplit !== 'one'; delete db.sotaSplit; }
if (db.exPota !== undefined || db.exSota !== undefined || db.exSotaDay !== undefined) {
  db.exLegacy = !!db.exPota; db.exUtc = !!(db.exSota && db.exSotaDay);
  delete db.exPota; delete db.exSota; delete db.exSotaDay;
}
showExOpts();
$('connKind').value = connKind();
// ほかのタブが記録を変えたら、画面も新しくする
function refreshFromOther() {
  syncDb();
  if (!needRender) return;
  needRender = false;
  showExOpts();
  if (!link && !pending) $('connKind').value = connKind();
  if (view === 'list') renderActList();
  else if (view === 'log') { if (curAct()) render(); else go('list'); }   // 開いていた運用がほかのタブで削除された
}
window.addEventListener('storage', (e) => { if (e.key === STORE || e.key === null) refreshFromOther(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshFromOther(); });
// 公園の欄: 打つたびに、読み取った公園を欄の下に出す
for (const [inp, note] of [['aParks', 'aParksNote'], ['potaRef', 'potaNote'], ['ePota', 'ePotaNote']]) $(inp).addEventListener('input', () => showRefNote(inp, note));
$('freq').value = db.form.freq || '';
$('mode').value = db.form.mode || 'CW';
setDefaultRst(true);
onFreqChanged();
render();
// はじめはいつも運用の一覧（メイン画面）
history.replaceState({ fieldlog: true, view: 'list' }, '');
showView('list');
renderActList();

// オフライン対応（電波の無い山でも開けるように、このページのファイルを端末に取っておく）
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
