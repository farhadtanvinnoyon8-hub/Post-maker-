// ============================================================================
// Telegram Channel Post Maker & Saver Bot — Cloudflare Workers Edition
// Colored Inline & Menu Buttons (Bot API 9.4+ `style`: primary/success/danger)
// Required Variable: BOT_TOKEN (Secret / Env Var)
// Optional Variable: CHANNEL_ID (Default target channel)
// Required KV Binding: BOT_KV (Workers KV Namespace for saving posts & state)
// ============================================================================

const DEFAULT_FOOTER = "🔴 AS YOU KNOW, SO YOU READ";
const DEFAULT_CUSTOM_TEMPLATE = [
  "🔥 <b>NEW CLASS UPLOADED</b>",
  "",
  "📘 <b>Chapter:</b> {chapter}",
  "🎯 <b>Lecture:</b> {lecture}",
  "",
  "▶️ <b>YouTube:</b> {youtube}",
  "📄 <b>Slide PDF:</b> {slide}",
  "",
  "{footer}",
].join("\n");

const TEMPLATES = ["Classic", "Modern", "Minimal", "Custom"];

// Main Menu Buttons
const BTN_CREATE_POST = "📝 Create New Post";
const BTN_DIRECT_POST = "⚡ Direct Custom Post";
const BTN_SAVED_POSTS = "📂 Saved Posts";
const BTN_SET_CHANNEL = "📢 Set Channel";
const BTN_SET_FOOTER = "✍️ Set Footer";
const BTN_CHANGE_TEMPLATE = "🎨 Change Template";
const BTN_SET_OWN_TEMPLATE = "🧩 Set Own Template";

// Step Buttons
const BTN_SKIP_IMAGE = "⏭ Skip Image";
const BTN_SKIP_CHAPTER = "⏭ Skip Chapter";
const BTN_SKIP_LECTURE = "⏭ Skip Lecture";
const BTN_SKIP_YOUTUBE = "⏭ Skip YouTube";
const BTN_SKIP_SLIDE = "⏭ Skip Slide";
const BTN_CANCEL = "❌ Cancel";

// Settings Action Buttons
const BTN_RESET_FOOTER = "🔄 Reset Default Footer";
const BTN_EMPTY_FOOTER = "🗑 Leave Footer Empty";
const BTN_RESET_CUSTOM_TPL = "🔄 Reset Sample Template";

// Fallback in-memory store if BOT_KV is not bound yet
const MEMORY_FALLBACK = new Map();

// ============================================================================
// Storage Helpers (Cloudflare KV with graceful fallback)
// ============================================================================
async function kvGetJson(env, key, fallback = null) {
  try {
    if (env.BOT_KV) {
      const val = await env.BOT_KV.get(key, "json");
      return val ?? fallback;
    }
    return MEMORY_FALLBACK.has(key) ? MEMORY_FALLBACK.get(key) : fallback;
  } catch {
    return fallback;
  }
}

async function kvPutJson(env, key, value) {
  if (env.BOT_KV) {
    await env.BOT_KV.put(key, JSON.stringify(value));
  } else {
    MEMORY_FALLBACK.set(key, value);
  }
}

async function getUserSettings(env, userId) {
  const saved = await kvGetJson(env, `cfg:${userId}`, {});
  return {
    channel_id: saved.channel_id ?? (env.CHANNEL_ID || "").trim(),
    footer: saved.footer ?? DEFAULT_FOOTER,
    template: saved.template ?? TEMPLATES[0],
    custom_template: saved.custom_template ?? DEFAULT_CUSTOM_TEMPLATE,
  };
}

async function updateUserSetting(env, userId, key, value) {
  const cfg = await getUserSettings(env, userId);
  cfg[key] = value;
  await kvPutJson(env, `cfg:${userId}`, cfg);
  return cfg;
}

async function getUserSession(env, userId) {
  return await kvGetJson(env, `sess:${userId}`, { state: null, guided: {}, draft: null });
}

async function saveUserSession(env, userId, session) {
  await kvPutJson(env, `sess:${userId}`, session);
}

async function getSavedPosts(env, userId) {
  const posts = await kvGetJson(env, `posts:${userId}`, []);
  return Array.isArray(posts) ? posts : [];
}

async function addSavedPost(env, userId, title, htmlText, photoId) {
  const posts = await getSavedPosts(env, userId);
  posts.push({
    title,
    html_text: htmlText,
    photo_id: photoId || null,
    created_at: new Date().toISOString(),
  });
  await kvPutJson(env, `posts:${userId}`, posts);
}

async function deleteSavedPost(env, userId, index) {
  const posts = await getSavedPosts(env, userId);
  if (index < 0 || index >= posts.length) return false;
  posts.splice(index, 1);
  await kvPutJson(env, `posts:${userId}`, posts);
  return true;
}

// ============================================================================
// HTML & Telegram Entity Helpers (Preserves Premium <tg-emoji> & Formatting)
// ============================================================================
function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function entityTags(entity) {
  switch (entity.type) {
    case "bold":
      return ["<b>", "</b>"];
    case "italic":
      return ["<i>", "</i>"];
    case "underline":
      return ["<u>", "</u>"];
    case "strikethrough":
      return ["<s>", "</s>"];
    case "spoiler":
      return ["<tg-spoiler>", "</tg-spoiler>"];
    case "code":
      return ["<code>", "</code>"];
    case "pre":
      return entity.language
        ? [`<pre><code class="language-${escapeHtml(entity.language)}">`, "</code></pre>"]
        : ["<pre>", "</pre>"];
    case "text_link":
      return [`<a href="${escapeHtml(entity.url || "")}">`, "</a>"];
    case "custom_emoji":
      return [`<tg-emoji emoji-id="${escapeHtml(entity.custom_emoji_id || "")}">`, "</tg-emoji>"];
    case "blockquote":
      return ["<blockquote>", "</blockquote>"];
    case "expandable_blockquote":
      return ["<blockquote expandable>", "</blockquote>"];
    default:
      return null;
  }
}

function entitiesToHtml(text, entities) {
  if (!text) return "";
  if (!Array.isArray(entities) || entities.length === 0) {
    return escapeHtml(text);
  }

  const events = [];
  entities.forEach((ent, idx) => {
    const tags = entityTags(ent);
    if (!tags) return;
    const start = ent.offset;
    const end = ent.offset + ent.length;
    events.push({ pos: start, isOpen: true, tag: tags[0], len: ent.length, idx });
    events.push({ pos: end, isOpen: false, tag: tags[1], len: ent.length, idx });
  });

  events.sort((a, b) => {
    if (a.pos !== b.pos) return a.pos - b.pos;
    if (a.isOpen !== b.isOpen) return a.isOpen ? 1 : -1;
    if (a.isOpen) return b.len - a.len || a.idx - b.idx;
    return a.len - b.len || b.idx - a.idx;
  });

  let out = "";
  let cursor = 0;
  for (const ev of events) {
    if (ev.pos > cursor) {
      out += escapeHtml(text.slice(cursor, ev.pos));
      cursor = ev.pos;
    }
    out += ev.tag;
  }
  if (cursor < text.length) {
    out += escapeHtml(text.slice(cursor));
  }
  return out;
}

function extractMessageHtml(msg) {
  if (typeof msg.text === "string") {
    return entitiesToHtml(msg.text, msg.entities);
  }
  if (typeof msg.caption === "string") {
    return entitiesToHtml(msg.caption, msg.caption_entities);
  }
  return "";
}

function normalizeUrl(raw = "") {
  let url = raw.trim();
  if (!url) return null;
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    if (url.includes(".") && !url.includes(" ")) {
      url = `https://${url}`;
    } else {
      return null;
    }
  }
  return url;
}

function formatHyperlink(url, label = "Click Here") {
  return `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
}

function normalizeChannelTarget(raw = "") {
  const val = raw.trim();
  if (!val) return null;
  if (val.startsWith("@") && val.length > 1 && !val.includes(" ")) return val;
  if (/^-?\d+$/.test(val)) return val;
  if (val.includes("t.me/")) {
    const handle = val.replace(/\/+$/, "").split("/").pop();
    if (handle && !handle.startsWith("+")) return `@${handle}`;
  }
  return null;
}

// ============================================================================
// Template Rendering
// ============================================================================
function renderCustomTemplate(templateHtml, draft, footer) {
  const values = {
    "{chapter}": draft.chapter || "",
    "{lecture}": draft.lecture || "",
    "{youtube}": draft.youtube ? formatHyperlink(draft.youtube) : "",
    "{slide}": draft.slide ? formatHyperlink(draft.slide) : "",
    "{footer}": footer || "",
  };

  const rendered = [];
  for (const rawLine of templateHtml.split("\n")) {
    let line = rawLine;
    let skip = false;
    for (const [token, val] of Object.entries(values)) {
      if (line.includes(token)) {
        if (!val) {
          skip = true;
          break;
        }
        line = line.split(token).join(val);
      }
    }
    if (!skip) rendered.push(line);
  }

  const cleaned = [];
  for (const line of rendered) {
    if (!line.trim() && (cleaned.length === 0 || !cleaned[cleaned.length - 1].trim())) {
      continue;
    }
    cleaned.push(line);
  }
  return cleaned.join("\n").trim() || "<i>(Empty Post)</i>";
}

function renderPostHtml(draft, templateName, footer, customTemplate = DEFAULT_CUSTOM_TEMPLATE) {
  if (templateName === "Custom") {
    return renderCustomTemplate(customTemplate, draft, footer);
  }

  const { chapter, lecture, youtube, slide } = draft;
  const lines = [];

  if (templateName === "Modern") {
    if (chapter) lines.push(`📚 <b>Chapter:</b> ${chapter}`);
    if (lecture) lines.push(`🎓 <b>Lecture:</b> ${lecture}`);
    if ((chapter || lecture) && (youtube || slide)) lines.push("");
    if (youtube) lines.push(`🎬 <b>YouTube Video:</b> ${formatHyperlink(youtube)}`);
    if (slide) lines.push(`📑 <b>Class Slide / Notes:</b> ${formatHyperlink(slide)}`);
    if (footer) {
      if (lines.length) lines.push("");
      lines.push(footer.includes("<") ? footer : `<blockquote>${footer}</blockquote>`);
    }
  } else if (templateName === "Minimal") {
    if (chapter) lines.push(`• <b>Chapter:</b> ${chapter}`);
    if (lecture) lines.push(`• <b>Lecture:</b> ${lecture}`);
    if (youtube) lines.push(`• <b>Video:</b> ${formatHyperlink(youtube)}`);
    if (slide) lines.push(`• <b>Slide:</b> ${formatHyperlink(slide)}`);
    if (footer) {
      if (lines.length) lines.push("");
      lines.push(footer);
    }
  } else {
    // Classic
    if (chapter) lines.push(`📖 <b>Chapter:</b> ${chapter}`);
    if (lecture) lines.push(`📝 <b>Lecture:</b> ${lecture}`);
    if (chapter || lecture) lines.push("━━━━━━━━━━━━━━");
    if (youtube) lines.push(`▶️ <b>Video Class:</b> ${formatHyperlink(youtube)}`);
    if (slide) lines.push(`📂 <b>Lecture Slide:</b> ${formatHyperlink(slide)}`);
    if (footer) {
      lines.push("━━━━━━━━━━━━━━");
      lines.push(footer);
    }
  }

  return lines.join("\n").trim() || "<i>(Empty Post)</i>";
}

// ============================================================================
// Colored Keyboards (Telegram Bot API `style`: "primary" | "success" | "danger")
// ============================================================================
function mainMenuKeyboard() {
  return {
    keyboard: [
      [
        { text: BTN_CREATE_POST, style: "success" },
        { text: BTN_DIRECT_POST, style: "primary" },
      ],
      [
        { text: BTN_SAVED_POSTS, style: "primary" },
        { text: BTN_SET_CHANNEL },
      ],
      [
        { text: BTN_SET_FOOTER },
        { text: BTN_CHANGE_TEMPLATE },
      ],
      [{ text: BTN_SET_OWN_TEMPLATE, style: "primary" }],
    ],
    resize_keyboard: true,
  };
}

function stepKeyboard(skipLabel) {
  return {
    keyboard: [
      [
        { text: skipLabel, style: "primary" },
        { text: BTN_CANCEL, style: "danger" },
      ],
    ],
    resize_keyboard: true,
    one_time_keyboard: true,
  };
}

function cancelOnlyKeyboard() {
  return {
    keyboard: [[{ text: BTN_CANCEL, style: "danger" }]],
    resize_keyboard: true,
    one_time_keyboard: true,
  };
}

function footerKeyboard() {
  return {
    keyboard: [
      [
        { text: BTN_RESET_FOOTER, style: "primary" },
        { text: BTN_EMPTY_FOOTER, style: "danger" },
      ],
      [{ text: BTN_CANCEL, style: "danger" }],
    ],
    resize_keyboard: true,
    one_time_keyboard: true,
  };
}

function customTemplateKeyboard() {
  return {
    keyboard: [
      [
        { text: BTN_RESET_CUSTOM_TPL, style: "primary" },
        { text: BTN_CANCEL, style: "danger" },
      ],
    ],
    resize_keyboard: true,
    one_time_keyboard: true,
  };
}

function previewInlineKeyboard(allowTemplateSwitch = true) {
  const rows = [
    [
      { text: "💾 Save Post", callback_data: "post:save", style: "primary" },
      { text: "🚀 Direct Publish", callback_data: "post:publish", style: "success" },
    ],
  ];
  if (allowTemplateSwitch) {
    rows.push([
      { text: "🔄 Switch Template", callback_data: "post:switch_tpl", style: "primary" },
      { text: "❌ Cancel", callback_data: "post:cancel", style: "danger" },
    ]);
  } else {
    rows.push([{ text: "❌ Cancel", callback_data: "post:cancel", style: "danger" }]);
  }
  return { inline_keyboard: rows };
}

function savedPostsKeyboard(posts) {
  return {
    inline_keyboard: posts.map((post, idx) => [
      {
        text: `${post.photo_id ? "🖼" : "📝"} ${post.title || `Post #${idx + 1}`}`,
        callback_data: `saved:view:${idx}`,
        style: "primary",
      },
    ]),
  };
}

// ============================================================================
// Telegram API Client
// ============================================================================
async function tgCall(env, method, payload = {}) {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(data.description || `Telegram API error (${method})`);
  }
  return data.result;
}

async function sendText(env, chatId, htmlText, replyMarkup = undefined) {
  const payload = {
    chat_id: chatId,
    text: htmlText,
    parse_mode: "HTML",
    disable_web_page_preview: false,
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  return await tgCall(env, "sendMessage", payload);
}

async function sendPost(env, chatId, htmlText, photoId, replyMarkup = undefined) {
  if (photoId) {
    const payload = {
      chat_id: chatId,
      photo: photoId,
      caption: htmlText,
      parse_mode: "HTML",
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    return await tgCall(env, "sendPhoto", payload);
  }
  return await sendText(env, chatId, htmlText, replyMarkup);
}

// ============================================================================
// Update Handlers
// ============================================================================
async function handleMessage(env, msg) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const text = (msg.text || "").trim();
  const session = await getUserSession(env, userId);

  if (text === "/start") {
    session.state = null;
    session.guided = {};
    await saveUserSession(env, userId, session);

    const cfg = await getUserSettings(env, userId);
    const ch = cfg.channel_id ? escapeHtml(String(cfg.channel_id)) : "<i>Not set</i>";
    const footer = cfg.footer || "<i>Empty</i>";
    const kvWarn = env.BOT_KV
      ? ""
      : "\n\n⚠️ <i>Note: Bind a Cloudflare KV namespace named <code>BOT_KV</code> so saved posts & settings persist permanently.</i>";

    await sendText(
      env,
      chatId,
      `👋 <b>Welcome, ${escapeHtml(msg.from.first_name || "Friend")}!</b>\n\n` +
        "নিচের মেনু থেকে নতুন পোস্ট বানান, নিজের টেমপ্লেট সেট করুন, সেভ করে রাখুন অথবা সরাসরি চ্যানেলে পাবলিশ করুন।\n\n" +
        `📢 <b>Target Channel:</b> <code>${ch}</code>\n` +
        `🎨 <b>Active Template:</b> <b>${escapeHtml(cfg.template)}</b>\n` +
        `✍️ <b>Footer:</b> ${footer}${kvWarn}`,
      mainMenuKeyboard()
    );
    return;
  }

  if (text === BTN_CANCEL || text === "/cancel") {
    session.state = null;
    session.guided = {};
    await saveUserSession(env, userId, session);
    await sendText(env, chatId, "❌ Cancelled. Back to main menu.", mainMenuKeyboard());
    return;
  }

  if (text === BTN_CREATE_POST) {
    session.state = "IMAGE";
    session.guided = {};
    await saveUserSession(env, userId, session);
    await sendText(
      env,
      chatId,
      "🖼 <b>Step 1/5: Send an Image / Photo</b>\nSend a photo for this post, or tap <b>⏭ Skip Image</b>.",
      stepKeyboard(BTN_SKIP_IMAGE)
    );
    return;
  }

  if (text === BTN_DIRECT_POST) {
    session.state = "DIRECT_POST";
    await saveUserSession(env, userId, session);
    await sendText(
      env,
      chatId,
      "⚡ <b>Direct Custom Post</b>\n\nSend your complete ready-made post (text or photo with caption). Formatting & Premium emojis will be preserved.",
      cancelOnlyKeyboard()
    );
    return;
  }

  if (text === BTN_SAVED_POSTS) {
    session.state = null;
    await saveUserSession(env, userId, session);
    const posts = await getSavedPosts(env, userId);
    if (!posts.length) {
      await sendText(
        env,
        chatId,
        "📂 <b>Saved Posts</b>\nNo saved posts yet. Create a post and tap <b>💾 Save Post</b>!",
        mainMenuKeyboard()
      );
      return;
    }
    await sendText(
      env,
      chatId,
      `📂 <b>Saved Posts (${posts.length})</b>\nSelect a post to view, publish, or delete:`,
      savedPostsKeyboard(posts)
    );
    return;
  }

  if (text === BTN_SET_CHANNEL) {
    session.state = "SET_CHANNEL";
    await saveUserSession(env, userId, session);
    const cfg = await getUserSettings(env, userId);
    const current = cfg.channel_id ? escapeHtml(String(cfg.channel_id)) : "Not set";
    await sendText(
      env,
      chatId,
      `📢 <b>Set Target Channel</b>\nCurrent: <code>${current}</code>\n\n` +
        "Send your channel <code>@username</code> or numeric ID (e.g. <code>-1001234567890</code>).\n" +
        "<i>Make sure this bot is an Admin in that channel with Post Messages permission.</i>",
      cancelOnlyKeyboard()
    );
    return;
  }

  if (text === BTN_SET_FOOTER) {
    session.state = "SET_FOOTER";
    await saveUserSession(env, userId, session);
    const cfg = await getUserSettings(env, userId);
    const current = cfg.footer || "<i>Empty</i>";
    await sendText(
      env,
      chatId,
      `✍️ <b>Set Persistent Footer</b>\nCurrent footer: ${current}\n\n` +
        "Send your new footer text (Premium emojis supported), or pick an option below.",
      footerKeyboard()
    );
    return;
  }

  if (text === BTN_CHANGE_TEMPLATE) {
    const cfg = await getUserSettings(env, userId);
    const idx = TEMPLATES.indexOf(cfg.template);
    const nextTpl = TEMPLATES[(idx + 1 + TEMPLATES.length) % TEMPLATES.length];
    await updateUserSetting(env, userId, "template", nextTpl);
    const extra = nextTpl === "Custom" ? "\n<i>(Edit anytime via 🧩 Set Own Template)</i>" : "";
    await sendText(
      env,
      chatId,
      `🎨 Template switched to <b>${escapeHtml(nextTpl)}</b>!${extra}`,
      mainMenuKeyboard()
    );
    return;
  }

  if (text === BTN_SET_OWN_TEMPLATE) {
    session.state = "SET_CUSTOM_TPL";
    await saveUserSession(env, userId, session);
    const cfg = await getUserSettings(env, userId);
    await sendText(
      env,
      chatId,
      "🧩 <b>Set Your Own Custom Template</b>\n\n" +
        "Send your own layout with any formatting or Premium emojis using these placeholders:\n" +
        "• <code>{chapter}</code> — Chapter Name/Number\n" +
        "• <code>{lecture}</code> — Lecture Name/Number\n" +
        "• <code>{youtube}</code> — YouTube Link (auto-formatted as Click Here)\n" +
        "• <code>{slide}</code> — Slide/Drive Link (auto-formatted as Click Here)\n" +
        "• <code>{footer}</code> — Your saved Footer\n\n" +
        "<i>Tip: Lines with skipped fields are hidden automatically.</i>\n\n" +
        `<b>Current Custom Template:</b>\n${cfg.custom_template}`,
      customTemplateKeyboard()
    );
    return;
  }

  switch (session.state) {
    case "IMAGE": {
      if (Array.isArray(msg.photo) && msg.photo.length > 0) {
        session.guided.photo_id = msg.photo[msg.photo.length - 1].file_id;
      } else if (text === BTN_SKIP_IMAGE) {
        session.guided.photo_id = null;
      } else {
        await sendText(
          env,
          chatId,
     
