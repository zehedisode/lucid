const plugin = require("@opencode/plugin");

const TITLE = "Lucid: Mesajı netleştir";
const MODEL = { providerID: "opencode-go", id: "muse-ember-1.1", variant: "minimal" };
const SYSTEM = [
  "Sen bir Türkçe metin düzenleyicisin. Kullanıcının mesajındaki imla, dil bilgisi ve noktalama hatalarını düzelt; cümleyi daha düzgün, akıcı ve anlaşılır hale getir.",
  "Kurallar: Anlamı, niyeti ve kapsamı koru; yeni istek, bilgi, gerekçe veya ayrıntı ekleme. Belirsiz veya devrik ifadeleri daha net ve düzgün bir cümleye çevir, aynı şeyi daha iyi ifade et. Dosya yollarını, komutları, kodları, isimleri ve teknik terimleri aynen koru. Yalnızca düzenlenmiş metni döndür.",
  "Örnek: 'bu eklentiyi kontrol edermisin ama bişey değiştirme' -> 'Bu eklentiyi kontrol eder misin? Ancak herhangi bir değişiklik yapma.'",
  "Örnek: 'dün yaptıgımız eklentide bi hata var gibi bakabilirmisin' -> 'Dün yaptığımız eklentide bir hata var gibi görünüyor; bakabilir misin?'",
].join("\n");

const FAST = {
  "kontrol et": "Kontrol et.",
  "özetle": "Özetle.",
  "devam et": "Devam et.",
  "yardım et": "Yardım et.",
};

function fastRewrite(text) {
  return FAST[text.toLocaleLowerCase("tr-TR")];
}

function clean(text) {
  let out = String(text || "").trim();
  if (out.startsWith("```") && out.endsWith("```")) out = out.slice(3, -3).trim();
  out = out
    .split("\n")
    .filter((line) => !line.trim().startsWith("```"))
    .join("\n")
    .trim();
  if ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("“") && out.endsWith("”"))) {
    out = out.slice(1, -1).trim();
  }
  return out;
}

function criticalTokens(text) {
  const tokens = new Set();
  const patterns = [
    /`[^`]+`/g,
    /"[^"\n]+"|'[^'\n]+'|“[^”\n]+”/g,
    /https?:\/\/\S+/g,
    /\b[\w.-]+(?:\/[\w.-]+)+\b/g,
    /\b[\w-]+\.(?:ts|tsx|js|jsx|json|jsonc|md|css|html|py|rs|toml|yaml|yml|sh)\b/g,
    /\b\d{2,}\b/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) tokens.add(match[0]);
  }
  return [...tokens];
}

function preserves(original, rewritten) {
  for (const token of criticalTokens(original)) {
    if (!rewritten.includes(token)) return false;
  }
  return true;
}

module.exports = plugin.defineWindow((ctx) => {
  const Composer = ctx.GetService("Composer");
  const Server = ctx.GetService("Server");
  const stateChanged = ctx.CreateSignal();

  let pending = null;
  let busy = false;
  let lastApplied = null;

  function refresh() {
    stateChanged.Fire();
  }

  function cancelPending() {
    if (pending !== null) {
      pending = null;
      refresh();
    }
  }

  async function rewrite(original) {
    const fast = fastRewrite(original);
    if (fast) return fast;
    let context = "";
    try {
      const directory = typeof Composer.Directory === "function" ? Composer.Directory() : "";
      const name = directory ? directory.split("/").filter(Boolean).pop() : "";
      if (name) context = `Proje klasörü: ${name}\n`;
    } catch {}
    const res = await Server.RequestAsync("POST", "/api/experimental/generate/text", {
      model: MODEL,
      prompt: `${SYSTEM}\n\n${context}Mesaj:\n${original}`,
    });
    if (!res.ok) throw new Error(res.status ? `HTTP ${res.status}` : "Sunucu yanıt vermedi");
    const text = clean(res.json && res.json.data ? res.json.data.text : "");
    if (!text) throw new Error("Boş yanıt geldi");
    if (!preserves(original, text)) return null;
    if (text.length > original.length * 1.8 + 60) return null;
    return text;
  }

  async function applyRewrite(original) {
    busy = true;
    pending = null;
    refresh();
    const next = await rewrite(original).catch(() => null);
    busy = false;
    const current = String(Composer.Text() || "").trim();
    if (!next || next === original || current !== original) {
      refresh();
      return;
    }
    lastApplied = next;
    Composer.SetText(next);
    if (typeof Composer.Focus === "function") Composer.Focus();
    refresh();
  }

  function askNow(text) {
    const trimmed = String(text || "").trim();
    if (!trimmed) {
      cancelPending();
      return;
    }
    if (busy) return;
    if (lastApplied && trimmed === lastApplied) return;
    if (typeof Composer.Focused === "function" && !Composer.Focused()) return;
    if (pending === trimmed) return;
    pending = trimmed;
    refresh();
  }

  if (Composer.TextChanged && typeof Composer.TextChanged.Connect === "function") {
    Composer.TextChanged.Connect((text) => {
      const value = String(text || "").trim();
      if (lastApplied && value === lastApplied) {
        lastApplied = null;
        cancelPending();
        return;
      }
      lastApplied = null;
      askNow(text);
    });
  }

  ctx.Disposing.Connect(() => {
    cancelPending();
  });

  function triggerNow() {
    if (busy) return true;
    const original = String(Composer.Text() || "").trim();
    if (!original) return false;
    task.spawn(async () => {
      await applyRewrite(original);
    });
    return true;
  }

  ctx.AddCommand({
    id: "onayla",
    title: "Lucid: Mesajı netleştir",
    hidden: true,
    bind: "shift+space",
    editable: true,
    enabled: () => (typeof Composer.Active === "function" ? Composer.Active() : true),
    run: () => triggerNow(),
  });

  ctx.AddComposerPill({
    id: "netlestir",
    order: 100,
    show: () => {
      stateChanged.Version();
      const text = String(Composer.Text() || "").trim();
      if (!text) return undefined;
      if (busy) return { label: "Lucid: Netleştiriliyor...", title: "Mesaj netleştiriliyor" };
      if (pending !== null) {
        return { label: "Lucid: Netleştirilsin mi? Shift+Boşluk", title: "Onaylamak için Shift+Boşluk" };
      }
      return { label: "Lucid", title: "Mesajı netleştir (Shift+Boşluk)" };
    },
    run: () => {
      triggerNow();
    },
  });

  ctx.AddCommand({
    id: "netlestir",
    title: TITLE,
    description: "Lucid: Prompt kutusundaki mesajı daha net hale getirir",
    keywords: "lucid netlestir prompt duzelt",
    section: "prompt",
    bind: "mod+shift+n",
    enabled: () => (typeof Composer.Active === "function" ? Composer.Active() : true),
    run: async () => {
      triggerNow();
    },
  });
});
