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

function buildPrompt(n, source, gameMode = "coop") {
  const isLie = gameMode === "lie";
  const isNoise = gameMode === "noise";
  const keys = Array.from({ length: n }, (_, i) => `"${i}"`).join(", ");
  const example = Array.from({ length: n }, (_, i) => {
    if (isLie) {
      return `    "${i}": { "clues": ["...", "..."], "extraHint": "...", "ngWords": ["...", "..."], "bluffTips": ["..."] }`;
    }
    if (isNoise) {
      return `    "${i}": { "clues": ["本当のヒント1", "本当のヒント2"], "noiseClue": "関係ないノイズ1件", "extraHint": "...", "ngWords": ["...", "..."] }`;
    }
    return `    "${i}": { "clues": ["...", "..."], "extraHint": "...", "ngWords": ["...", "..."] }`;
  }).join(",\n");

  const lieSection = isLie ? `
# 【嘘モード（対戦・ブラフ）】追加ルール
このゲームは「自分だけが真相にたどり着く」ことを目指す対戦モードです。各プレイヤーは自分の情報を話すとき、わざと嘘をまぜても構いません。
- clues（本当の情報２件）と extraHint は、上のルールどおり「やさしい日本語でぼかした、単体では答えが分からない断片」にすること。
- 各カードに bluffTips（1〜2件）を追加すること。
  - 内容：「あなたの clues のうち、どの部分をどう言い換えて嘘をつくと、他の人の推理をミスリードしつつ、自分だけは正しいピースを集められるか」という具体的なアドバイス。
  - 例：「『あとから見たときなくなっていた』の部分を、『最初からそこに置かれていなかった』と言って、ものが消えた事実を隠そう」
  - 中学生でもすぐ使える、やさしい話し言葉の口調で書くこと。
  - bluffTips にも真相の答えそのものを直接書かないこと。
` : "";

  const noiseSection = isNoise ? `
# 【ノイズ混入モード】追加ルール
このゲームでは、各プレイヤーに配られる3つの情報のうち**1つだけ関係ない情報（ノイズ）**が混ざっています。
- clues には**本当の情報（真相に繋がる断片）を2件**だけ入れること。
- 別に noiseClue として**ノイズ（事件とは無関係な事実、または勘違いしやすいミスリード情報）を1件**作ること。
- プレイヤー本人にもどれがノイズか分からないようにするため、noiseClue は clues の2件と**口調・文字数・ぼかし方・雰囲気を完全に揃える**こと。
` : "";

  return `あなたは「ウミガメのスープ（水平思考クイズ）」の${isLie ? "対戦・ブラフ型" : isNoise ? "ノイズ混入型" : "協力型"}ゲーム設計者です。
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

4. 【NGワード（全モード共通・必須）】
   各カードに ngWords（2〜3個）を必ず設定してください。
   - そのプレイヤーの clues${isNoise ? "（noiseClue も含む）" : ""} に含まれている「話の軸になる大事な言葉」や、説明するときについ口に出したくなる言葉を選ぶこと。
   - 1文字の助詞や一般的すぎる言葉（「こと」「もの」「人」など）は避けること。

5. 【extraHint（追加ヒント）】
   行き詰まった時だけ開ける、やさしい問いかけにしてください。
   答えは書かず、「〇〇という言葉の意味を疑ってみよう」「××は、みんなの想像とは別のものかも？」のように、考え方を切り替えるひと言にすること。

6. 【その他のルール】
- privateCards はキー ${keys} の${n}人分だけを作ること。
  - 同じ情報を複数の人に重複させないこと。
  - すべて自然な日本語で書くこと。
${lieSection}${noiseSection}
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

function normalize(data, n, gameMode) {
  if (!data?.question?.publicText || !data?.question?.answer || !data?.privateCards) {
    throw new Error("AIの出力形式が不正です");
  }
  const cards = {};
  for (let i = 0; i < n; i++) {
    const c = data.privateCards[String(i)] || data.privateCards[i] || {};
    const baseClues = Array.isArray(c.clues) ? c.clues.map(String).slice(0, 2) : [];
    while (baseClues.length < 2) baseClues.push("（ヒントなし）");

    const ngWords = Array.isArray(c.ngWords)
      ? c.ngWords.filter((w) => w != null && String(w).trim()).map((w) => String(w).trim()).slice(0, 3)
      : [];

    const bluffTips = Array.isArray(c.bluffTips)
      ? c.bluffTips.filter((t) => t != null && String(t).trim()).map(String).slice(0, 2)
      : (typeof c.bluffTips === "string" && c.bluffTips.trim() ? [c.bluffTips.trim()] : []);

    let clues = baseClues;
    let noiseIndex = -1;

    if (gameMode === "noise") {
      const noise = String(c.noiseClue || "").trim();
      const items = [
        ...baseClues.map((text) => ({ text, isNoise: false })),
        ...(noise ? [{ text: noise, isNoise: true }] : []),
      ];
      // 本人にどれがノイズか分からないようランダムにシャッフル
      for (let j = items.length - 1; j > 0; j--) {
        const k = Math.floor(Math.random() * (j + 1));
        [items[j], items[k]] = [items[k], items[j]];
      }
      clues = items.map((x) => x.text);
      noiseIndex = items.findIndex((x) => x.isNoise);
    }

    cards[String(i)] = {
      clues,
      extraHint: String(c.extraHint || "（追加ヒントなし）"),
      ngWords,
      bluffTips: gameMode === "lie" ? bluffTips : [],
      noiseIndex,
    };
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
    const { url, manualTitle, manualQuestion, manualAnswer, playerCount, gameMode: rawMode } = JSON.parse(event.body || "{}");
    const n = [3, 4, 5].includes(Number(playerCount)) ? Number(playerCount) : 5;
    const gameMode = ["coop", "lie", "noise"].includes(rawMode) ? rawMode : "coop";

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
          contents: [{ role: "user", parts: [{ text: buildPrompt(n, source, gameMode) }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.8 },
        }),
      }
    );
    if (!gRes.ok) return res(502, { error: `Gemini APIエラー (${gRes.status})`, detail: await gRes.text() });

    const gJson = await gRes.json();
    const text = gJson?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    const cleaned = text.replace(/^```(?:json)?\s*|\s*```$/g, "");
    const result = normalize(JSON.parse(cleaned), n, gameMode);
    return res(200, { ...result, gameMode });
  } catch (e) {
    return res(500, { error: e.message || "サーバーエラー" });
  }
};
