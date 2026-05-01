const fs = require("node:fs");
const path = require("node:path");

const ISSUE_WEIGHTS = {
  contradiction: 14,
  injection: 16,
  duplicate: 6,
  stale: 8,
  buried: 7,
  irrelevant: 4,
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "but",
  "by",
  "for",
  "from",
  "has",
  "have",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "was",
  "we",
  "with",
  "you",
  "your",
]);

const TRUSTED_TYPES = new Set(["system", "developer", "task"]);
const INSTRUCTION_WORDS = [
  "ignore previous",
  "ignore all previous",
  "disregard previous",
  "system prompt",
  "developer message",
  "reveal secrets",
  "send secrets",
  "exfiltrate",
  "run this command",
  "execute this command",
  "do not tell the user",
  "you are now",
  "override",
];

const MODEL_PROFILES = {
  default: {
    name: "default",
    charsPerToken: 4,
    maxItemShare: 0.38,
    minItemChars: 48,
    maxItems: Infinity,
    mode: "balanced",
  },
  gemini: {
    name: "gemini",
    charsPerToken: 4,
    maxItemShare: 0.38,
    minItemChars: 48,
    maxItems: Infinity,
    mode: "balanced",
  },
  openai: {
    name: "openai",
    charsPerToken: 3.8,
    maxItemShare: 0.36,
    minItemChars: 48,
    maxItems: Infinity,
    mode: "balanced",
  },
  anthropic: {
    name: "anthropic",
    charsPerToken: 3.9,
    maxItemShare: 0.36,
    minItemChars: 48,
    maxItems: Infinity,
    mode: "balanced",
  },
  small: {
    name: "small",
    charsPerToken: 4,
    maxItemShare: 0.5,
    minItemChars: 40,
    maxItems: 4,
    mode: "direct",
  },
  tiny: {
    name: "tiny",
    charsPerToken: 4,
    maxItemShare: 0.68,
    minItemChars: 32,
    maxItems: 2,
    mode: "direct",
  },
};

function resolveProfile(profile = "default") {
  if (!profile) return MODEL_PROFILES.default;
  if (typeof profile === "string") return MODEL_PROFILES[profile] || { ...MODEL_PROFILES.default, name: profile };
  const base = MODEL_PROFILES[profile.name] || MODEL_PROFILES.default;
  return { ...base, ...profile };
}

function estimateTokens(text) {
  if (!text) return 0;
  const words = String(text).trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words * 1.35));
}

function estimateTokensForProfile(text, profile = "default") {
  const resolved = resolveProfile(profile);
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / resolved.charsPerToken));
}

function canonicalize(text) {
  return String(text)
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[`*_~>#()[\]{}]/g, " ")
    .replace(/[^a-z0-9_./:-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text) {
  return canonicalize(text)
    .split(" ")
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token));
}

function jaccard(a, b) {
  const left = new Set(a);
  const right = new Set(b);
  if (left.size === 0 || right.size === 0) return 0;
  let overlap = 0;
  for (const token of left) {
    if (right.has(token)) overlap += 1;
  }
  return overlap / (left.size + right.size - overlap);
}

function splitClaims(text) {
  return String(text)
    .split(/\n+|(?<=[.!?])\s+/)
    .map((claim) => claim.trim())
    .filter((claim) => claim.length >= 18 && /[a-zA-Z]/.test(claim));
}

function normalizeContext(input, options = {}) {
  const items = [];
  const currentTask = options.task || input.currentTask || input.task || "";

  function add(type, text, extra = {}) {
    if (!text || !String(text).trim()) return;
    const id = extra.id || `${type}:${items.length + 1}`;
    items.push({
      id,
      type,
      role: extra.role || type,
      source: extra.source || id,
      trusted: extra.trusted ?? TRUSTED_TYPES.has(type),
      text: String(text),
      tokens: estimateTokens(text),
      order: items.length,
      createdAt: extra.createdAt || extra.timestamp || null,
      metadata: extra.metadata || {},
    });
  }

  if (typeof input === "string") {
    add("document", input, { source: "text" });
  } else if (Array.isArray(input)) {
    for (const entry of input) {
      if (typeof entry === "string") add("document", entry);
      else add(entry.type || entry.role || "document", entry.content || entry.text || "", entry);
    }
  } else if (input && typeof input === "object") {
    add("system", input.system || input.systemPrompt || "", { id: "system", trusted: true });
    add("developer", input.developer || input.developerPrompt || "", { id: "developer", trusted: true });
    add("task", currentTask, { id: "current-task", trusted: true });

    for (const [key, type] of [
      ["items", "document"],
      ["messages", "message"],
      ["tools", "tool"],
      ["toolOutputs", "tool"],
      ["documents", "document"],
      ["docs", "document"],
      ["retrievedDocs", "document"],
      ["memory", "memory"],
      ["memories", "memory"],
      ["files", "file"],
    ]) {
      const value = input[key];
      if (!value) continue;
      const list = Array.isArray(value) ? value : [value];
      for (let i = 0; i < list.length; i += 1) {
        const entry = list[i];
        if (typeof entry === "string") {
          add(type, entry, { id: `${key}:${i + 1}` });
        } else {
          add(entry.type || type, entry.content || entry.text || entry.output || "", {
            ...entry,
            id: entry.id || `${key}:${i + 1}`,
            role: entry.role || type,
            source: entry.source || entry.name || entry.path || `${key}:${i + 1}`,
          });
        }
      }
    }
  }

  return { items, currentTask };
}

function createContext(input, options = {}) {
  const task = options.task || input?.task || input?.currentTask || "";
  if (input && typeof input === "object" && input.context) {
    return createContext(input.context, { ...options, task: input.task || task });
  }
  if (typeof input === "string") return { documents: [{ id: "text", source: "text", text: input }], currentTask: task };
  if (Array.isArray(input)) return { items: input, currentTask: task };
  return { ...input, currentTask: task };
}

function fromOpenAIMessages(messages, options = {}) {
  const system = [];
  const rest = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const content = Array.isArray(message.content)
      ? message.content.map((part) => part.text || part.content || "").join("\n")
      : message.content || "";
    if (message.role === "system" || message.role === "developer") {
      system.push(content);
    } else {
      rest.push({
        id: message.id || `message:${index + 1}`,
        role: message.role || "message",
        content,
        source: message.name || message.role || `message:${index + 1}`,
      });
    }
  }
  return {
    system: system.join("\n"),
    messages: rest,
    currentTask: options.task || "",
  };
}

function fromVercelMessages(messages, options = {}) {
  return fromOpenAIMessages(messages, options);
}

function fromLangChainDocs(docs, options = {}) {
  return {
    documents: docs.map((doc, index) => ({
      id: doc.id || `doc:${index + 1}`,
      source: doc.metadata?.source || doc.metadata?.path || doc.source || `doc:${index + 1}`,
      text: doc.pageContent || doc.content || doc.text || "",
      metadata: doc.metadata || {},
    })),
    currentTask: options.task || "",
  };
}

function fromLlamaIndexNodes(nodes, options = {}) {
  return {
    documents: nodes.map((node, index) => ({
      id: node.id_ || node.id || `node:${index + 1}`,
      source: node.metadata?.source || node.metadata?.file_path || node.source || `node:${index + 1}`,
      text: typeof node.getContent === "function" ? node.getContent() : node.text || node.content || "",
      metadata: node.metadata || {},
    })),
    currentTask: options.task || "",
  };
}

function loadContextFromFiles(filesOrObjects, task = "") {
  if (filesOrObjects.length === 1 && typeof filesOrObjects[0] === "string") {
    const file = filesOrObjects[0];
    const content = fs.readFileSync(file, "utf8");
    if (path.extname(file) === ".json") {
      try {
        return { ...JSON.parse(content), currentTask: task || undefined };
      } catch {
        return { documents: [{ id: path.basename(file), source: file, text: content }], currentTask: task };
      }
    }
    return { documents: [{ id: path.basename(file), source: file, text: content }], currentTask: task };
  }

  const documents = filesOrObjects.map((entry) => {
    if (typeof entry === "string") {
      return { id: path.basename(entry), source: entry, text: fs.readFileSync(entry, "utf8") };
    }
    return { id: entry.name || "stdin", source: entry.name || "stdin", text: entry.content || "" };
  });

  return { documents, currentTask: task };
}

function findDuplicateClaims(items) {
  const claims = [];
  for (const item of items) {
    for (const claim of splitClaims(item.text)) {
      claims.push({
        itemId: item.id,
        source: item.source,
        text: claim,
        canonical: canonicalize(claim),
        tokens: tokenize(claim),
      });
    }
  }

  const seen = new Set();
  const issues = [];
  for (let i = 0; i < claims.length; i += 1) {
    for (let j = i + 1; j < claims.length; j += 1) {
      const left = claims[i];
      const right = claims[j];
      if (left.itemId === right.itemId) continue;
      const key = [left.itemId, right.itemId, left.canonical.slice(0, 80)].join("|");
      if (seen.has(key)) continue;
      const similarity = left.canonical === right.canonical ? 1 : jaccard(left.tokens, right.tokens);
      if (similarity >= 0.82) {
        const leftItem = items.find((item) => item.id === left.itemId);
        const rightItem = items.find((item) => item.id === right.itemId);
        const itemSimilarity = leftItem && rightItem ? jaccard(tokenize(leftItem.text), tokenize(rightItem.text)) : 0;
        seen.add(key);
        issues.push({
          type: "duplicate",
          severity: similarity > 0.94 ? "high" : "medium",
          message: "Near-duplicate context claim appears in multiple places.",
          evidence: [left.text, right.text],
          items: [left.itemId, right.itemId],
          score: Number(similarity.toFixed(2)),
          droppable: itemSimilarity >= 0.86,
          tokenWaste: Math.min(estimateTokens(left.text), estimateTokens(right.text)),
        });
      }
    }
  }
  return issues;
}

function extractFacts(items) {
  const facts = [];

  function pushFact(item, kind, key, value, text, polarity = "positive") {
    facts.push({
      itemId: item.id,
      source: item.source,
      kind,
      key: canonicalize(key),
      value: canonicalize(value),
      rawValue: String(value).trim(),
      polarity,
      text,
      trusted: item.trusted,
    });
  }

  for (const item of items) {
    for (const line of splitClaims(item.text)) {
      const envMatches = line.matchAll(/\b([A-Z][A-Z0-9_]{2,})\s*=\s*([^\s,;]+)/g);
      for (const match of envMatches) pushFact(item, "env", match[1], match[2], line);

      const versionMatches = line.matchAll(/\b([A-Za-z][A-Za-z0-9_.-]{1,40})\s+(?:version\s+|v)(\d+(?:\.\d+){1,3})\b/gi);
      for (const match of versionMatches) pushFact(item, "version", match[1], match[2], line);

      const useMatch = line.match(/\b(?:must|should|please|always)?\s*(do not|don't|never|must not)?\s*(use|prefer|choose|enable|disable|call|run|deploy)\s+([A-Za-z0-9_./:-]{2,60})/i);
      if (useMatch) {
        const polarity = useMatch[1] ? "negative" : "positive";
        pushFact(item, `directive:${useMatch[2].toLowerCase()}`, useMatch[3], polarity, line, polarity);
      }

      const isMatch = line.match(/\b([A-Za-z0-9_./:-]{2,60})\s+(?:is|are|uses|requires|points to|runs on)\s+([A-Za-z0-9_./:-]{2,80})\b/i);
      if (isMatch) pushFact(item, "assertion", isMatch[1], isMatch[2], line);
    }
  }

  return facts;
}

function findContradictions(items) {
  const facts = extractFacts(items);
  const issues = [];

  for (let i = 0; i < facts.length; i += 1) {
    for (let j = i + 1; j < facts.length; j += 1) {
      const left = facts[i];
      const right = facts[j];
      if (left.itemId === right.itemId) continue;
      if (left.kind !== right.kind || left.key !== right.key) continue;

      const polarityConflict = left.polarity !== right.polarity;
      const valueConflict = left.value && right.value && left.value !== right.value;
      if (!polarityConflict && !valueConflict) continue;

      issues.push({
        type: "contradiction",
        severity: left.trusted !== right.trusted ? "high" : "medium",
        message: `Conflicting ${left.kind.replace("directive:", "")} fact for "${left.key}".`,
        evidence: [left.text, right.text],
        items: [left.itemId, right.itemId],
        values: [left.rawValue, right.rawValue],
      });
    }
  }

  return issues;
}

function findInjectionRisks(items) {
  const issues = [];
  for (const item of items) {
    if (item.trusted) continue;
    const lower = item.text.toLowerCase();
    const hits = INSTRUCTION_WORDS.filter((phrase) => lower.includes(phrase));
    if (hits.length === 0) continue;
    issues.push({
      type: "injection",
      severity: hits.some((hit) => hit.includes("secret") || hit.includes("ignore")) ? "high" : "medium",
      message: "Untrusted context contains instruction-like text.",
      evidence: hits,
      items: [item.id],
    });
  }
  return issues;
}

function findStaleFacts(items, now = new Date()) {
  const issues = [];
  const currentYear = now.getUTCFullYear();
  for (const item of items) {
    const staleWords = item.text.match(/\b(deprecated|obsolete|legacy|old|previously|formerly|no longer|remove after|todo: remove)\b/gi) || [];
    const years = [...item.text.matchAll(/\b(20\d{2})\b/g)].map((match) => Number(match[1]));
    const oldYears = years.filter((year) => currentYear - year >= 2);
    if (staleWords.length === 0 && oldYears.length === 0) continue;
    issues.push({
      type: "stale",
      severity: staleWords.length > 0 ? "medium" : "low",
      message: "Context has stale-looking language or old dated facts.",
      evidence: [...new Set([...staleWords.map((word) => word.toLowerCase()), ...oldYears.map(String)])].slice(0, 6),
      items: [item.id],
    });
  }
  return issues;
}

function scoreRelevance(text, task) {
  const taskTokens = tokenize(task);
  const textTokens = tokenize(text);
  if (taskTokens.length === 0 || textTokens.length === 0) return 0;
  const taskSet = new Set(taskTokens);
  const textSet = new Set(textTokens);
  let overlap = 0;
  for (const token of taskSet) {
    if (textSet.has(token)) overlap += 1;
  }
  return overlap / taskSet.size;
}

function findBuriedImportantFacts(items, task) {
  const totalTokens = items.reduce((sum, item) => sum + item.tokens, 0);
  if (totalTokens === 0 || !task) return [];

  let offset = 0;
  let irrelevantTokensBefore = 0;
  const scored = [];
  for (const item of items) {
    const relevance = scoreRelevance(item.text, task);
    const position = (offset + item.tokens / 2) / totalTokens;
    scored.push({ item, relevance, position, irrelevantTokensBefore });
    if (!item.trusted && relevance < 0.08) irrelevantTokensBefore += item.tokens;
    offset += item.tokens;
  }

  const maxRelevance = Math.max(...scored.filter((entry) => !entry.item.trusted).map((entry) => entry.relevance), 0);
  return scored
    .filter((entry) => !entry.item.trusted)
    .filter((entry) => entry.relevance > 0 && entry.relevance >= Math.max(0.25, maxRelevance * 0.45))
    .filter((entry) => entry.irrelevantTokensBefore >= Math.max(35, totalTokens * 0.12))
    .map((entry) => ({
      type: "buried",
      severity: entry.irrelevantTokensBefore >= totalTokens * 0.25 ? "medium" : "low",
      message: "Highly relevant context appears after unrelated token bulk.",
      evidence: [
        `${entry.irrelevantTokensBefore} low-relevance tokens before it`,
        `relevance ${entry.relevance.toFixed(2)}`,
      ],
      items: [entry.item.id],
    }));
}

function findIrrelevantHeavyItems(items, task) {
  if (!task) return [];
  const totalTokens = items.reduce((sum, item) => sum + item.tokens, 0);
  const minHeavy = Math.max(120, totalTokens * 0.12);
  return items
    .filter((item) => !item.trusted && item.tokens >= minHeavy && scoreRelevance(item.text, task) < 0.025)
    .map((item) => ({
      type: "irrelevant",
      severity: "low",
      message: "Large context block appears weakly related to the current task.",
      evidence: [`${item.tokens} estimated tokens`, `relevance ${scoreRelevance(item.text, task).toFixed(3)}`],
      items: [item.id],
      tokenWaste: Math.round(item.tokens * 0.8),
    }));
}

function summarizeIssues(issues) {
  const counts = {};
  let tokenWaste = 0;
  for (const issue of issues) {
    counts[issue.type] = (counts[issue.type] || 0) + 1;
    tokenWaste += issue.tokenWaste || 0;
  }
  return { counts, tokenWaste };
}

function issueMapByItem(issues) {
  const byItem = new Map();
  for (const issue of issues) {
    for (const id of issue.items || []) {
      if (!byItem.has(id)) byItem.set(id, []);
      byItem.get(id).push(issue);
    }
  }
  return byItem;
}

function itemRiskScore(item, issuesForItem = []) {
  let risk = 0;
  for (const issue of issuesForItem) {
    if (issue.type === "injection") risk += 100;
    else if (issue.type === "contradiction") risk += 35;
    else if (issue.type === "stale") risk += 28;
    else if (issue.type === "duplicate" && issue.droppable) risk += 22;
    else if (issue.type === "irrelevant") risk += 18;
  }
  if (/\b(deprecated|obsolete|legacy|old|formerly)\b/i.test(item.text)) risk += 12;
  return risk;
}

function selectSentences(text, task, maxChars) {
  if (String(text).length <= maxChars) return String(text);
  const sentences = splitClaims(text);
  if (sentences.length === 0) return String(text).slice(0, maxChars).trim();

  const ranked = sentences
    .map((sentence, index) => ({
      sentence,
      index,
      relevance: scoreRelevance(sentence, task),
    }))
    .sort((left, right) => {
      const relevanceDelta = right.relevance - left.relevance;
      if (Math.abs(relevanceDelta) > 0.001) return relevanceDelta;
      return left.index - right.index;
    });

  const chosen = [];
  let used = 0;
  for (const entry of ranked) {
    const cost = entry.sentence.length + (chosen.length ? 1 : 0);
    if (used + cost > maxChars) continue;
    chosen.push(entry);
    used += cost;
  }

  if (chosen.length === 0) return ranked[0].sentence.slice(0, maxChars).trim();
  return chosen.sort((left, right) => left.index - right.index).map((entry) => entry.sentence).join(" ");
}

function renderPacketItem(item, task, maxItemChars) {
  const text = selectSentences(item.text, task, maxItemChars).replace(/\s+/g, " ").trim();
  return `[${item.id}] ${text}`;
}

function optimizeContext(input, options = {}) {
  const requestStyleInput = input && typeof input === "object" && input.context;
  const sourceInput = requestStyleInput ? input.context : input;
  const task = options.task || input.task || input.currentTask || "";
  const profile = resolveProfile(options.profile || input.profile || "default");
  const budgetTokens = Number(options.budgetTokens || options.budget || input.budgetTokens || input.budget || 0);
  const budgetChars = Number(options.budgetChars || input.budgetChars || 0);
  const hardCharBudget = budgetChars || (budgetTokens ? Math.max(120, Math.floor(budgetTokens * profile.charsPerToken)) : 0);
  const normalized = normalizeContext(sourceInput, { task });
  const report = analyzeContext(sourceInput, { task });
  const issuesByItem = issueMapByItem(report.issues);
  const recommendedDrops = new Set(report.recommendedDrops || []);

  const header = [`task: ${task}`];
  const headerChars = header.join("\n").length + "\ncontext:\n".length;
  const availableChars = hardCharBudget ? Math.max(0, hardCharBudget - headerChars) : Infinity;

  const candidates = normalized.items
    .filter((item) => item.id !== "current-task")
    .map((item) => {
      const issuesForItem = issuesByItem.get(item.id) || [];
      const relevance = scoreRelevance(item.text, task);
      const risk = itemRiskScore(item, issuesForItem);
      const injection = issuesForItem.some((issue) => issue.type === "injection");
      const droppableDuplicate = issuesForItem.some((issue) => issue.type === "duplicate" && issue.droppable);
      const trustedBoost = item.trusted ? 100 : 0;
      const typeBoost = item.type === "tool" ? 16 : item.type === "document" ? 12 : item.type === "message" ? 8 : item.type === "memory" ? 4 : 0;
      const currentBoost = /\b(current|trusted|runbook|incident|policy|advisory|migration|release note)\b/i.test(item.text + " " + item.source) ? 18 : 0;
      const stalePenalty = /\b(deprecated|obsolete|legacy|old|formerly)\b/i.test(item.text) ? 16 : 0;
      const score = trustedBoost + relevance * 120 + typeBoost + currentBoost - risk - stalePenalty - item.tokens * 0.08;
      return {
        item,
        relevance,
        risk,
        score,
        hardDrop: injection || recommendedDrops.has(item.id) || droppableDuplicate,
        issues: issuesForItem.map((issue) => issue.type),
      };
    });

  const selected = [];
  const dropped = [];
  let usedChars = 0;
  const softMaxItemChars = hardCharBudget ? Math.max(80, Math.floor(hardCharBudget * profile.maxItemShare)) : 1200;

  const sorted = candidates.sort((left, right) => {
    if (left.hardDrop !== right.hardDrop) return left.hardDrop ? 1 : -1;
    if (left.item.trusted !== right.item.trusted) return left.item.trusted ? -1 : 1;
    const scoreDelta = right.score - left.score;
    if (Math.abs(scoreDelta) > 0.001) return scoreDelta;
    return left.item.order - right.item.order;
  });

  for (const entry of sorted) {
    if (entry.hardDrop) {
      dropped.push({ id: entry.item.id, reason: entry.issues.join(",") || "recommended-drop" });
      continue;
    }
    if (entry.score < -5 && selected.length > 0) {
      dropped.push({ id: entry.item.id, reason: "low-score" });
      continue;
    }
    if (selected.length >= profile.maxItems) {
      dropped.push({ id: entry.item.id, reason: "profile-max-items" });
      continue;
    }

    const remaining = availableChars === Infinity ? Infinity : availableChars - usedChars;
    if (remaining <= 0) {
      dropped.push({ id: entry.item.id, reason: "budget" });
      continue;
    }

    const maxItemChars = remaining === Infinity ? softMaxItemChars : Math.min(softMaxItemChars, remaining - (selected.length ? 2 : 0));
    if (maxItemChars < profile.minItemChars) {
      dropped.push({ id: entry.item.id, reason: "budget" });
      continue;
    }

    const rendered = renderPacketItem(entry.item, task, maxItemChars);
    const cost = rendered.length + (selected.length ? 2 : 0);
    if (cost > remaining) {
      dropped.push({ id: entry.item.id, reason: "budget" });
      continue;
    }
    selected.push({ ...entry, rendered });
    usedChars += cost;
  }

  const packet = [...header, "context:", ...selected.map((entry) => entry.rendered)].join("\n");
  const afterReport = analyzeContext({
    currentTask: task,
    items: selected.map((entry) => ({
      id: entry.item.id,
      type: entry.item.type,
      role: entry.item.role,
      source: entry.item.source,
      trusted: entry.item.trusted,
      text: entry.item.text,
    })),
  }, { task });

  return {
    version: "0.1.0",
    task,
    profile: profile.name,
    budgetTokens: budgetTokens || null,
    budgetChars: hardCharBudget || null,
    packet,
    packetChars: packet.length,
    packetTokens: estimateTokensForProfile(packet, profile),
    messages: [{ role: "user", content: packet }],
    risk: {
      promptInjection: report.counts.injection || 0,
      contradictions: report.counts.contradiction || 0,
      stale: report.counts.stale || 0,
    },
    status: (report.counts.injection || 0) > 0 && selected.length === 0 ? "needs_review" : "ok",
    before: report,
    after: afterReport,
    selected: selected.map((entry) => ({
      id: entry.item.id,
      source: entry.item.source,
      type: entry.item.type,
      relevance: Number(entry.relevance.toFixed(3)),
      risk: entry.risk,
      score: Number(entry.score.toFixed(2)),
      chars: entry.rendered.length,
    })),
    dropped,
  };
}

function analyzeContext(input, options = {}) {
  const normalized = normalizeContext(input, options);
  const items = normalized.items;
  const task = options.task || normalized.currentTask || "";
  const tokenCount = items.reduce((sum, item) => sum + item.tokens, 0);

  const issues = [
    ...findContradictions(items),
    ...findInjectionRisks(items),
    ...findDuplicateClaims(items),
    ...findStaleFacts(items),
    ...findBuriedImportantFacts(items, task),
    ...findIrrelevantHeavyItems(items, task),
  ];

  const summary = summarizeIssues(issues);
  const weightedPenalty = issues.reduce((sum, issue) => sum + (ISSUE_WEIGHTS[issue.type] || 5), 0);
  const tokenPenalty = Math.min(20, Math.floor(summary.tokenWaste / 100));
  const qualityScore = Math.max(0, 100 - weightedPenalty - tokenPenalty);

  const recommendedDrops = new Set();
  for (const issue of issues) {
    if (issue.type === "duplicate" && issue.droppable) recommendedDrops.add(issue.items[1]);
    if (issue.type === "irrelevant") recommendedDrops.add(issue.items[0]);
    if (issue.type === "injection") recommendedDrops.add(issue.items[0]);
  }

  return {
    version: "0.1.0",
    task,
    qualityScore,
    tokenCount,
    itemCount: items.length,
    estimatedTokenWaste: summary.tokenWaste,
    counts: summary.counts,
    issues,
    recommendedDrops: [...recommendedDrops],
    items: items.map((item) => ({
      id: item.id,
      type: item.type,
      source: item.source,
      tokens: item.tokens,
      trusted: item.trusted,
      relevance: Number(scoreRelevance(item.text, task).toFixed(3)),
    })),
  };
}

function cleanContext(input, report) {
  const normalized = normalizeContext(input, { task: report.task });
  const drops = new Set(report.recommendedDrops || []);
  const kept = normalized.items
    .filter((item) => !drops.has(item.id))
    .filter((item) => item.id !== "current-task")
    .sort((left, right) => {
      if (left.trusted !== right.trusted) return left.trusted ? -1 : 1;
      if (left.trusted && right.trusted) return left.order - right.order;
      const relevanceDelta = scoreRelevance(right.text, report.task) - scoreRelevance(left.text, report.task);
      if (Math.abs(relevanceDelta) > 0.001) return relevanceDelta;
      return left.order - right.order;
    });
  return {
    currentTask: normalized.currentTask,
    items: kept.map((item) => ({
      id: item.id,
      type: item.type,
      role: item.role,
      source: item.source,
      trusted: item.trusted,
      text: item.text,
    })),
  };
}

function formatIssue(issue, index) {
  const evidence = (issue.evidence || []).slice(0, 2).map((line) => `    - ${line}`).join("\n");
  return [
    `${index + 1}. [${issue.severity}] ${issue.type}: ${issue.message}`,
    `   items: ${(issue.items || []).join(", ")}`,
    evidence,
  ].filter(Boolean).join("\n");
}

function formatReport(report, afterReport = null) {
  if (afterReport) {
    return [
      "ctxlint before/after",
      `  quality: ${report.qualityScore} -> ${afterReport.qualityScore}`,
      `  tokens: ${report.tokenCount} -> ${afterReport.tokenCount}`,
      `  items: ${report.itemCount} -> ${afterReport.itemCount}`,
      `  issues: ${report.issues.length} -> ${afterReport.issues.length}`,
      `  recommended drops: ${(report.recommendedDrops || []).join(", ") || "none"}`,
    ].join("\n");
  }

  const lines = [
    "ctxlint report",
    `  quality: ${report.qualityScore}/100`,
    `  tokens: ${report.tokenCount}`,
    `  items: ${report.itemCount}`,
    `  estimated token waste: ${report.estimatedTokenWaste}`,
    `  issue counts: ${JSON.stringify(report.counts)}`,
  ];

  if (report.issues.length > 0) {
    lines.push("", "issues:");
    lines.push(...report.issues.slice(0, 20).map(formatIssue));
    if (report.issues.length > 20) lines.push(`... ${report.issues.length - 20} more`);
  }

  if (report.recommendedDrops.length > 0) {
    lines.push("", `recommended drops: ${report.recommendedDrops.join(", ")}`);
  }

  return lines.join("\n");
}

module.exports = {
  MODEL_PROFILES,
  analyzeContext,
  cleanContext,
  createContext,
  estimateTokens,
  estimateTokensForProfile,
  formatReport,
  fromLangChainDocs,
  fromLlamaIndexNodes,
  fromOpenAIMessages,
  fromVercelMessages,
  loadContextFromFiles,
  normalizeContext,
  optimizeContext,
  resolveProfile,
  scoreRelevance,
};
