import type { Message } from "./types.ts";

// Android: "24/12/26, 8:15 pm - Name: text"   iOS: "[24/12/26, 8:15:01 PM] Name: text"
const LINE =
  /^\u200e?\[?\d{1,2}\/\d{1,2}\/\d{2,4}, \d{1,2}:\d{2}(?::\d{2})?(?:[\s\u202f][ap]m)?\]?(?: -)? (.*)$/i;
const PLACEHOLDER = /^\u200e?(<Media omitted>|(image|video|audio|sticker|GIF) omitted|This message was deleted|You deleted this message)\.?$/i;

/** Read an exported chat. System lines and media placeholders are skipped. */
export function parseChatExport(text: string): Message[] {
  const messages: Message[] = [];
  let current: Message | null = null;
  for (const line of text.split(/\r?\n/)) {
    const match = LINE.exec(line);
    if (match) {
      const rest = match[1] ?? "";
      const colon = rest.indexOf(": ");
      current = null;
      if (colon === -1) continue; // "Asha added Ravi" and similar
      current = { id: `m${messages.length + 1}`, from: rest.slice(0, colon), text: rest.slice(colon + 2) };
      messages.push(current);
    } else if (current && line.trim()) {
      current.text += `\n${line}`;
    }
  }
  return messages.filter((m) => m.text.trim() && !PLACEHOLDER.test(m.text.trim()));
}
