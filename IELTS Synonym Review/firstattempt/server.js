const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname)));

app.post('/generate', async (req, res) => {
  const { sentence, answer } = req.body;

  if (!sentence || !answer) {
    return res.status(400).json({ error: '请提供原句和答案句' });
  }

  const prompt = `你是一个雅思阅读同义替换题目专家。请严格执行以下两步操作。

===== 第一步：提取同义替换短语对 =====

对比以下两个句子，找出一对最核心的"同义替换短语"。

原文句: ${sentence}
答案句: ${answer}

定义：
- phrase_a = 原文句中的一个短语（2-4个词），该短语在答案句中被同义替换
- phrase_b = 答案句中的一个短语（2-4个词），该短语是对 phrase_a 的同义替换

约束：
- phrase_a 必须是原文句的连续子串
- phrase_b 必须是答案句的连续子串
- 两个短语表达相同含义，但用词不同

示例1：
  原文句: "The company experienced a rapid decline in profits."
  答案句: "profits decreased quickly"
  phrase_a = "rapid decline"
  phrase_b = "decreased quickly"

示例2：
  原文句: "Lightning damage costs American power companies more than $100 million a year."
  答案句: "does considerable damage to buildings during thunderstorms"
  phrase_a = "Lightning damage"
  phrase_b = "does considerable damage"

===== 第二步：生成题目 =====

基于第一步提取的 phrase_a 和 phrase_b，生成以下内容：

1. blanked_sentence = 将原文句中的 phrase_a 替换为 "____"，其他内容完全不变
2. correct_answer = phrase_b（来自答案句的同义替换短语）
3. 生成3个干扰项，每个干扰项必须是2-4个词的短语（不是完整句子），要求：
   - 与 phrase_b 词性和语法结构接近
   - 在雅思阅读上下文中具有迷惑性
   - 例如 correct_answer 是"decreased quickly"，干扰项可以是"increased sharply""remained stable""expanded rapidly"

===== 输出格式 =====

输出JSON（不要包含其他文字）：
{
  "phrase_a": "",
  "phrase_b": "",
  "blanked_sentence": "",
  "correct_answer": "",
  "options": []
}

检查清单：
[ ] phrase_a 是原文句的连续子串
[ ] phrase_b 是答案句的连续子串
[ ] blanked_sentence 将 phrase_a 替换为 "____"，其他内容不变
[ ] correct_answer === phrase_b
[ ] 每个选项是2-4个词的短语，不是完整句子
[ ] options 包含 correct_answer + 3个干扰项，共4项，顺序打乱`;

  try {
    const apiResponse = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.DEEPSEEK_API_KEY}`
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: '你是一个雅思阅读题目生成专家，只输出JSON，不要包含其他文字。' },
          { role: 'user', content: prompt }
        ],
        temperature: 0.7
      })
    });

    if (!apiResponse.ok) {
      const errorText = await apiResponse.text();
      return res.status(502).json({ error: `DeepSeek API 请求失败: ${apiResponse.status} ${errorText}` });
    }

    const data = await apiResponse.json();
    const content = data.choices[0].message.content;

    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return res.status(502).json({ error: 'API返回格式异常，无法解析JSON', raw: content });
    }

    const result = JSON.parse(jsonMatch[0]);

    result.phrase_a = result.phrase_a || '';
    result.phrase_b = result.phrase_b || '';
    result.correct_answer = result.correct_answer || result.phrase_b || '';
    result.blanked_sentence = result.blanked_sentence || '';

    const sentenceLower = sentence.toLowerCase();
    const answerLower = answer.toLowerCase();
    const phraseALower = result.phrase_a.toLowerCase();
    const phraseBLower = result.phrase_b.toLowerCase();

    const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    let validPhraseA = phraseALower && sentenceLower.includes(phraseALower);
    let validPhraseB = phraseBLower && answerLower.includes(phraseBLower);

    if (validPhraseA) {
      const regex = new RegExp(escapeRegex(phraseALower), 'i');
      const match = sentence.match(regex);
      const originalCasePhraseA = match ? match[0] : result.phrase_a;
      result.blanked_sentence = sentence.replace(regex, '____');
      result.phrase_a = originalCasePhraseA;
    } else {
      result.phrase_a = '';
    }

    if (!validPhraseB) {
      result.phrase_b = '';
    }

    if (!result.phrase_a || !result.phrase_b) {
      const wordsA = sentence.split(/\s+/);
      for (let len = Math.min(4, wordsA.length); len >= 2; len--) {
        for (let i = 0; i <= wordsA.length - len; i++) {
          const candidate = wordsA.slice(i, i + len).join(' ');
          const cl = candidate.toLowerCase();
          if (answerLower.includes(cl)) {
            result.phrase_a = candidate;
            result.phrase_b = candidate;
            break;
          }
        }
        if (result.phrase_a) break;
      }
      if (result.phrase_a) {
        result.blanked_sentence = sentence.replace(new RegExp(escapeRegex(result.phrase_a), 'i'), '____');
        result.correct_answer = result.phrase_b;
      } else {
        result.blanked_sentence = sentence;
      }
    }

    if (result.phrase_b) {
      result.correct_answer = result.phrase_b;
    }

    result.options = sanitizeOptions(result.options, result.correct_answer);

    res.json({
      phrase_a: result.phrase_a,
      phrase_b: result.phrase_b,
      blanked_sentence: result.blanked_sentence,
      correct_answer: result.correct_answer,
      options: result.options
    });

  } catch (error) {
    res.status(500).json({ error: '服务器内部错误: ' + error.message });
  }
});

function sanitizeOptions(options, correctAnswer) {
  const fillerPool = [
    'increased gradually', 'decreased slowly', 'remained constant',
    'fluctuated wildly', 'expanded rapidly', 'declined steadily',
    'improved slightly', 'dropped sharply', 'grew moderately',
    'fell dramatically', 'rose steadily', 'stabilized eventually',
    'narrowed significantly', 'widened considerably', 'shifted gradually',
    'recovered quickly', 'deteriorated slowly', 'surged ahead',
    'plummeted downward', 'soared upward'
  ];

  let cleaned = (options || [])
    .map(o => (typeof o === 'string' ? o.trim() : ''))
    .filter(o => o !== '');

  const seen = new Set();
  cleaned = cleaned.filter(o => {
    const lower = o.toLowerCase();
    if (seen.has(lower)) return false;
    seen.add(lower);
    return true;
  });

  if (cleaned.length > 4) {
    cleaned = cleaned.slice(0, 4);
  }

  while (cleaned.length < 4) {
    const fillers = fillerPool.filter(f => !seen.has(f.toLowerCase()));
    if (fillers.length === 0) break;
    const pick = fillers[Math.floor(Math.random() * fillers.length)];
    cleaned.push(pick);
    seen.add(pick.toLowerCase());
  }

  if (!cleaned.includes(correctAnswer)) {
    cleaned.pop();
    cleaned.push(correctAnswer);
  }

  for (let i = cleaned.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cleaned[i], cleaned[j]] = [cleaned[j], cleaned[i]];
  }

  return cleaned;
}

app.listen(PORT, () => {
  console.log(`服务器已启动: http://localhost:${PORT}`);
});