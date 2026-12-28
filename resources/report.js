"use strict";
const $ = id => document.getElementById(id);
const data = JSON.parse($("data").textContent);
const {rounds = [], best = 0, style = {}, initial_style: initial = style} = data;
const original = rounds[0] || {};
const retained = rounds.find(r => r.index === best) || original;
let selected = retained, against = original;
let scene, step, mode = "split", tab = "review", cut = 50;

function element(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

// Only recorder output and the copied, fixed-name reference can become media URLs.
function asset(path) {
  if (typeof path !== "string") return "";
  return /^evidence\/round-\d+\/\d+\/(?:\d{2,}\.png|(?:page@)?[\w-]+\.webm)$/i.test(path)
    ? "./" + path : "";
}

function playUrl(path) {
  if (typeof path !== "string" || !path.startsWith("play/")) return "";
  const [file] = path.split(/[?#]/, 1);
  try {
    const parts = decodeURIComponent(file).split("/");
    if (!/\.html?$/i.test(parts.at(-1)) || parts.some(p => !p || /[. ]$|[:\\\x00-\x1f]/.test(p))) return "";
    return "./" + parts.map(encodeURIComponent).join("/") + path.slice(file.length);
  } catch { return ""; }
}

function link(node, url) {
  node.hidden = !url;
  if (url) node.href = url;
  else node.removeAttribute("href");
}

function image(url, alt) {
  const node = element("img");
  node.alt = alt;
  node.onerror = () => node.replaceWith(element("span", "图像不可用", "empty"));
  node.src = url;
  return node;
}

const capture = r => r.captures?.find(c => c.scenario === scene);
const frame = c => c?.frames?.find(f => f.step === step);
const label = r => r.decision === "manual" ? "手选候选" : r.index ? "第 " + r.index + " 轮" : "原版";
const decision = r => ({accepted:"采纳", rejected:"撤回", baseline:"基线", manual:"人工分支"})[r.decision] || "";
const prior = r => rounds.findLast(v => v.index < r.index && v.decision === "accepted") || original;
const revisions = rounds.filter(r => r.decision === "accepted" && r.refinement?.trim());
const rubric = r => (initial.version ?? 1) + revisions.filter(v => v.index < r.index).length;
const pressed = (node, active) => node.setAttribute("aria-pressed", String(active));

function media(path, title, video) {
  const box = element("figure");
  if (!asset(path)) box.append(element("span", video ? "未录制" : "无对应画面", "empty"));
  else if (video) {
    const player = element("video");
    player.controls = true;
    player.preload = "metadata";
    player.src = asset(path);
    player.onerror = () => player.replaceWith(element("span", "录像不可用", "empty"));
    box.append(player);
  } else box.append(image(asset(path), title));
  box.append(element("figcaption", title));
  return box;
}

function slider(canvas) {
  canvas.className = "wipe";
  const range = element("input");
  range.type = "range";
  range.value = cut;
  range.setAttribute("aria-label", label(against) + "画面占比");
  range.oninput = () => {
    cut = range.value;
    canvas.style.setProperty("--cut", cut + "%");
  };
  range.oninput();
  canvas.append(element("span", "", "handle"), range);
}

function criterion(key) {
  const match = /^(rules|refinements)\[(\d+)\]$/.exec(key);
  if (match) return style[match[1]]?.[Number(match[2])] || key;
  return {goal: data.goal, brief: initial.brief, palette: "风格卡配色"}[key] || key;
}

function renderObservations(image) {
  const details = $("observations"), container = details.querySelector("div");
  const visual = selected.visual;
  const index = image ? visual?.samples?.indexOf(image) ?? -1 : -1;
  container.replaceChildren();
  if (index >= 0) {
    const base = prior(selected);
    for (const j of visual.judgments) {
      const local = index - j.offset;
      const obs = j.observations?.[local];
      if (!obs) continue;
      const candidateFirst = j.candidate_label === "A";
      const row = element("div", "", "judgment");
      row.append(element("small", "依据：" + criterion(obs.criterion)),
        element("p", "A · " + label(candidateFirst ? selected : base) + "：" + obs.a));
      if (obs.b !== null) row.append(element("p", "B · " + label(candidateFirst ? base : selected) + "：" + obs.b));
      const votes = {candidate:label(selected) + " 更好", best:label(base) + " 更好", tie:"持平", insufficient:"证据不足"};
      if (obs.b !== null || j.votes[local] === "insufficient") row.append(element("strong", votes[j.votes[local]]));
      container.append(row);
    }
  }
  details.hidden = !container.children.length;
}

function renderMedia() {
  const canvas = $("canvas"), a = capture(against), b = capture(selected);
  const compare = selected !== against;
  const canWipe = compare && asset(frame(a)?.image) && asset(frame(b)?.image);
  if (mode === "split" && compare && !canWipe) mode = "pair";
  const video = mode === "film";
  const src = c => video ? c?.video : frame(c)?.image;
  for (const player of canvas.querySelectorAll("video")) player.pause();
  canvas.className = "";
  canvas.replaceChildren(media(src(a), label(against), video));
  if (compare) {
    canvas.append(media(src(b), label(selected) + " · " + decision(selected), video));
    if (mode === "split") slider(canvas);
  }
  $("modes").querySelector("span").textContent = compare ? "滑动对比" : "截图";
  for (const button of $("modes").children) {
    button.disabled = {film:!(asset(a?.video) || asset(b?.video)), pair:!compare, split:compare && !canWipe}[button.dataset.mode];
    pressed(button, button.dataset.mode === mode);
  }
  const versions = compare ? [against, selected] : [selected];
  const timings = versions.map(r => capture(r)?.timing_ms);
  const p95 = timings.some(Number.isFinite) ? " · 帧间隔 P95 " +
    timings.map(t => Number.isFinite(t) ? t.toFixed(1) + " ms" : "—").join(" / ") : "";
  $("info").textContent = video ? "实机录像 · 无音轨" : (step || "无回放步骤") + p95;
  const players = Array.from(canvas.querySelectorAll("video"));
  $("together").hidden = players.length !== 2;
  $("together").onclick = async () => {
    try {
      for (const player of players) player.currentTime = 0;
      await Promise.all(players.map(player => player.play()));
    } catch {
      if (players.every(p => p.isConnected)) $("info").textContent = "无法一起重播，请分别播放。";
    }
  };
  link($("full"), video ? "" : asset(frame(b)?.image));
  for (const button of $("steps").children) pressed(button, !video && button.dataset.step === step);
  $("evidence").hidden = video || !step;
  renderObservations(video ? null : frame(b)?.image);
  const rows = versions.map(round => {
    const snapshot = frame(capture(round));
    return element("pre", label(round) + "\n" + (snapshot ? JSON.stringify(snapshot, null, 2) : "无对应帧"));
  });
  $("evidence").querySelector("div").replaceChildren(...rows);
}

function renderScene() {
  const a = capture(against), b = capture(selected);
  const frames = new Map([...(a?.frames || []), ...(b?.frames || [])].map(f => [f.step, f.image]));
  if (!frames.has(step)) step = frames.keys().next().value;
  if ((mode === "film" && !asset(a?.video) && !asset(b?.video)) || (mode === "pair" && selected === original)) mode = "split";
  $("steps").replaceChildren();
  for (const [name, path] of frames) {
    const button = element("button");
    button.dataset.step = name;
    if (asset(path)) button.append(image(asset(path), ""));
    button.append(name);
    button.onclick = () => {
      step = name;
      if (mode === "film") mode = "split";
      renderMedia();
    };
    $("steps").append(button);
  }
  const errors = new Set(selected.errors);
  for (const error of b?.errors || []) errors.add(scene + "：" + error);
  if (selected !== original && !b) errors.add("本轮没有对应画面。" + selected.reason);
  $("errors").replaceChildren(...[...errors].map(text => element("p", text)));
  renderMedia();
}

function tokens(node, values) {
  for (const [key, value] of Object.entries(values || {})) {
    const line = element("div", "", "token");
    if (/^#[a-f0-9]{6}$/i.test(value)) {
      const swatch = element("i");
      swatch.style.background = value;
      line.append(swatch);
    }
    line.append(key, element("code", value));
    node.append(line);
  }
}

function renderReference(panel) {
  if (/^ge-art-[a-f0-9]{64}\.webp$/.test(data.artwork || "")) {
    panel.append(element("h3", "实装插画"), image("./play/" + data.artwork, "游戏副本引用的插画"),
      element("p", "迁移补丁时请一并复制 play/" + data.artwork, "muted"));
  }
  const {concept} = data;
  const path = style.reference;
  const accepted = concept?.accepted && concept.image === path;
  // Never present a rejected concept as a target or as evidence of a real playthrough.
  if (typeof path === "string" && /^(?:reference|concept(?:-2)?)\.(?:png|jpe?g|webp)$/i.test(path) &&
      (!concept || accepted || path.startsWith("reference."))) {
    const title = accepted ? "已采纳的整屏概念图" : "风格参考图";
    const url = "./" + path;
    const ref = element("a");
    link(ref, url);
    ref.target = "_blank";
    ref.rel = "noopener noreferrer";
    ref.append(image(url, title));
    panel.append(element("h3", title), ref, element("p", "仅作美术参考，非实机画面。", "muted"));
  }
  if (!concept) return;
  if (!accepted) panel.append(element("h3", concept.image ? "整屏概念图未采纳" : "未生成整屏概念图"));
  panel.append(element("p", concept.reason, accepted ? "accepted" : "rejected"),
    element("p", concept.provider + " / " + concept.model, "muted"));
  const notes = new Set(concept.negatives);
  notes.delete(concept.reason);
  if (concept.checks.length) {
    const audit = element("details", "", "concept");
    audit.append(element("summary", "逐项核验依据"));
    const verdicts = {pass:"通过", fail:"未通过", unknown:"证据不足"};
    for (const check of concept.checks) {
      const row = element("div", "", "judgment");
      row.append(element("small", verdicts[check.verdict] + " · " + check.criterion,
        check.verdict === "pass" ? "accepted" : "rejected"), element("p", check.evidence));
      notes.delete(check.criterion + "：" + check.evidence);
      audit.append(row);
    }
    panel.append(audit);
  }
  for (const note of notes) panel.append(element("p", note, "rejected"));
  if (concept.prompt) {
    const prompt = element("details", "", "concept");
    prompt.append(element("summary", "查看整屏提示词"), element("p", concept.prompt));
    panel.append(prompt);
  }
}

function renderStyle(panel) {
  const start = initial.version ?? 1;
  panel.append(element("h2", (style.name || "未指定风格") + " · v" + (style.version ?? start)),
    element("p", "起始版本 v" + start + " · " + label(selected) + " 依据 v" + rubric(selected) + " 评审。", "muted"),
    element("p", style.brief));
  renderReference(panel);
  if (Object.keys(style.palette || {}).length) panel.append(element("h3", "色彩基准"));
  tokens(panel, style.palette);
  const rules = element("ol");
  for (const rule of style.rules || []) rules.append(element("li", rule));
  if (rules.children.length) panel.append(element("h3", "统一约束"), rules);
  if (initial.refinements?.length) {
    panel.append(element("h3", "已有修订与反馈"));
    for (const note of initial.refinements) panel.append(element("p", note));
  }
  if (revisions.length) {
    panel.append(element("h3", "本次采纳的修订"));
    revisions.forEach((r, i) => {
      panel.append(element("p", "v" + (start + i + 1) + " · " + label(r), "accepted"), element("p", r.refinement));
    });
  }
  if (style.alternatives?.length) {
    panel.append(element("h3", "方向取舍"));
    for (const reason of style.alternatives) panel.append(element("p", reason));
  }
}

function renderIssues(panel) {
  panel.append(element("h2", label(selected) + " · 检查结果"));
  if (!selected.captures?.length) {
    panel.append(element("p", "未生成检查记录。" + (selected.reason || data.reason)));
    return;
  }
  if (!selected.issues?.length) panel.append(element("p", selected.errors.length ? "回放异常，检查结果不完整。" : "本轮无问题记录。"));
  for (const issue of selected.issues || []) {
    const item = element("div", "", "item");
    const jump = element("button", [issue.scenario, issue.step].filter(Boolean).join("  /  ") || issue.id);
    jump.disabled = !selected.captures.some(c => c.scenario === issue.scenario && c.frames.some(f => f.step === issue.step));
    jump.onclick = () => focusFrame(issue.scenario, issue.step);
    item.append(jump, element("p", issue.message));
    if (issue.kind === "visual") item.append(element("small", "目标：" + issue.target));
    else if (issue.actual || issue.target) item.append(element("small",
      (issue.kind === "answer" ? "盲读 " : "实测 ") + issue.actual + "　目标 " + issue.target));
    panel.append(item);
  }
}

function focusFrame(scenario, name) {
  $("scene").value = scene = scenario;
  step = name;
  mode = "split";
  renderScene();
  $("canvas").scrollIntoView({block:"nearest"});
}

function renderVisual(panel) {
  const visual = selected.visual;
  if (!visual?.judgments?.length) {
    if (data.mode === "pi") panel.append(element("p", "本轮没有独立评审记录。", "muted"));
    return;
  }
  const base = prior(selected);
  const paired = selected !== original;
  const title = paired ? "Pi · 双顺序盲评" : "Pi · 原版评审";
  panel.append(element("h3", title + " · " + visual.samples.length + " 帧"));
  if (paired) {
    const choices = {candidate: label(selected) + " 更好", best: label(base) + " 更好", tie: "未分胜负"};
    // Compare matching frame votes, not aggregate winners of unrelated batches.
    const votes = new Map();
    const disagreement = visual.judgments.some(j => (j.votes || []).some((vote, i) => {
      const frame = j.offset + i;
      const previous = votes.get(frame);
      votes.set(frame, vote);
      return previous !== undefined && previous !== vote;
    }));
    panel.append(element("p", disagreement ? "交换顺序后结论不一致，按平局处理。" : choices[visual.preference]));
  }
  for (const [i, vote] of visual.judgments.entries()) {
    const item = element("div", "", "judgment");
    const range = visual.samples.length > 8 ? "帧 " + (vote.offset + 1) + "–" + (vote.offset + vote.votes.length) + " · " : "";
    if (paired) {
      const groups = vote.candidate_label === "A" ? [selected, base] : [base, selected];
      const text = "A " + label(groups[0]) + " / B " + label(groups[1]);
      item.append(element("small", range + (i % 2 + 1) + " · " + text + " · " + (vote.winner === "tie" ? "平局" : vote.winner + " 胜")));
    } else if (range) item.append(element("small", range + "原版"));
    item.append(element("p", vote.summary));
    panel.append(item);
  }
  const samples = element("div", "", "samples");
  const shots = new Map(selected.captures.flatMap(c =>
    c.frames.map(f => [f.image, {scenario:c.scenario, step:f.step}])));
  visual.samples.forEach((path, i) => {
    const shot = shots.get(path);
    if (!shot) return;
    const button = element("button", String(i + 1));
    button.title = shot.scenario + " / " + shot.step;
    button.setAttribute("aria-label", "评审帧 " + (i + 1) + " · " + button.title);
    button.onclick = () => {
      $("against").value = String(base.index);
      against = base;
      focusFrame(shot.scenario, shot.step);
      $("observations").open = true;
    };
    samples.append(button);
  });
  if (samples.children.length) panel.append(element("p", paired ? "查看盲评对照帧" : "查看评审帧", "muted"), samples);
}

function renderChanges(panel) {
  const changes = data.changes;
  if (!changes?.files) return;
  const attempts = rounds.filter(r => r.decision === "accepted" || r.decision === "rejected");
  const rejected = attempts.filter(r => r.decision === "rejected").length;
  const touched = new Set(attempts.flatMap(r => r.files || [])).size;
  const counts = item => " +" + item.added + " −" + item.removed;
  if (changes.files.length) {
    const details = element("details");
    details.append(element("summary", "相对原版净改动 " + changes.files.length + " 个文件 ·" + counts(changes)));
    for (const file of changes.files) {
      const row = element("div", "", "token");
      row.append(element("span", file.path), element("code", counts(file)));
      details.append(row);
    }
    panel.append(details);
  } else panel.append(element("p", "没有保留的文件改动。", "muted"));
  if (attempts.length) {
    panel.append(element("p", "尝试 " + attempts.length + " 轮，提案涉及 " + touched +
      " 个文件。撤回的 " + rejected + " 轮不计入净改动。", "muted"));
  }
}

function renderReview(panel) {
  if (!rounds.length) {
    panel.append(element("h2", "尚无回放记录"), element("p", data.reason));
    return;
  }
  panel.append(element("h2", "保留版本 · " + label(retained)), element("p", data.reason));
  if (data.stages?.length > 1 || data.pending?.length) {
    for (const [i, stage] of data.stages.entries())
      panel.append(element("p", (i+1) + ". " + stage.title + " · " + stage.reason));
    for (const goal of data.pending || []) panel.append(element("p", "未完成 · " + goal, "muted"));
  } else if (retained !== original) {
    panel.append(element("p", "问题数 " + original.issues.length + " → " + retained.issues.length, "accepted"));
  }
  if (data.production) {
    const {design, proofs} = data.production;
    const details = element("details");
    details.append(element("summary", design.title + " · 制作清单 " + proofs.length + " / " + design.stages.length));
    for (const line of [design.vision, design.audience, design.controls, design.loop, "预计体量：" + design.duration, design.progression, design.presentation])
      details.append(element("p", line));
    const latest = proofs.at(-1);
    const scopes = {observed:"已核实操作", complete:"已核实逐项或连续进度", sample:"仅抽测", endpoint:"已核实终点"};
    for (const system of design.systems) details.append(element("p", system.name + "：" + [system.rules, system.transitions, system.tuning].filter(Boolean).join(" · ")));
    if (design.architecture) {
      details.append(element("strong", "工程结构 · " + design.architecture.choice));
      for (const m of design.architecture.modules) details.append(element("p", m.path + " · " + m.role +
        (m.kit ? " · " + m.kit : "") + (m.needs?.length ? " ← " + m.needs.join("、") : "")));
    }
    for (const study of design.studies || []) {
      const result = latest?.measurements?.find(m => m.id === study.id);
      details.append(element("p", "体验分析 · " + study.question + " · " + study.key + " / " + study.measure +
        (result ? " = " + result.value + "（" + result.routes + " 条路线，" + result.observations + " 次观测）" : " · 待验证")));
      for (const path of result?.paths || []) details.append(element("p", path.route + " · " + path.first + " → " +
        path.last + " · " + path.distinct + " 种状态 · 最长连续 " + path.plateau + " 步未变", "muted"));
    }
    for (const entry of data.production.lessons || [])
      details.append(element("p", "历史问题 · " + entry.stage + " · " + entry.issue, "muted"));
    for (const test of proofs.flatMap(p => p.challenges || [])) details.append(element("p", "独立复查 · " + test.risk +
      " · " + test.scenario + " / " + test.actions.join(" → ") + " · " + test.key + " = " + test.value));
    for (const journey of design.journeys) details.append(element("p", "全程试玩：" + journey.route));
    for (const stage of design.stages) {
      const proof = proofs.find(s => s.stage === stage.id);
      details.append(element("strong", (proof ? "已验收 · " : "待制作 · ") + stage.title));
      details.append(element("p", stage.approach));
      for (const item of design.items.filter(i => stage.items.includes(i.id))) {
        details.append(element("p", item.title + " × " + item.quantity + item.unit + " · " + item.design + " · " + item.variety));
        details.append(element("p", "验收：" + item.acceptance, "muted"));
        const finding = proof?.findings.find(f => f.item === item.id);
        if (finding) details.append(element("p", finding.reason, "accepted"));
        const test = proof?.coverage.find(c => c.item === item.id);
        const receipt = latest?.receipts?.find(r => r.item === item.id);
        const rule = data.production.standards?.find(r => r.item === item.id);
        if (rule) details.append(element("p", "独立要求 · " + rule.reason));
        if (receipt) details.append(element("p", scopes[receipt.scope] + " · " + receipt.actions + " 次操作"));
        if (item.generator) details.append(element("p", "生成规则 · " + item.generator));
        for (const entry of item.catalog || []) details.append(element("p", (receipt?.witnessed.includes(entry.id) ? "已核实" : "未逐项核实") +
          " · " + entry.id + " · " + entry.role + (entry.needs?.length ? " ← " + entry.needs.join("、") : "")));
        if (test?.count !== undefined && (!receipt || receipt.scope === "sample")) details.append(element("p", "实测总量 + 玩法抽测，不代表逐个通关。", "muted"));
        for (const index of test?.targets || []) {
          const target = proof.criteria.targets[index], reading = proof.readings.find(r => r.target === index);
          if (target && reading) details.append(element("p", "实测 · " + target.scenario + " / " + target.step +
            " · " + (target.key === "*" ? target.metric : target.key) + " = " + reading.value));
        }
      }
    }
    for (const q of design.playtest) details.append(element("p", "待真人试玩：" + q));
    panel.append(details);
  }
  renderChanges(panel);
  for (const round of rounds) {
    const item = element("div", "", "item");
    const button = element("button", label(round));
    button.append(element("span", decision(round), round.decision));
    pressed(button, round === selected);
    button.onclick = () => choose(round);
    item.append(button);
    if (round === selected) {
      if (round.hypothesis) item.append(element("p", round.hypothesis));
      if (round.files?.length) item.append(element("p", "提案涉及：" + round.files.join("、"), "muted"));
      if (round.refinement) item.append(element("p", (round.decision === "accepted" ? "风格修订：" : "未采纳的修订：") + round.refinement));
      if (round.reason && round.reason !== data.reason) item.append(element("p", round.reason, round.decision));
      renderVisual(item);
    }
    panel.append(item);
  }
}

function renderPanel() {
  const panel = $("detail");
  panel.replaceChildren();
  if (data.mode === "local") panel.append(element("p", "仅本地规则检查，未进行视觉评审。", "muted"));
  $("count").textContent = selected.issues?.length || 0;
  for (const button of document.querySelectorAll("[data-tab]")) pressed(button, button.dataset.tab === tab);
  ({review:renderReview, issues:renderIssues, style:renderStyle})[tab](panel);
}

function choose(round) {
  selected = round;
  $("round").value = String(round.index);
  const before = prior(round);
  against = original;
  $("baseline").hidden = before === original;
  $("against").replaceChildren(new Option("原版", 0));
  if (before !== original) $("against").add(new Option(label(before) + " · 上次采纳", before.index));
  const scenes = [...new Set([...(original.captures || []), ...(round.captures || [])].map(c => c.scenario))];
  $("scene").replaceChildren(...scenes.map(name => new Option(name, name)));
  if (!scenes.includes(scene)) scene = scenes[0];
  $("scene").value = scene;
  $("scene").disabled = scenes.length < 2;
  renderScene();
  renderPanel();
}

document.title = (data.project || "实机评审") + " · GameEvolve";
$("project").textContent = data.project || "实机评审";
$("goal").textContent = data.goal || "";
$("status").textContent = ({passed:"已达标", partial:"未完全达标", failed:"失败"})[data.status] || "未验证";
if (data.mode === "local" && data.status === "passed") $("status").textContent = "规则通过";
if (data.status === "partial") $("status").textContent = data.changes?.files?.length
  ? "已保留改动 · 尚有待解决项" : rounds.length > 1 ? "试改未保留" : "未试改";
if (data.fork) $("status").textContent = "人工分支";
if (data.visualPreview && data.status === "passed") $("status").textContent = "实测通过 · 画面待确认";
$("status").className = data.status;
link($("play"), data.engine === "unity" ? "" : playUrl(data.play));
for (const gap of data.limitations || []) $("limits").append(element("p", gap, "muted"));
$("limits").hidden = !data.limitations?.length;
for (const round of rounds) {
  const state = round === retained ? "保留版" : decision(round);
  $("round").add(new Option(label(round) + " · " + state, round.index));
}
$("round").disabled = rounds.length < 2;
$("round").onchange = () => choose(rounds[$("round").selectedIndex]);
$("against").onchange = () => {
  against = $("against").value === "0" ? original : prior(selected);
  renderScene();
};
$("scene").onchange = () => {scene = $("scene").value; renderScene();};
for (const button of $("modes").children) button.onclick = () => {mode = button.dataset.mode; renderMedia();};
for (const button of document.querySelectorAll("[data-tab]")) button.onclick = () => {tab = button.dataset.tab; renderPanel();};
choose(selected);

