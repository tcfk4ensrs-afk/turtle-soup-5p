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

# 最重要方針：「やさしい日本語」で「ぼかす」
プレイヤー同士が声に出して読み上げ、楽しく議論できるようにしてください。
硬い熟語や論文っぽい言い回しは使わず、**中学生でもスッと意味が入る自然な日本語**で書きながら、1人分の情報だけでは答えにたどり着けないようにぼかしてください。

1. 【言葉づかいのルール（硬い表現の禁止）】
   - NG（硬すぎ）：「外部から取り込んだ要素が状態変化の引き金になっている」
   - NG（具体的すぎ）：「毒を飲んだ」
   - OK（やさしい＆ぼかす）：「口にした何かが、そのあと起きた異変のきっかけになっている」

   - NG（硬すぎ）：「対象の存在形態そのものが失われていた」
   - NG（具体的すぎ）：「氷が溶けてなくなっていた」
   - OK（やさしい＆ぼかす）：「あとから見たときには、最初そこにあったものがすっかりなくなっていた」

   - NG（硬すぎ）：「周囲の状況を把握するための手段が一般的な前提と異なっていた」
   - NG（具体的すぎ）：「彼は盲目だった」
   - OK（やさしい＆ぼかす）：「まわりの様子を知るやり方が、ふつうの人とはちょっと違っていた」

2. 【具体名・核心ワードの封印】
   clues には以下の言葉を直接入れないでください。
   - 職業・年齢・関係性・病気・障害の直接名（医者、夫婦、盲目、犯人 など）
   - 道具・場所・物質の直接名（氷、毒、エレベーター、病院、鍵、鏡 など）
   - 結論に直結する行動（殺した、自殺した、だました、隠した など）

3. 【情報の作り方（各2件）】
   それぞれのカードには、20〜40文字くらいの読みやすい1文を2つ入れてください。
   - 1つ目：裏にある事情や「ちょっとしたズレ・特徴」
   - 2つ目：「ふつうこう思うけど、実はちがう」というヒント

4. 【extraHint（追加ヒント）】
   行き詰まった時だけ開ける、やさしい問いかけにしてください。
   答えは書かず、「〇〇という言葉の意味を疑ってみよう」「××は、みんなの想像とは別のものかも？」のように、考え方を切り替えるひと言にすること。

5. 【その他のルール】
   - privateCards はキー ${keys} の${n}人分だけを作ること。
   - 同じ情報を複数の人に重複させないこと。
   - すべて自然な日本語で書くこと。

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
