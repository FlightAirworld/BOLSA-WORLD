export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const n2 = (n: number, d = 2) => n.toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });
export const eur = (n: number) => `${n >= 0 ? "" : "−"}${n2(Math.abs(n))} €`;
export const pct = (n: number) => `${n >= 0 ? "+" : "−"}${n2(Math.abs(n))} %`;

export async function sendTelegram(text: string, chatId?: string) {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = chatId ?? Deno.env.get("TELEGRAM_CHAT_ID");
  if (!token || !chat) throw new Error("Faltan TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID");
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true })
  });
  if (!r.ok) throw new Error(`Telegram HTTP ${r.status}`);
}
