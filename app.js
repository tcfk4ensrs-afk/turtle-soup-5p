import { auth, db } from "./firebase-config.js";
import { signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  ref, get, set, update, onValue, onDisconnect, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

// ===== 設定 =====
// GitHub Pages から叩く場合は "https://<your-site>.netlify.app/.netlify/functions/generate-puzzle" に変更
export const FUNCTIONS_BASE_URL = "/.netlify/functions/generate-puzzle";
const DEFAULT_COUNT = 5;
const VALID_COUNTS = [3, 4, 5];

// ===== 状態 =====
const S = {
  uid: null, roomId: null,
  meta: null, question: null, players: {},
  myCard: null, unsubs: [], cardUnsub: null,
  timerId: null, secretHidden: false,
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const roomRef = (p = "") => ref(db, `rooms/${S.roomId}${p ? "/" + p : ""}`);
const isHost = () => S.meta?.hostUid === S.uid;
const playerCount = () => (VALID_COUNTS.includes(Number(S.meta?.playerCount)) ? Number(S.meta.playerCount) : DEFAULT_COUNT);
const VALID_MODES = ["coop", "lie", "noise"];
const gameMode = () => (VALID_MODES.includes(S.meta?.gameMode) ? S.meta.gameMode : "coop");
const MODE_LABEL = { coop: "🤝 協力モード", lie: "🎭 嘘モード", noise: "🌀 ノイズ混入モード" };
const MODE_SHORT = { coop: "協力", lie: "嘘", noise: "ノイズ" };

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2400);
}

function show(view) {
  ["view-entry", "view-lobby", "view-game", "view-answering", "view-reveal"].forEach((v) => ($(v).hidden = v !== view));
  window.scrollTo(0, 0);
}

function genRoomId() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
}

function getName() {
  const name = $("input-name").value.trim();
  if (!name) { toast("プレイヤー名を入力してください"); $("input-name").focus(); return null; }
  localStorage.setItem("ts_name", name);
  return name;
}

// ===== 認証 =====
async function ensureAuth() {
  await signInAnonymously(auth);
  return new Promise((resolve) => {
    const off = onAuthStateChanged(auth, (u) => { if (u) { off(); resolve(u); } });
  });
}

// ===== 入室 =====
async function createRoom() {
  const name = getName(); if (!name) return;
  let id;
  for (let i = 0; i < 5; i++) {
    id = genRoomId();
    const snap = await get(ref(db, `rooms/${id}/meta`)).catch(() => null);
    if (!snap || !snap.exists()) break;
  }
  S.roomId = id;
  await set(roomRef("meta"), {
    status: "lobby", hostUid: S.uid, createdAt: Date.now(),
    durationSec: 600, timerEndAt: 0, playerCount: DEFAULT_COUNT, gameMode: "coop",
  });
  await enterRoom(name);
}

async function joinRoom(e) {
  e?.preventDefault();
  const name = getName(); if (!name) return;
  const id = $("input-room").value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(id)) return toast("部屋IDは4桁の英数字です");
  S.roomId = id;
  try {
    const meta = (await get(roomRef("meta"))).val();
    if (!meta) { S.roomId = null; return toast("部屋が見つかりません"); }
    const players = (await get(roomRef("players"))).val() || {};
    const max = VALID_COUNTS.includes(Number(meta.playerCount)) ? Number(meta.playerCount) : DEFAULT_COUNT;
    if (!players[S.uid] && Object.keys(players).length >= max) {
      S.roomId = null; return toast(`満員です（${max}人）`);
    }
    await enterRoom(name);
  } catch (err) {
    console.error(err); S.roomId = null; toast("参加に失敗しました");
  }
}

async function enterRoom(name) {
  const pRef = roomRef(`players/${S.uid}`);
  const existing = (await get(pRef)).val();
  await set(pRef, {
    name, ready: existing?.ready ?? false,
    roleIndex: existing?.roleIndex ?? -1,
    extraHintOpened: existing?.extraHintOpened ?? false,
    myAnswer: existing?.myAnswer ?? "",
    answerSubmitted: existing?.answerSubmitted ?? false,
    connected: true, lastSeen: Date.now(),
    joinedAt: existing?.joinedAt ?? Date.now(),
  });
  onDisconnect(pRef).update({ connected: false, lastSeen: serverTimestamp() });

  localStorage.setItem("ts_room", S.roomId);
  const url = new URL(location.href);
  url.searchParams.set("room", S.roomId);
  history.replaceState(null, "", url);
  subscribe();
}

function subscribe() {
  unsubscribe();
  S.unsubs.push(onValue(roomRef("meta"), (s) => {
    S.meta = s.val();
    if (!S.meta) { toast("部屋が削除されました"); return leaveRoom(); }
    render();
  }));
  S.unsubs.push(onValue(roomRef("question"), (s) => { S.question = s.val(); render(); }));
  S.unsubs.push(onValue(roomRef("players"), (s) => { S.players = s.val() || {}; render(); }));
}

function unsubscribe() {
  S.unsubs.forEach((u) => u()); S.unsubs = [];
  if (S.cardUnsub) { S.cardUnsub(); S.cardUnsub = null; }
  clearInterval(S.timerId);
}

async function leaveRoom() {
  if (S.roomId && S.uid) {
    onDisconnect(roomRef(`players/${S.uid}`)).cancel();
    await update(roomRef(`players/${S.uid}`), { connected: false, lastSeen: Date.now() }).catch(() => {});
  }
  unsubscribe();
  S.roomId = null; S.meta = null; S.question = null; S.players = {}; S.myCard = null;
  localStorage.removeItem("ts_room");
  const url = new URL(location.href); url.searchParams.delete("room"); history.replaceState(null, "", url);
  show("view-entry");
}

// ===== 描画 =====
function render() {
  if (!S.meta) return;
  const st = S.meta.status;
  if (st === "lobby") renderLobby();
  else if (st === "playing") renderGame();
  else if (st === "answering") renderAnswering();
  else if (st === "reveal") renderReveal();
}

function sortedPlayers() {
  return Object.entries(S.players).sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
}

function renderLobby() {
  show("view-lobby");
  $("input-my-answer").value = "";
  if (S.cardUnsub) { S.cardUnsub(); S.cardUnsub = null; S.myCard = null; }
  clearInterval(S.timerId);
  const n = playerCount();
  const list = sortedPlayers();
  $("lobby-room-id").textContent = S.roomId;
  $("lobby-count").textContent = `${list.length} / ${n}`;
  $("lobby-players").innerHTML = list.map(([uid, p], i) => `
    <li>
      <span class="dot ${p.connected ? "on" : ""}" title="${p.connected ? "接続中" : "切断"}"></span>
      <span class="pname">${esc(p.name)}${uid === S.uid ? "（あなた）" : ""}</span>
      ${uid === S.meta.hostUid ? '<span class="badge host">HOST</span>' : ""}
      ${i >= n ? '<span class="badge over">観戦</span>' : ""}
      <span class="badge ${p.ready ? "ready" : ""}">${p.ready ? "準備完了" : "待機中"}</span>
    </li>`).join("");

  const me = S.players[S.uid];
  $("btn-ready").classList.toggle("on", !!me?.ready);
  $("btn-ready").textContent = me?.ready ? "✔ 準備完了" : "準備完了";

  const host = isHost();
  $("host-area").hidden = !host;
  $("guest-wait").hidden = host;
  if (!host) {
    const ml = MODE_LABEL[gameMode()];
    $("guest-wait").textContent = S.question
      ? `お題「${S.question.title}」準備済み／${ml}・${n}人プレイ。開始を待っています…`
      : `${ml}・${n}人プレイ。ホストがお題を準備しています…`;
    return;
  }
  document.querySelectorAll('input[name="playerCount"]').forEach((r) => (r.checked = Number(r.value) === n));
  document.querySelectorAll('input[name="gameMode"]').forEach((r) => (r.checked = r.value === gameMode()));
  $("btn-generate").textContent = `✨ AIで${n}人分に分割生成（${MODE_SHORT[gameMode()]}）`;
  if (document.activeElement !== $("input-duration")) {
    $("input-duration").value = Math.round((S.meta.durationSec || 600) / 60);
  }
  $("btn-start").disabled = !S.question;
  renderPreview();
}

async function renderPreview() {
  const box = $("preview");
  if (!S.question) { box.hidden = true; return; }
  let cardsHtml = "";
  try {
    const cards = (await get(roomRef("privateCards"))).val() || {};
    cardsHtml = Object.keys(cards).sort().map((k) =>
      `<div>#${Number(k) + 1}: ${esc((cards[k].clues || []).join(" / "))}</div>`).join("");
  } catch { /* ルールで読めない場合は省略 */ }
  box.hidden = false;
  box.innerHTML = `<h3>${esc(S.question.title)}</h3><p>${esc(S.question.publicText)}</p>${cardsHtml}`;
}

function renderGame() {
  show("view-game");
  const me = S.players[S.uid] || {};
  const n = playerCount();
  const role = Number(me.roleIndex);
  const hasRole = Number.isInteger(role) && role >= 0 && role < n;

  $("game-title").textContent = S.question?.title || "";
  $("game-public").textContent = S.question?.publicText || "";
  $("my-card").hidden = !hasRole;
  $("spectator").hidden = hasRole;

  if (hasRole) {
    $("my-role").textContent = `#${role + 1} / ${n}`;
    if (!S.cardUnsub || S.cardUnsub._role !== role) {
      if (S.cardUnsub) S.cardUnsub();
      const off = onValue(roomRef(`privateCards/${role}`), (s) => { S.myCard = s.val(); renderMyCard(); },
        (err) => { console.error(err); toast("ヒントの読み込みに失敗しました"); });
      off._role = role; S.cardUnsub = off;
    }
    renderMyCard();
  }

  $("progress-list").innerHTML = sortedPlayers()
    .filter(([, p]) => p.roleIndex >= 0 && p.roleIndex < n)
    .sort((a, b) => a[1].roleIndex - b[1].roleIndex)
    .map(([, p]) => `
      <li>
        <span class="dot ${p.connected ? "on" : ""}"></span>
        <span class="pname">#${p.roleIndex + 1} ${esc(p.name)}</span>
        <span class="badge ${p.extraHintOpened ? "ready" : ""}">${p.extraHintOpened ? "🔓 追加ヒント開封" : "🔒 未開封"}</span>
      </li>`).join("");

  $("host-game").hidden = !isHost();
  startTimer();
}

function renderMyCard() {
  const c = S.myCard;
  const me = S.players[S.uid] || {};
  $("noise-note").hidden = gameMode() !== "noise";
  $("my-clues").innerHTML = (c?.clues || ["読み込み中…"]).map((x) => `<li>${esc(x)}</li>`).join("");

  const ngs = Array.isArray(c?.ngWords) ? c.ngWords : [];
  $("ng-box").hidden = !ngs.length;
  $("my-ng-words").innerHTML = ngs.map((w) => `<span class="ng-badge">${esc(w)}</span>`).join("");

  $("extra-box").hidden = !me.extraHintOpened;
  $("my-extra").textContent = c?.extraHint || "";
  $("btn-extra").disabled = !!me.extraHintOpened;
  $("btn-extra").textContent = me.extraHintOpened ? "✔ 追加ヒント開封済み" : "🔓 追加ヒントを開ける";

  const tips = Array.isArray(c?.bluffTips) ? c.bluffTips : [];
  $("bluff-box").hidden = !(gameMode() === "lie" && tips.length);
  $("my-bluffs").innerHTML = tips.map((t) => `<li>${esc(t)}</li>`).join("");
  applySecret();
}

function applySecret() {
  $("secret-body").classList.toggle("blur", S.secretHidden);
  $("secret-cover").hidden = !S.secretHidden;
  $("btn-toggle-secret").textContent = S.secretHidden ? "👁️ 表示する" : "🙈 伏せる";
}

function startTimer() {
  clearInterval(S.timerId);
  const tick = () => {
    const end = S.meta?.timerEndAt || 0;
    const total = (S.meta?.durationSec || 600) * 1000;
    const left = Math.max(0, end - Date.now());
    const sec = Math.ceil(left / 1000);
    const el = $("timer");
    el.textContent = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
    el.classList.toggle("warn", sec <= 120 && sec > 30);
    el.classList.toggle("danger", sec <= 30);
    $("timer-bar-fill").style.width = `${Math.min(100, (left / total) * 100)}%`;
    if (left <= 0) { el.textContent = "TIME UP"; clearInterval(S.timerId); }
  };
  tick();
  S.timerId = setInterval(tick, 1000);
}

function renderAnswering() {
  show("view-answering");
  clearInterval(S.timerId);
  $("ans-title").textContent = S.question?.title || "";
  $("ans-public").textContent = S.question?.publicText || "";

  const me = S.players[S.uid] || {};
  const submitted = !!me.answerSubmitted;
  $("ans-status-badge").textContent = submitted ? "✔ 提出済み" : "未提出";
  $("ans-status-badge").className = `pill ${submitted ? "pill-gold" : ""}`;
  $("btn-submit-answer").textContent = submitted ? "✏️ 回答を更新する" : "📨 回答を提出する";

  // 入力中でなく空欄のときだけ、提出済みの内容を復元
  const ta = $("input-my-answer");
  if (document.activeElement !== ta && !ta.value && me.myAnswer) ta.value = me.myAnswer;

  $("ans-progress-list").innerHTML = sortedPlayers().map(([uid, p]) => `
    <li>
      <span class="dot ${p.connected ? "on" : ""}"></span>
      <span class="pname">${esc(p.name)}${uid === S.uid ? "（あなた）" : ""}</span>
      <span class="badge ${p.answerSubmitted ? "ready" : ""}">${p.answerSubmitted ? "✔ 提出済み" : "記入中…"}</span>
    </li>`).join("");

  $("host-answering").hidden = !isHost();
}

async function renderReveal() {
  show("view-reveal");
  clearInterval(S.timerId);
  $("reveal-title").textContent = S.question?.title || "";
  $("reveal-answer").textContent = S.question?.answer || "";
  $("btn-next").hidden = !isHost();

  // みんなの回答
  $("reveal-answers").innerHTML = sortedPlayers().map(([, p]) => `
    <div class="reveal-item">
      <h3>${esc(p.name)}</h3>
      <p class="q-text">${p.myAnswer ? esc(p.myAnswer) : '<span class="muted">（未提出）</span>'}</p>
    </div>`).join("");

  const n = playerCount();
  const byRole = {};
  Object.values(S.players).forEach((p) => { if (p.roleIndex >= 0) byRole[p.roleIndex] = p.name; });

  // privateCards に存在する分だけ描画（ルールで全体読めない場合は個別に取得）
  let cards = {};
  try {
    cards = (await get(roomRef("privateCards"))).val() || {};
  } catch {
    const results = await Promise.all(Array.from({ length: n }, (_, i) =>
      get(roomRef(`privateCards/${i}`)).then((s) => [i, s.val()]).catch(() => [i, null])));
    results.forEach(([i, v]) => { if (v) cards[i] = v; });
  }
  const keys = Object.keys(cards).map(Number).filter((k) => k < n).sort((a, b) => a - b);
 $("reveal-cards").innerHTML = keys.length ? keys.map((k) => {
    const card = cards[k] || {};
    const noiseIdx = Number.isInteger(card.noiseIndex) ? card.noiseIndex : -1;
    const cluesHtml = (card.clues || []).map((c, idx) =>
      idx === noiseIdx
        ? `<li class="is-noise">${esc(c)}<span class="noise-tag">🌀 ノイズ</span></li>`
        : `<li>${esc(c)}</li>`
    ).join("");
    const ngHtml = Array.isArray(card.ngWords) && card.ngWords.length
      ? `<div class="ex ng-ex">🚫 NGワード：${card.ngWords.map(esc).join(" ／ ")}</div>` : "";
    const bluffHtml = Array.isArray(card.bluffTips) && card.bluffTips.length
      ? `<div class="ex bluff-ex">🎭 推奨されていた嘘：${card.bluffTips.map(esc).join(" ／ ")}</div>` : "";
    return `
    <div class="reveal-item">
      <h3>#${k + 1} ${esc(byRole[k] || "（担当なし）")}</h3>
      <ol>${cluesHtml}</ol>
      <div class="ex">追加ヒント：${esc(card.extraHint || "")}</div>
      ${ngHtml}
      ${bluffHtml}
    </div>`;
  }).join("")
    : '<p class="muted">ヒントを読み込めませんでした（セキュリティルールをご確認ください）</p>';
} // ← この「}」が抜けています！

// ===== ホスト操作 =====
async function setPlayerCount(n) {
  if (!isHost() || !VALID_COUNTS.includes(n)) return;
  await update(roomRef("meta"), { playerCount: n });
  if (S.question) toast(`${n}人に変更しました。お題を再生成してください`);
}

async function setGameMode(mode) {
  if (!isHost() || !VALID_MODES.includes(mode)) return;
  await update(roomRef("meta"), { gameMode: mode });
  if (S.question) toast(`${MODE_LABEL[mode]}に変更しました。お題を再生成してください`);
}

async function generate() {
  const n = playerCount();
  const mode = document.querySelector('input[name="mode"]:checked').value;
  const body = { playerCount: n, gameMode: gameMode() };
  if (mode === "url") {
    body.url = $("input-url").value.trim();
    if (!body.url) return toast("URLを入力してください");
  } else {
    body.manualTitle = $("input-m-title").value.trim();
    body.manualQuestion = $("input-m-question").value.trim();
    body.manualAnswer = $("input-m-answer").value.trim();
    if (!body.manualQuestion || !body.manualAnswer) return toast("問題文と答えを入力してください");
  }
  const st = $("gen-status");
  const btn = $("btn-generate");
  btn.disabled = true; st.className = "status"; st.textContent = `🧠 AIが${n}人分のヒントを生成中…（10〜30秒）`;
  try {
    const r = await fetch(FUNCTIONS_BASE_URL, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);

   const privateCards = {};
    for (let i = 0; i < n; i++) {
      const c = data.privateCards?.[i] || data.privateCards?.[String(i)] || {};
      const bluffTips = gameMode() === "lie" && Array.isArray(c.bluffTips) ? c.bluffTips : [];
      const ngWords = Array.isArray(c.ngWords) ? c.ngWords : [];
      const noiseIndex = gameMode() === "noise" && Number.isInteger(c.noiseIndex) ? c.noiseIndex : -1;
      privateCards[i] = {
        ownerUid: "",
        clues: c.clues || [],
        extraHint: c.extraHint || "",
        bluffTips,
        ngWords,
        noiseIndex,
      };
    }
   // 修正前：
    // await update(roomRef(), { question: data.question, privateCards });

    // 修正後：個別のノードに分けて書き込む
    await set(roomRef("question"), data.question);
    await Promise.all(
      Object.entries(privateCards).map(([roleIndex, card]) =>
        set(roomRef(`privateCards/${roleIndex}`), card)
      )
    );
    st.textContent = "✅ 生成完了！プレビューを確認してゲームを開始できます";
  } catch (e) {
    console.error(e);
    st.className = "status err"; st.textContent = `生成に失敗しました：${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

async function startGame() {
  if (!S.question) return toast("先にお題を生成してください");
  const n = playerCount();
  const mins = Math.max(1, Math.min(60, Number($("input-duration").value) || 10));
  const durationSec = mins * 60;
  const list = sortedPlayers();
  try {
    // 個別ノードへ書き込み（部屋全体への update はしない）
    await Promise.all(list.map(([uid], i) => {
      const role = i < n ? i : -1;
      const jobs = [update(roomRef(`players/${uid}`), { roleIndex: role, extraHintOpened: false })];
      if (role >= 0) jobs.push(set(roomRef(`privateCards/${role}/ownerUid`), uid));
      return Promise.all(jobs);
    }));
    for (let i = list.length; i < n; i++) await set(roomRef(`privateCards/${i}/ownerUid`), "");
    await update(roomRef("meta"), {
      durationSec,
      timerEndAt: Date.now() + durationSec * 1000,
      status: "playing",
    });
  } catch (e) { console.error(e); toast("開始に失敗しました"); }
}

async function backToLobby() {
  await update(roomRef("meta"), { status: "lobby", timerEndAt: 0 });
  await Promise.all(
    Object.keys(S.players).map((uid) =>
      update(roomRef(`players/${uid}`), {
        ready: false,
        extraHintOpened: false,
        myAnswer: "",
        answerSubmitted: false,
      }).catch((e) => console.error(e))
    )
  );
  $("input-my-answer").value = "";
}

// ===== イベント =====
function bind() {
  $("btn-create").onclick = () => createRoom().catch((e) => { console.error(e); toast("部屋の作成に失敗しました"); });
  $("form-join").onsubmit = joinRoom;
  $("btn-leave").onclick = leaveRoom;

  $("btn-copy-url").onclick = async () => {
    const url = new URL(location.href); url.search = `?room=${S.roomId}`;
    try { await navigator.clipboard.writeText(url.toString()); toast("共有URLをコピーしました"); }
    catch { prompt("このURLを共有してください", url.toString()); }
  };
  $("btn-ready").onclick = () => update(roomRef(`players/${S.uid}`), { ready: !S.players[S.uid]?.ready });

  document.querySelectorAll('input[name="playerCount"]').forEach((r) =>
    r.addEventListener("change", () => setPlayerCount(Number(r.value))));
  document.querySelectorAll('input[name="gameMode"]').forEach((r) =>
    r.addEventListener("change", () => setGameMode(r.value)));
  document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener("change", () => {
    const manual = r.value === "manual" && r.checked;
    $("mode-url").hidden = manual; $("mode-manual").hidden = !manual;
  }));
  $("input-duration").onchange = () => {
    const m = Math.max(1, Math.min(60, Number($("input-duration").value) || 10));
    update(roomRef("meta"), { durationSec: m * 60 });
  };
  $("btn-generate").onclick = generate;
  $("btn-start").onclick = startGame;

  const toggle = () => { S.secretHidden = !S.secretHidden; applySecret(); };
  $("btn-toggle-secret").onclick = toggle;
  $("secret-cover").onclick = toggle;
  $("secret-body").onclick = () => { if (!S.secretHidden) toggle(); };
  $("btn-extra").onclick = async () => {
    if (!confirm("追加ヒントを開けますか？（全員に開封したことが表示されます）")) return;
    await update(roomRef(`players/${S.uid}`), { extraHintOpened: true });
  };

  // ゲーム → 回答フェーズ（ホスト）
  $("btn-to-answering").onclick = () => {
    if (confirm("回答フェーズに移りますか？")) update(roomRef("meta"), { status: "answering" });
  };
  // 回答フェーズ → 議論に戻る（ホスト）
  $("btn-back-game").onclick = () => update(roomRef("meta"), { status: "playing" });
  // 回答提出（各自）
  $("btn-submit-answer").onclick = async () => {
    const text = $("input-my-answer").value.trim();
    if (!text) return toast("回答を入力してください");
    try {
      await update(roomRef(`players/${S.uid}`), { myAnswer: text, answerSubmitted: true });
      toast("回答を提出しました！");
    } catch (e) { console.error(e); toast("提出に失敗しました"); }
  };
  $("btn-reveal").onclick = () => { if (confirm("全員の回答と真相を公開しますか？")) update(roomRef("meta"), { status: "reveal" }); };
  $("btn-back-lobby").onclick = () => { if (confirm("ロビーに戻りますか？")) backToLobby(); };
  $("btn-next").onclick = backToLobby;

  setInterval(() => { if (S.roomId && S.uid) update(roomRef(`players/${S.uid}`), { lastSeen: Date.now(), connected: true }).catch(() => {}); }, 30000);
}

// ===== 起動 =====
async function main() {
  bind();
  $("input-name").value = localStorage.getItem("ts_name") || "";
  const qRoom = new URLSearchParams(location.search).get("room");
  const roomHint = (qRoom || localStorage.getItem("ts_room") || "").toUpperCase();
  if (roomHint) $("input-room").value = roomHint;

  try {
    const user = await ensureAuth();
    S.uid = user.uid;
  } catch (e) {
    console.error(e);
    $("loading").innerHTML = "<p>認証に失敗しました。Firebaseの匿名認証が有効か確認してください。</p>";
    return;
  }
  $("loading").hidden = true;

  // 既に参加済みの部屋なら自動復帰
  if (roomHint && localStorage.getItem("ts_name")) {
    try {
      S.roomId = roomHint;
      const [meta, me] = await Promise.all([get(roomRef("meta")), get(roomRef(`players/${S.uid}`))]);
      if (meta.exists() && me.exists()) { await enterRoom(me.val().name); return; }
    } catch { /* noop */ }
    S.roomId = null;
  }
  show("view-entry");
}

main();
