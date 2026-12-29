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

# 最重要方針：「極限まで抽象度が高い」のに「議論の余地は多い」ヒント設計
プレイヤーから「1人分のヒントを読んだだけで状況や職業が推測できてしまう」というフィードバックが出ています。
以下のルールを**厳密に**守り、単体では絶対に具体像が結べないレベルまで抽象度を引き上げてください。

1. 【5W1H・固有名詞・直接動詞の完全封印】
   clues には以下の要素を一切含めないでください。
   - 職業・年齢・関係性・性別・動物種などの属性ワード（例：医者、夫婦、盲目、犯人、犬、子供 など）
   - 道具・場所・物質の直接名（例：氷、毒、エレベーター、病院、水、鍵、鏡、時計 など）
   - 結論に直結する行為の直接描写（例：殺した、自殺した、食べた、騙した、隠した、落ちた など）

2. 【概念・法則・変化・違和感だけで記述する】
   真相を構成する事実を「物理的性質・時間経過・因果のズレ・役割の対比・常識との矛盾」に翻訳してください。
   - NG（まだ具体的）：「視覚以外の感覚を頼りにしていた」→ 盲目だと即バレする
   - OK（極限抽象）：「周囲の状況を把握するための手段が、一般的な前提とは大きく異なっていた」
   - NG（まだ具体的）：「口にしたものに異変の原因があった」→ 毒か食べ物だと即バレする
   - OK（極限抽象）：「外部から取り込んだ要素が、事後の状態変化の直接的な引き金になっている」
   - NG（まだ具体的）：「時間が経つと形や状態が変わるものだった」→ 氷だと推測しやすい
   - OK（極限抽象）：「問題が発生した時点と確認された時点の間で、ある対象の存在形態そのものが失われていた」

3. 【情報量は落とさない（25〜50文字の論理的な一文）】
   抽象化しても「短い単語」や「ポエム」にはせず、他のプレイヤーの断片と噛み合ったときに「なるほど、それはあの事象のことか！」と論理的に接続できる**構造化された事実**を2件（1文ずつ）記述すること。
   - 1件目：状況の裏にある「構造・性質・制約・因果関係」
   - 2件目：一般的な思い込みを否定する「非対称性・例外・違和感（〇〇が成立していない、等）」

4. 【extraHint（追加ヒント）の役割】
   行き詰まった時だけ開ける「解像度を1段階だけ上げる問いかけ」にしてください。
   答えは書かず、「〇〇の前提を疑うと別の意味に見える」「AとBは同じ時間軸で起きていない可能性がある」のように、**思考の枠組みを壊すヒント**にすること。

5. 【出力前の自己チェック（厳守）】
   生成した各カードの clues を**単独で**読んだとき、職業・道具・トリックの具体名が1つでも連想できてしまう場合は、さらに上位概念の言葉に言い換えてから出力すること。

6. 【その他の制約】
   - privateCards はキー ${keys} の${n}人分だけを作ること。
   - 同じ情報を複数カードに重複させないこと。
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
