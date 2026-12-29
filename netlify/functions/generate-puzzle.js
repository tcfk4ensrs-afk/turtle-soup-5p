import * as cheerio from "cheerio";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};
const MODEL = "gemini-flash-latest";

const res = (statusCode, body) => ({ statusCode, headers: CORS, body: JSON.stringify(body) });

async function extractText(url) {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (TurtleSoupBot)" } });
  if (!r.ok) throw new Error(`URL取得に失敗しました (HTTP ${r.status})`);
  const $ = cheerio.load(await r.text());
  $("script, style, nav, footer, header, noscript, iframe, svg").remove();
  const title = $("title").first().text().trim();
  const body = $("main").text() || $("article").text() || $("body").text();
  return { title, text: body.replace(/\s+/g, " ").trim().slice(0, 3000) };
}

function buildPrompt(n, source) {
  const keys = Array.from({ length: n }, (_, i) => `"${i}"`).join(", ");
  const example = Array.from({ length: n }, (_, i) =>
    `    "${i}": { "clues": ["...", "..."], "extraHint": "..." }`).join(",\n");
  return `あなたは「ウミガメのスープ（水平思考クイズ）」の協力型ゲーム設計者です。
以下の素材をもとに、${n}人のプレイヤーが情報を持ち寄って真相を解くためのデータを作成してください。

# 最重要ルール（簡単になりすぎるのを絶対に防ぐこと）
1. 【依存構造の強制】
   真相に至るための「論理の鎖（ステップ1→ステップ2→…→真相）」をまず内部で${n}個の独立した要素（場所／人物の正体／過去の出来事／言葉の意味／物理的制約など）に分解し、それぞれを1人ずつに割り当ててください。
2. 【単体での無意味化】
   各プレイヤーの clues を単体で読んだとき、「何の話かよく分からない」「単なる風景・雑情報に見える」レベルまで抽象度・断片度を上げてください。
   ※「男は実は〇〇だった」「〇〇が原因で」といった、結論に直結する核心ワードは絶対に分けて配置し、1つのカードに複数の核心を書かないこと。
3. 【前提否定・制約の活用】
   clues のうちいくつかは、「〇〇ではない」「△△は通常の意味ではない」「その場に□□は存在しない」といった**思い込みを否定する情報**にしてください。
4. 【extraHint（追加ヒント）の役割】
   通常の clues ではどうしても繋がらないときだけ開ける「橋渡しヒント」にしてください。ただし、これを開けても答えそのものを直接書かないこと。
5. 【禁止事項】
   - 同じ情報を複数カードに重複させないこと。
   - clues や extraHint に、question.answer の文章や核心フレーズをそのまま含めないこと。
   - privateCards はキー ${keys} の${n}人分だけを作ること。
   - すべて日本語で書くこと。

# 出力形式（このJSONのみを出力）
{
  "question": { "title": "...", "publicText": "...", "answer": "..." },
  "privateCards": {
${example}
  }
}

# 素材
${source}`;
}

function normalize(data, n) {
  if (!data?.question?.publicText || !data?.question?.answer || !data?.privateCards) {
    throw new Error("AIの出力形式が不正です");
  }
  const cards = {};
  for (let i = 0; i < n; i++) {
    const c = data.privateCards[String(i)] || data.privateCards[i] || {};
    const clues = Array.isArray(c.clues) ? c.clues.map(String).slice(0, 2) : [];
    while (clues.length < 2) clues.push("（ヒントなし）");
    cards[String(i)] = { clues, extraHint: String(c.extraHint || "（追加ヒントなし）") };
  }
  return {
    question: {
      title: String(data.question.title || "無題の問題"),
      publicText: String(data.question.publicText),
      answer: String(data.question.answer),
    },
    privateCards: cards,
  };
}

export const handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: CORS, body: "" };
  if (event.httpMethod !== "POST") return res(405, { error: "Method Not Allowed" });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res(500, { error: "GEMINI_API_KEY が設定されていません" });

  try {
    const { url, manualTitle, manualQuestion, manualAnswer, playerCount } = JSON.parse(event.body || "{}");
    const n = [3, 4, 5].includes(Number(playerCount)) ? Number(playerCount) : 5;

    let source = "";
    if (manualQuestion || manualAnswer) {
      source = `タイトル: ${manualTitle || ""}\n問題文: ${manualQuestion || ""}\n答え: ${manualAnswer || ""}`;
    } else if (url) {
      if (!/^https?:\/\//i.test(url)) return res(400, { error: "URLが不正です" });
      const { title, text } = await extractText(url);
      source = `ページタイトル: ${title}\n本文:\n${text}`;
    } else {
      return res(400, { error: "url または manualQuestion/manualAnswer が必要です" });
    }

    const gRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: buildPrompt(n, source) }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.8 },
        }),
      }
    );
    if (!gRes.ok) return res(502, { error: `Gemini APIエラー (${gRes.status})`, detail: await gRes.text() });

    const gJson = await gRes.json();
    const text = gJson?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    const cleaned = text.replace(/^```(?:json)?\s*|\s*```$/g, "");
    return res(200, normalize(JSON.parse(cleaned), n));
  } catch (e) {
    return res(500, { error: e.message || "サーバーエラー" });
  }
};
